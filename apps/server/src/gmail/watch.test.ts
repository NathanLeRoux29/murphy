import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FAKE_GMAIL_ACCOUNT } from '../../test/fakeGmail.js';
import {
  FAKE_GOOGLE_CALENDAR_SCOPE,
  FAKE_GOOGLE_GMAIL_SCOPE,
  startFakeGoogle,
  type FakeGoogle,
} from '../../test/fakeGoogle.js';
import { migrationsFolder } from '../../test/helpers.js';
import { manualTimers, type ManualTimers } from '../../test/timers.js';
import { createDb, type Db } from '../db/client.js';
import { GMAIL_KEY } from '../db/settings.js';
import type { GoogleAccess } from '../google/access.js';
import { createGmailClient, type GmailClient } from '../google/gmail.js';
import { createGoogleHttp, GoogleError } from '../google/http.js';
import { LlmError, NO_THINKING, type LlmClient } from '../llm/client.js';
import { createGmailAccount } from '../tools/gmailCommon.js';
import { MAIL_TRIAGE_END, MAIL_TRIAGE_START } from './triage.js';
import {
  ALERT_WINDOW_MS,
  MAIL_PURGE_INTERVAL_MS,
  MAIL_RETENTION_MS,
  MAIL_WATCH_INTERVAL_MS,
  REPLY_WAIT_MS,
  createMailWatch,
  type MailWatch,
} from './watch.js';

/** The word that makes the fake judgement call a mail important. */
const URGENT = 'urgent';

interface Logged {
  level: 'info' | 'warn';
  details: object;
  message: string;
}

/** The mails of one prompt of the judgement, as the model reads them. */
function framedMails(prompt: string): { id: string; untrustedSubject: string }[] {
  const lines = prompt.split('\n');
  return lines
    .slice(lines.indexOf(MAIL_TRIAGE_START) + 1, lines.indexOf(MAIL_TRIAGE_END))
    .map((line) => JSON.parse(line) as { id: string; untrustedSubject: string });
}

/** The judgement of a fake model: important when the subject holds `URGENT`. */
function judge(prompt: string): string {
  return JSON.stringify(
    framedMails(prompt).map(({ id, untrustedSubject }) =>
      untrustedSubject.toLowerCase().includes(URGENT)
        ? { id, important: true, summary: `Résumé de ${untrustedSubject}`, reason: 'urgent' }
        : { id, important: false, summary: '', reason: '' },
    ),
  );
}

