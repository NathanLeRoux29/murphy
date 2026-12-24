import { describe, expect, it } from 'vitest';
import { createDb, type Db } from './client';
import { mailBatchTitle, type ImportantMail } from './mailAlerts';

/** 2026-12-20T09:00:00.000Z. */
const NOW = Date.UTC(2026, 11, 20, 9, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function db(clock: { now: number } = { now: NOW }): Db {
  let id = 0;
  return createDb(':memory:', {
    migrationsFolder: new URL('../../drizzle', import.meta.url).pathname,
    now: () => clock.now,
    newId: () => {
      id += 1;
      return `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
    },
  });
}

function important(messageId: string, overrides: Partial<ImportantMail> = {}): ImportantMail {
  return {
    messageId,
    threadId: `t-${messageId}`,
    sender: 'Banque Exemple',
    subject: 'Votre relevé',
    summary: 'Un prélèvement à vérifier.',
    reason: 'tu veux toujours être prévenu pour la banque',
    receivedAt: NOW - HOUR,
    ...overrides,
  };
}

describe('mailBatchTitle', () => {
  it('is the subject of the one mail, else the count of the mails', () => {
    expect(mailBatchTitle(['Dîner samedi ?'])).toBe('Dîner samedi ?');
    expect(mailBatchTitle(['A', 'B', 'C'])).toBe('3 mails importants');
  });

  it('says « Mail important » for a blank subject, and cuts a long one', () => {
    expect(mailBatchTitle(['  '])).toBe('Mail important');
    expect(Array.from(mailBatchTitle(['a'.repeat(300)]))).toHaveLength(120);
  });
});

describe('the reading of the inbox', () => {
  it('starts from nothing, then from the history of a connection', () => {
    const base = db();
    expect(base.mailAlerts.watch()).toEqual({
      historyId: null,
      connectedAt: null,
      expiryNotified: false,
      lastPollAt: null,
    });

    base.mailAlerts.restartWatch('1000', 42);
    expect(base.mailAlerts.watch()).toEqual({
      historyId: '1000',
      connectedAt: 42,
      expiryNotified: false,
      lastPollAt: NOW,
    });
  });

  it('keeps the new mails pending, ignores those already known, then moves the history on', () => {
    const base = db();
    base.mailAlerts.restartWatch('1000', 42);

    const added = base.mailAlerts.recordHistory(
      [
        { messageId: 'm1', receivedAt: NOW - HOUR },
        { messageId: 'm2', receivedAt: NOW - 2 * HOUR },
      ],
      '1002',
    );
    const again = base.mailAlerts.recordHistory([{ messageId: 'm1', receivedAt: NOW }], '1003');

    expect(added).toBe(2);
    expect(again).toBe(0);
    expect(base.mailAlerts.watch().historyId).toBe('1003');
    expect(base.mailAlerts.knownMails(['m1', 'm2', 'm3'])).toEqual(new Set(['m1', 'm2']));
    expect(base.mailAlerts.pendingMails(NOW - DAY, 50).map(({ messageId }) => messageId)).toEqual([
      'm2',
      'm1',
    ]);
  });

  it('keeps the mails left aside by the reading as skipped, without counting them as new', () => {
    const base = db();
    const added = base.mailAlerts.recordHistory([{ messageId: 'm1', receivedAt: NOW }], '1002', [
      'm0',
      'm1',
    ]);

    expect(added).toBe(1);
    expect(base.mailAlerts.triageState('m0')).toBe('skipped');
    expect(base.mailAlerts.triageState('m1')).toBe('pending');
    expect(base.mailAlerts.knownMails(['m0'])).toEqual(new Set(['m0']));
  });

  it('knows the mails of a list of any length', () => {
    const base = db();
    base.mailAlerts.recordHistory([{ messageId: 'm-39999', receivedAt: NOW }], '1');
    const ids = Array.from({ length: 40_000 }, (_, index) => `m-${String(index)}`);

    expect(base.mailAlerts.knownMails(ids)).toEqual(new Set(['m-39999']));
  });

  it('leaves the mails older than the window, and gives at most the number asked', () => {
    const base = db();
    base.mailAlerts.recordHistory(
      [
        { messageId: 'old', receivedAt: NOW - 25 * HOUR },
        { messageId: 'a', receivedAt: NOW - 3 * HOUR },
        { messageId: 'b', receivedAt: NOW - 2 * HOUR },
        { messageId: 'c', receivedAt: NOW - HOUR },
      ],
      '1004',
    );

    expect(base.mailAlerts.skipPendingBefore(NOW - DAY)).toBe(1);
    expect(base.mailAlerts.pendingMails(NOW - DAY, 2).map(({ messageId }) => messageId)).toEqual([
      'a',
      'b',
    ]);
    expect(base.mailAlerts.triageState('old')).toBe('skipped');
  });

  it('counts the failed attempts, and leaves a mail at the last one', () => {
    const base = db();
    base.mailAlerts.recordHistory([{ messageId: 'm1', receivedAt: NOW }], '1');

    base.mailAlerts.failAttempt(['m1'], 3);
    base.mailAlerts.failAttempt(['m1'], 3);
    expect(base.mailAlerts.pendingMails(0, 50)).toEqual([
      { messageId: 'm1', receivedAt: NOW, attempts: 2 },
    ]);
    base.mailAlerts.failAttempt(['m1'], 3);
    expect(base.mailAlerts.triageState('m1')).toBe('skipped');
    expect(base.mailAlerts.pendingMails(0, 50)).toEqual([]);
  });

  it('records a judgement, and an alert for an important mail', () => {
    const base = db();
    base.mailAlerts.recordHistory(
      [
        { messageId: 'm1', receivedAt: NOW },
        { messageId: 'm2', receivedAt: NOW },
      ],
      '1',
    );

    base.mailAlerts.markJudged('m1', 'ordinary');
    base.mailAlerts.markImportant(important('m2'));

    expect(base.mailAlerts.triageState('m1')).toBe('ordinary');
    expect(base.mailAlerts.triageState('m2')).toBe('important');
    expect(base.mailAlerts.pendingMails(0, 50)).toEqual([]);
  });

  it('cleans the sender, the subject and the summary to one visible line each, cut', () => {
    const base = db();
    base.mailAlerts.markImportant(
      important('m1', {
        sender: `Banque\u202e\nExemple ${'x'.repeat(200)}`,
        subject: 'Votre\trelevé\u200b',
        summary: '  Un prélèvement\n à vérifier. ',
      }),
    );

    const { batch } = base.mailAlerts.claim('c1', false);
    const [alert] = batch?.alerts ?? [];
    expect(alert?.subject).toBe('Votre relevé');
    expect(alert?.summary).toBe('Un prélèvement à vérifier.');
    expect(alert?.sender.startsWith('Banque Exemple')).toBe(true);
    expect(Array.from(alert?.sender ?? '')).toHaveLength(100);
  });
});

describe('the claims of the phone', () => {
  it('gathers every alert not delivered into one batch, in the order of the judgement', () => {
    const base = db();
    base.mailAlerts.markImportant(important('m2', { subject: 'Deuxième' }));
    base.mailAlerts.markImportant(important('m1', { subject: 'Premier' }));

    const first = base.mailAlerts.claim('claim-1', false);

    expect(first.accessExpired).toBe(false);
    expect(first.batch?.alerts.map(({ subject }) => subject)).toEqual(['Deuxième', 'Premier']);
    expect(first.batch?.alerts[0]).toEqual({
      messageId: 'm2',
      threadId: 't-m2',
      sender: 'Banque Exemple',
      subject: 'Deuxième',
      summary: 'Un prélèvement à vérifier.',
      reason: 'tu veux toujours être prévenu pour la banque',
      receivedAt: NOW - HOUR,
    });
    expect(base.mailAlerts.claim('claim-2', false)).toEqual({ batch: null, accessExpired: false });
  });

  it('takes 5 alerts at most in a batch, the oldest first, and leaves the rest to the next one (#519)', () => {
    const base = db();
    for (const id of ['m1', 'm2', 'm3', 'm4', 'm5', 'm6']) {
      base.mailAlerts.markImportant(important(id));
    }

    const first = base.mailAlerts.claim('claim-1', false);
    expect(first.batch?.alerts.map((a) => a.messageId)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
    expect(base.mailAlerts.claim('claim-1', false)).toEqual(first);
    expect(base.mailAlerts.claim('claim-2', false).batch?.alerts.map((a) => a.messageId)).toEqual([
      'm6',
    ]);
  });

  it('gives the same batch back for the same claim, even once new alerts came', () => {
    const base = db();
    base.mailAlerts.markImportant(important('m1'));
    const first = base.mailAlerts.claim('claim-1', false);
    base.mailAlerts.markImportant(important('m2'));

    expect(base.mailAlerts.claim('claim-1', false)).toEqual(first);
    expect(base.mailAlerts.claim('claim-2', false).batch?.alerts.map((a) => a.messageId)).toEqual([
      'm2',
    ]);
  });

  it('tells an expired access once, and the same claim tells it again', () => {
    const base = db();

    expect(base.mailAlerts.claim('claim-1', true).accessExpired).toBe(true);
    expect(base.mailAlerts.claim('claim-1', true).accessExpired).toBe(true);
    expect(base.mailAlerts.claim('claim-2', true).accessExpired).toBe(false);
    expect(base.mailAlerts.watch().expiryNotified).toBe(true);

    // A new connection starts the reading again: the next expiry is told again.
    base.mailAlerts.restartWatch('5', 99);
    expect(base.mailAlerts.claim('claim-3', true).accessExpired).toBe(true);
  });

  it('opens the conversation of a batch once, titled, and again once it was deleted', () => {
    const base = db();
    base.mailAlerts.markImportant(important('m1', { subject: 'Dîner samedi ?' }));
    const { batch } = base.mailAlerts.claim('claim-1', false);
    const batchId = batch?.id ?? '';

    const conversationId = base.mailAlerts.batchConversation(batchId) ?? '';
    expect(base.conversations.get(conversationId)?.title).toBe('Dîner samedi ?');
    expect(base.mailAlerts.batchConversation(batchId)).toBe(conversationId);
    expect(base.mailAlerts.conversationBatch(conversationId)?.map((a) => a.messageId)).toEqual([
      'm1',
    ]);

    base.conversations.remove(conversationId);
    const other = base.mailAlerts.batchConversation(batchId);
    expect(other).not.toBe(conversationId);
    expect(other).toBeDefined();
  });

  it('knows no batch for another conversation, nor for an unknown or empty one', () => {
    const base = db();
    base.mailAlerts.claim('claim-1', false);
    const empty = base.mailAlerts.claim('claim-1', false);

    expect(empty.batch).toBeNull();
    expect(base.mailAlerts.batchConversation('00000000-0000-4000-8000-999999999999')).toBe(
      undefined,
    );
    expect(base.mailAlerts.conversationBatch(base.conversations.create().id)).toBeUndefined();
  });
});

describe('the switch turned off', () => {
  it('leaves the pending mails, drops the alerts not delivered, and forgets the history', () => {
    const base = db();
    base.mailAlerts.restartWatch('1000', 42);
    base.mailAlerts.recordHistory(
      [
        { messageId: 'm1', receivedAt: NOW },
        { messageId: 'm2', receivedAt: NOW },
      ],
      '1001',
    );
    base.mailAlerts.markImportant(important('m2'));

    base.mailAlerts.switchedOff();

    expect(base.mailAlerts.triageState('m1')).toBe('skipped');
    expect(base.mailAlerts.watch().historyId).toBeNull();
    expect(base.mailAlerts.claim('claim-1', false).batch).toBeNull();
  });
});

describe('the purge', () => {
  it('erases what is older than the date given, and keeps the rest', () => {
    const clock = { now: NOW - 40 * DAY };
    const base = db(clock);
    base.mailAlerts.recordHistory([{ messageId: 'old', receivedAt: clock.now }], '1');
    base.mailAlerts.markImportant(important('old', { receivedAt: clock.now }));
    const oldBatch = base.mailAlerts.claim('claim-old', false).batch?.id ?? '';
    clock.now = NOW;
    base.mailAlerts.recordHistory([{ messageId: 'new', receivedAt: NOW }], '2');
    base.mailAlerts.markImportant(important('new', { receivedAt: NOW }));

    base.mailAlerts.purge(NOW - 30 * DAY);

    expect(base.mailAlerts.triageState('old')).toBeUndefined();
    expect(base.mailAlerts.triageState('new')).toBe('important');
    expect(base.mailAlerts.batchConversation(oldBatch)).toBeUndefined();
    expect(base.mailAlerts.claim('claim-new', false).batch?.alerts.map((a) => a.messageId)).toEqual(
      ['new'],
    );
  });
});