describe('the reading of the inbox (mailWatch)', () => {
  let fake: FakeGoogle;
  let client: GmailClient;
  let db: Db;
  let timers: ManualTimers;
  let logged: Logged[];
  let calls: { instructions: string; prompt: string; extraBody?: unknown }[];
  let answer: (prompt: string) => Promise<string>;
  let replies: { inFlight: number };
  let watch: MailWatch;

  const llm: LlmClient = {
    // eslint-disable-next-line @typescript-eslint/require-await, require-yield
    async *streamChat() {
      return;
    },
    complete: ({ instructions, prompt, extraBody }) => {
      calls.push({ instructions, prompt, extraBody });
      return answer(prompt);
    },
  };

  function connect(scope = `${FAKE_GOOGLE_CALENDAR_SCOPE} ${FAKE_GOOGLE_GMAIL_SCOPE}`): void {
    db.googleConnection.save({ refreshToken: 'jeton-durable', scope });
  }

  function switchAlerts(alerts: boolean): void {
    db.settings.put(GMAIL_KEY, JSON.stringify({ alerts }));
  }

  function build(): MailWatch {
    watch = createMailWatch({
      db,
      gmail: { client, account: createGmailAccount(client) },
      llm,
      timers,
      replies,
      log: {
        info: (details, message) => void logged.push({ level: 'info', details, message }),
        warn: (details, message) => void logged.push({ level: 'warn', details, message }),
      },
    });
    return watch;
  }

  const gmailRequests = () =>
    fake.requests.filter((request) => request.url.pathname.startsWith('/gmail/'));

  /** A first reading, from the profile: the mails received from then on are new. */
  async function started(): Promise<void> {
    connect();
    switchAlerts(true);
    await build().poll();
  }

  beforeEach(async () => {
    fake = await startFakeGoogle();
    const access: GoogleAccess = {
      accessToken: () => Promise.resolve(fake.issueAccessToken()),
      forget: () => undefined,
    };
    client = createGmailClient({
      access,
      http: createGoogleHttp(),
      extractor: { extractArticle: () => Promise.resolve(null) },
      apiUrl: fake.gmailApiUrl,
    });
    db = createDb(':memory:', { migrationsFolder });
    timers = manualTimers();
    logged = [];
    calls = [];
    answer = (prompt) => Promise.resolve(judge(prompt));
    replies = { inFlight: 0 };
  });

  afterEach(async () => {
    await watch.close();
    db.close();
    await fake.close();
  });

  it('reads nothing while the switch is off, or Gmail is not connected', async () => {
    connect();
    await build().poll();
    switchAlerts(true);
    connect(FAKE_GOOGLE_CALENDAR_SCOPE);
    await watch.poll();
    connect();
    db.googleConnection.markExpired('jeton-durable');
    await watch.poll();

    expect(gmailRequests()).toEqual([]);
    expect(db.mailAlerts.watch().historyId).toBeNull();
  });

  it('starts from the history of now: no mail of before is judged', async () => {
    await started();

    expect(db.mailAlerts.watch()).toMatchObject({
      historyId: String(fake.gmail.historyId),
      connectedAt: db.googleConnection.get()?.connectedAt,
    });
    expect(calls).toEqual([]);
    expect(gmailRequests().map(({ url }) => url.pathname)).toEqual(['/gmail/v1/users/me/profile']);
  });

  it('judges the new mails of the inbox, and keeps an alert for the important ones', async () => {
    await started();
    fake.gmail.receive({
      id: 'm-a',
      from: 'Banque <b@banque.exemple.test>',
      subject: 'Urgent : relevé',
    });
    fake.gmail.receive({ id: 'm-b', from: 'Lettre <l@exemple.test>', subject: 'Nouveautés' });

    await watch.poll();

    expect(calls).toHaveLength(1);
    expect(
      framedMails(calls[0]?.prompt ?? '').map(({ untrustedSubject }) => untrustedSubject),
    ).toEqual(['Urgent : relevé', 'Nouveautés']);
    // A sorting needs no reasoning (#523).
    expect(calls[0]?.extraBody).toEqual(NO_THINKING);
    expect(db.mailAlerts.triageState('m-a')).toBe('important');
    expect(db.mailAlerts.triageState('m-b')).toBe('ordinary');
    expect(db.mailAlerts.claim('claim-1', false).batch?.alerts).toEqual([
      expect.objectContaining({
        messageId: 'm-a',
        threadId: 'm-a',
        sender: 'Banque',
        subject: 'Urgent : relevé',
        summary: 'Résumé de Urgent : relevé',
        reason: 'urgent',
      }),
    ]);
    expect(db.mailAlerts.watch().historyId).toBe(String(fake.gmail.historyId));
  });

  it('never changes a mail while it reads them', async () => {
    await started();
    fake.gmail.receive({ from: 'a@exemple.test', subject: 'Urgent' });
    await watch.poll();

    expect(
      gmailRequests().filter(
        ({ method, url }) => method !== 'GET' || /trash|modify|send/.test(url.pathname),
      ),
    ).toEqual([]);
    expect(fake.gmail.mails.at(-1)?.labelIds).toContain('UNREAD');
  });

  it('leaves aside the mails of the owner, those sent or drafted, and those already known', async () => {
    await started();
    fake.gmail.receive({ id: 'm-own', from: FAKE_GMAIL_ACCOUNT.toUpperCase(), subject: 'Urgent' });
    fake.gmail.receive({
      id: 'm-sent',
      from: 'a@exemple.test',
      subject: 'Urgent',
      labelIds: ['INBOX', 'SENT'],
    });
    fake.gmail.receive({ id: 'm-ok', from: 'a@exemple.test', subject: 'Urgent' });
    await watch.poll();
    // The history read again from before: the mails are known.
    db.mailAlerts.recordHistory([], '1000');
    await watch.poll();

    expect(calls).toHaveLength(1);
    expect(framedMails(calls[0]?.prompt ?? '')).toHaveLength(1);
    expect(db.mailAlerts.triageState('m-own')).toBeUndefined();
    expect(db.mailAlerts.triageState('m-sent')).toBeUndefined();
    expect(db.mailAlerts.claim('claim-1', false).batch?.alerts).toHaveLength(1);
  });

  it('leaves a mail the owner already read or archived', async () => {
    await started();
    const mail = fake.gmail.receive({ id: 'm-lu', from: 'a@exemple.test', subject: 'Urgent' });
    // Read on the PC between the history and the judgement.
    const message = client.message.bind(client);
    client.message = async (id, s) => {
      const read = await message(id, s);
      mail.labelIds = ['INBOX'];
      return read;
    };
    await watch.poll();

    expect(calls).toEqual([]);
    expect(db.mailAlerts.triageState('m-lu')).toBe('skipped');
  });

  it('starts again from now when the history is too old, and says so without anything else', async () => {
    await started();
    db.mailAlerts.recordHistory([], '10');
    fake.gmail.receive({ from: 'a@exemple.test', subject: 'Urgent' });

    await watch.poll();

    expect(calls).toEqual([]);
    expect(db.mailAlerts.watch().historyId).toBe(String(fake.gmail.historyId));
    expect(logged).toContainEqual({ level: 'info', details: {}, message: 'gmail history reset' });
  });

  it('starts again from now after a new connection, and may tell an expiry again', async () => {
    await started();
    db.mailAlerts.claim('claim-1', true);
    fake.gmail.receive({ from: 'a@exemple.test', subject: 'Urgent' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    connect();

    await watch.poll();

    expect(calls).toEqual([]);
    expect(db.mailAlerts.watch()).toMatchObject({
      connectedAt: db.googleConnection.get()?.connectedAt,
      expiryNotified: false,
    });
  });

  it('never tells of a mail received more than 24 hours ago', async () => {
    await started();
    fake.gmail.receive({
      id: 'm-vieux',
      from: 'a@exemple.test',
      subject: 'Urgent',
      receivedAt: new Date(Date.now() - ALERT_WINDOW_MS - 60_000),
    });

    await watch.poll();

    expect(calls).toEqual([]);
    expect(db.mailAlerts.triageState('m-vieux')).toBe('skipped');
  });

  it('judges again after an answer it cannot read, and leaves the mail at the third', async () => {
    await started();
    answer = () => Promise.resolve('Je ne sais pas.');
    fake.gmail.receive({ id: 'm-x', from: 'a@exemple.test', subject: 'Urgent' });

    await watch.poll();
    expect(db.mailAlerts.triageState('m-x')).toBe('pending');
    await watch.poll();
    answer = () => Promise.reject(new LlmError('http'));
    await watch.poll();

    expect(calls).toHaveLength(3);
    expect(db.mailAlerts.triageState('m-x')).toBe('skipped');
    expect(logged.filter(({ message }) => message === 'gmail triage failed')).toEqual([
      { level: 'warn', details: { reason: 'invalid_output' }, message: 'gmail triage failed' },
      { level: 'warn', details: { reason: 'invalid_output' }, message: 'gmail triage failed' },
      { level: 'warn', details: { reason: 'model' }, message: 'gmail triage failed' },
    ]);
  });

  it('judges 50 mails at most per reading, by groups of 10', async () => {
    await started();
    for (let index = 0; index < 55; index += 1) {
      fake.gmail.receive({ from: 'a@exemple.test', subject: `Mail ${String(index)}` });
    }

    await watch.poll();

    expect(calls.map(({ prompt }) => framedMails(prompt).length)).toEqual([10, 10, 10, 10, 10]);
    expect(db.mailAlerts.pendingMails(0, 100)).toHaveLength(5);
  });

  it('keeps the 100 newest mails of a reading, and leaves the others aside with their number alone', async () => {
    await started();
    for (let index = 0; index < 105; index += 1) {
      fake.gmail.receive({ id: `m-${String(index)}`, from: 'a@exemple.test', subject: 'Mail' });
    }

    await watch.poll();

    expect(logged).toContainEqual({
      level: 'warn',
      details: { dropped: 5 },
      message: 'gmail watch overflow',
    });
    expect(db.mailAlerts.triageState('m-0')).toBe('skipped');
    expect(db.mailAlerts.triageState('m-4')).toBe('skipped');
    expect(db.mailAlerts.triageState('m-5')).not.toBe('skipped');
    expect(db.mailAlerts.knownMails(['m-0', 'm-104'])).toEqual(new Set(['m-0', 'm-104']));
    expect(logged).toContainEqual({
      level: 'info',
      details: { added: 100, important: 0 },
      message: 'gmail watch',
    });
  });

  it('takes a mail whose first entry of the history is not yet in the inbox', async () => {
    await started();
    fake.gmail.receive({ id: 'm-tard', from: 'a@exemple.test', subject: 'Urgent' });
    const history = client.history.bind(client);
    client.history = async (start, s) => {
      const read = await history(start, s);
      return {
        ...read,
        added: [{ id: 'm-tard', threadId: 'm-tard', labelIds: ['UNREAD'] }, ...read.added],
      };
    };

    await watch.poll();

    expect(db.mailAlerts.triageState('m-tard')).toBe('important');
  });

  it('judges the other mails when one cannot be read, and leaves that one at the third reading', async () => {
    await started();
    fake.gmail.receive({ id: 'm-casse', from: 'a@exemple.test', subject: 'Urgent' });
    fake.gmail.receive({ id: 'm-ok', from: 'a@exemple.test', subject: 'Urgent' });
    const mail = client.mail.bind(client);
    client.mail = (id, maxText, s) =>
      id === 'm-casse' ? Promise.reject(new GoogleError('unavailable', 500)) : mail(id, maxText, s);

    await watch.poll();
    expect(db.mailAlerts.triageState('m-ok')).toBe('important');
    expect(db.mailAlerts.triageState('m-casse')).toBe('pending');
    await watch.poll();
    await watch.poll();

    expect(db.mailAlerts.triageState('m-casse')).toBe('skipped');
    expect(logged.filter(({ message }) => message === 'gmail triage failed')).toEqual([
      { level: 'warn', details: { reason: 'unavailable' }, message: 'gmail triage failed' },
      { level: 'warn', details: { reason: 'unavailable' }, message: 'gmail triage failed' },
      { level: 'warn', details: { reason: 'unavailable' }, message: 'gmail triage failed' },
    ]);
  });

  it('gives the model the whole memory card', async () => {
    db.memory.add('Mails : toujours la banque');
    await started();
    fake.gmail.receive({ from: 'a@exemple.test', subject: 'Urgent' });

    await watch.poll();

    expect(calls[0]?.instructions).toContain('Mails : toujours la banque');
  });

  it('waits for the reply in progress, two minutes at most', async () => {
    await started();
    fake.gmail.receive({ from: 'a@exemple.test', subject: 'Urgent' });
    replies.inFlight = 1;

    const poll = watch.poll();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toEqual([]);
    timers.advance(REPLY_WAIT_MS - 10_000);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toEqual([]);
    timers.advance(10_000);
    await poll;

    expect(calls).toHaveLength(1);
  });

  it('logs numbers only: never an id, an address, a subject nor a text', async () => {
    await started();
    fake.gmail.receive({
      id: 'm-secret',
      from: 'Secret <secret@exemple.test>',
      subject: 'Urgent secret',
    });

    await watch.poll();

    expect(logged).toContainEqual({
      level: 'info',
      details: { added: 1, important: 1 },
      message: 'gmail watch',
    });
    expect(JSON.stringify(logged)).not.toMatch(/secret|m-secret|exemple/i);
  });

  it('logs a failure of Gmail by its reason alone, and goes on at the next reading', async () => {
    await started();
    const history = client.history.bind(client);
    client.history = () => Promise.reject(new GoogleError('unavailable', 503));
    await watch.poll();
    client.history = history;
    fake.gmail.receive({ from: 'a@exemple.test', subject: 'Urgent' });
    await watch.poll();

    expect(logged).toContainEqual({
      level: 'warn',
      details: { reason: 'unavailable' },
      message: 'gmail watch failed',
    });
    expect(calls).toHaveLength(1);
  });

  it('reads every 5 minutes once started, purges at once then every day, and stops on close', async () => {
    connect();
    switchAlerts(true);
    const old = Date.now() - MAIL_RETENTION_MS - 60_000;
    db.mailAlerts.markImportant({
      messageId: 'm-ancien',
      threadId: 't',
      sender: 's',
      subject: 'o',
      summary: 'r',
      reason: 'x',
      receivedAt: old,
    });

    build().start();
    await watch.poll();
    expect(db.mailAlerts.claim('claim-1', false).batch).toBeNull();
    const profiles = () =>
      gmailRequests().filter(({ url }) => url.pathname.endsWith('/profile')).length;
    const histories = () =>
      gmailRequests().filter(({ url }) => url.pathname.endsWith('/history')).length;
    expect(profiles()).toBe(1);
    timers.advance(MAIL_WATCH_INTERVAL_MS);
    await watch.poll();
    expect(histories()).toBe(1);
    expect(MAIL_PURGE_INTERVAL_MS).toBe(24 * 3_600_000);

    await watch.close();
    expect(timers.pending()).toBe(0);
    timers.advance(MAIL_WATCH_INTERVAL_MS);
    expect(histories()).toBe(1);
  });
});
