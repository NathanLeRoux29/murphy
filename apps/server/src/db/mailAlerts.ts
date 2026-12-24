import {
  cleanLine,
  MAX_ALERT_SENDER_LENGTH,
  MAX_ALERT_SUBJECT_LENGTH,
  MAX_MAILS_SHOWN,
  MAX_MAIL_SUMMARY_LENGTH,
  MAX_TITLE_LENGTH,
} from '@murphy/shared';
import { and, asc, eq, gte, inArray, isNull, lt, max, sql } from 'drizzle-orm';
import { shortened } from '../text';
import type { DrizzleDb } from './client';
import { conversations, gmailWatch, mailAlertBatches, mailAlerts, mailTriage } from './schema';

/** The only row of `gmail_watch`. */
const WATCH_ROW = 1;

/** How many ids one query of `knownMails` holds, well below the variables SQLite allows. */
const KNOWN_MAILS_PACKET = 500;

/** The longest reason kept of a judgement: a short phrase for the model of the next turn. */
const MAX_ALERT_REASON_LENGTH = 200;

/** Where the reading of the inbox stands (`gmail_watch`), as a fresh base reads it at first. */
interface MailWatchState {
  historyId: string | null;
  connectedAt: number | null;
  expiryNotified: boolean;
  lastPollAt: number | null;
}

/** A new mail of the inbox found by the reading, by its Gmail id. */
interface NewMail {
  messageId: string;
  /** When Gmail received it, in milliseconds since the epoch. */
  receivedAt: number;
}

/** A mail Murphy judged important, as its alert keeps it. */
export interface ImportantMail {
  messageId: string;
  threadId: string;
  sender: string;
  subject: string;
  summary: string;
  reason: string;
  receivedAt: number;
}

/** What a claim gives: the batch of its alerts, if any, and the notice of an expired access. */
interface Claim {
  batch: { id: string; alerts: ImportantMail[] } | null;
  accessExpired: boolean;
}

export interface MailAlertStore {
  /** Where the reading stands; nothing read yet on a fresh base. */
  watch(): MailWatchState;
  /**
   * The reading starts again from `historyId`, for the connection made at `connectedAt`: the
   * notice of an expired access may be given again.
   */
  restartWatch(historyId: string, connectedAt: number): void;
  /**
   * The new mails found, `pending` unless already known, and those the reading left aside
   * (`skipped`: too many at once), then the history id the next reading starts from: in one
   * transaction, the history id last. Returns how many mails were new and pending.
   */
  recordHistory(mails: readonly NewMail[], historyId: string, skipped?: readonly string[]): number;
  /** Which of the mails the reading already found. */
  knownMails(ids: readonly string[]): Set<string>;
  /** The mails still to judge received before `before` are left: no late notice. Returns how many. */
  skipPendingBefore(before: number): number;
  /** At most `limit` mails still to judge received since `since`, the oldest first. */
  pendingMails(
    since: number,
    limit: number,
  ): { messageId: string; receivedAt: number; attempts: number }[];
  /** Where the judgement of a mail stands; `undefined` for a mail the reading never found. */
  triageState(messageId: string): (typeof mailTriage.$inferSelect)['state'] | undefined;
  /** A mail judged ordinary, or left (gone from Gmail, read meanwhile). */
  markJudged(messageId: string, state: 'ordinary' | 'skipped'): void;
  /**
   * A mail judged important, and its alert, not delivered yet: its sender, subject, summary and
   * reason each cleaned to one visible line and cut. A mail already alerted is left as it is.
   */
  markImportant(mail: ImportantMail): void;
  /** The model failed to judge these mails once more: at `maxAttempts`, they are left. */
  failAttempt(ids: readonly string[], maxAttempts: number): void;
  /**
   * The claim `claimId` of the phone, in one transaction: the batch it already took, or a new one
   * that gathers the alerts not delivered, the oldest first and as many as `gmail_show` shows
   * (`MAX_MAILS_SHOWN`), the rest left to the next claim (`null` without any), delivered from
   * then on. Its `accessExpired` is `expired` the first time only, until the reading starts
   * again on a new connection; the same claim gives back the same answer.
   */
  claim(claimId: string, expired: boolean): Claim;
  /**
   * The conversation of a batch, where the app launches Murphy's turn: the one already linked, or
   * a new one titled after its mails (`mailBatchTitle`), in one transaction. `undefined` for a
   * batch unknown, or without alerts.
   */
  batchConversation(batchId: string): string | undefined;
  /** The alerts of the batch of a conversation, in order; `undefined` for any other conversation. */
  conversationBatch(conversationId: string): ImportantMail[] | undefined;
  /**
   * The switch was turned off: the mails still to judge are left, the alerts not delivered
   * dropped, and the next reading starts from now.
   */
  switchedOff(): void;
  /** Erases the judgements, the alerts and the batches older than `before`. */
  purge(before: number): void;
}

/** The title of the conversation of a batch: the subject of its one mail, or how many they are. */
export function mailBatchTitle(subjects: readonly string[]): string {
  if (subjects.length !== 1) return `${String(subjects.length)} mails importants`;
  const subject = cleanLine(subjects[0] ?? '');
  return subject === '' ? 'Mail important' : shortened(subject, MAX_TITLE_LENGTH);
}

/** A text of the alert as one visible line, cut at `limit`. */
function line(text: string, limit: number): string {
  return shortened(cleanLine(text), limit);
}

/**
 * The store of the alerts of important mails. What is erased (the purge, the switch turned off)
 * goes through `afterErase`: senders, subjects and summaries stay neither in the file nor in the
 * write-ahead log.
 */
export function createMailAlertStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
  afterErase: () => void,
): MailAlertStore {
  const selectAlert = {
    messageId: mailAlerts.messageId,
    threadId: mailAlerts.threadId,
    sender: mailAlerts.sender,
    subject: mailAlerts.subject,
    summary: mailAlerts.summary,
    reason: mailAlerts.reason,
    receivedAt: mailAlerts.receivedAt,
  };

  function readWatch(): MailWatchState {
    const row = db.select().from(gmailWatch).where(eq(gmailWatch.id, WATCH_ROW)).get();
    return {
      historyId: row?.historyId ?? null,
      connectedAt: row?.connectedAt ?? null,
      expiryNotified: row?.expiryNotified ?? false,
      lastPollAt: row?.lastPollAt ?? null,
    };
  }

  function writeWatch(change: Partial<typeof gmailWatch.$inferInsert>): void {
    db.insert(gmailWatch)
      .values({ id: WATCH_ROW, ...change })
      .onConflictDoUpdate({ target: gmailWatch.id, set: change })
      .run();
  }

  function alertsOf(batchId: string): ImportantMail[] {
    return db
      .select(selectAlert)
      .from(mailAlerts)
      .where(eq(mailAlerts.batchId, batchId))
      .orderBy(asc(mailAlerts.seq))
      .all();
  }

  return {
    watch: () => readWatch(),

    restartWatch(historyId, connectedAt) {
      writeWatch({ historyId, connectedAt, expiryNotified: false, lastPollAt: now() });
    },

    recordHistory(mails, historyId, skipped = []) {
      return db.transaction((tx) => {
        const createdAt = now();
        let added = 0;
        for (const { messageId, receivedAt } of mails) {
          const result = tx
            .insert(mailTriage)
            .values({ messageId, state: 'pending', attempts: 0, receivedAt, createdAt })
            .onConflictDoNothing()
            .run();
          added += result.changes;
        }
        // After the new ones, which win. Never judged, but known: a later reading does not take them for new.
        for (const messageId of skipped) {
          tx.insert(mailTriage)
            .values({ messageId, state: 'skipped', attempts: 0, receivedAt: createdAt, createdAt })
            .onConflictDoNothing()
            .run();
        }
        // Last: a reading cut short before this line finds the same mails again, known by then.
        writeWatch({ historyId, lastPollAt: createdAt });
        return added;
      });
    },

    knownMails(ids) {
      const known = new Set<string>();
      // By packets: SQLite bounds the variables of one statement.
      for (let at = 0; at < ids.length; at += KNOWN_MAILS_PACKET) {
        const rows = db
          .select({ messageId: mailTriage.messageId })
          .from(mailTriage)
          .where(inArray(mailTriage.messageId, ids.slice(at, at + KNOWN_MAILS_PACKET)))
          .all();
        for (const { messageId } of rows) known.add(messageId);
      }
      return known;
    },

    skipPendingBefore(before) {
      return db
        .update(mailTriage)
        .set({ state: 'skipped' })
        .where(and(eq(mailTriage.state, 'pending'), lt(mailTriage.receivedAt, before)))
        .run().changes;
    },

    pendingMails(since, limit) {
      return db
        .select({
          messageId: mailTriage.messageId,
          receivedAt: mailTriage.receivedAt,
          attempts: mailTriage.attempts,
        })
        .from(mailTriage)
        .where(and(eq(mailTriage.state, 'pending'), gte(mailTriage.receivedAt, since)))
        .orderBy(asc(mailTriage.receivedAt), asc(mailTriage.messageId))
        .limit(limit)
        .all();
    },

    triageState(messageId) {
      return db
        .select({ state: mailTriage.state })
        .from(mailTriage)
        .where(eq(mailTriage.messageId, messageId))
        .get()?.state;
    },

    markJudged(messageId, state) {
      db.update(mailTriage).set({ state }).where(eq(mailTriage.messageId, messageId)).run();
    },

    markImportant(mail) {
      db.transaction((tx) => {
        tx.insert(mailTriage)
          .values({
            messageId: mail.messageId,
            state: 'important',
            attempts: 0,
            receivedAt: mail.receivedAt,
            createdAt: now(),
          })
          .onConflictDoUpdate({ target: mailTriage.messageId, set: { state: 'important' } })
          .run();
        const last = tx
          .select({ seq: max(mailAlerts.seq) })
          .from(mailAlerts)
          .get();
        tx.insert(mailAlerts)
          .values({
            id: newId(),
            seq: (last?.seq ?? 0) + 1,
            messageId: mail.messageId,
            threadId: mail.threadId,
            sender: line(mail.sender, MAX_ALERT_SENDER_LENGTH),
            subject: line(mail.subject, MAX_ALERT_SUBJECT_LENGTH),
            summary: line(mail.summary, MAX_MAIL_SUMMARY_LENGTH),
            reason: line(mail.reason, MAX_ALERT_REASON_LENGTH),
            receivedAt: mail.receivedAt,
          })
          .onConflictDoNothing()
          .run();
      });
    },

    failAttempt(ids, maxAttempts) {
      if (ids.length === 0) return;
      db.transaction((tx) => {
        const pending = and(
          eq(mailTriage.state, 'pending'),
          inArray(mailTriage.messageId, [...ids]),
        );
        tx.update(mailTriage)
          .set({ attempts: sql`${mailTriage.attempts} + 1` })
          .where(pending)
          .run();
        tx.update(mailTriage)
          .set({ state: 'skipped' })
          .where(and(pending, gte(mailTriage.attempts, maxAttempts)))
          .run();
      });
    },

    claim(claimId, expired) {
      return db.transaction((tx) => {
        const taken = tx
          .select({ id: mailAlertBatches.id, accessExpired: mailAlertBatches.accessExpired })
          .from(mailAlertBatches)
          .where(eq(mailAlertBatches.claimId, claimId))
          .get();
        if (taken !== undefined) {
          const alerts = alertsOf(taken.id);
          return {
            batch: alerts.length === 0 ? null : { id: taken.id, alerts },
            accessExpired: taken.accessExpired,
          };
        }
        const accessExpired = expired && !readWatch().expiryNotified;
        if (accessExpired) writeWatch({ expiryNotified: true });
        const id = newId();
        tx.insert(mailAlertBatches).values({ id, claimId, accessExpired, createdAt: now() }).run();
        // As many as gmail_show shows (#519): the rest waits for the next claim, oldest first.
        const batched = tx
          .select({ id: mailAlerts.id })
          .from(mailAlerts)
          .where(isNull(mailAlerts.batchId))
          .orderBy(asc(mailAlerts.seq))
          .limit(MAX_MAILS_SHOWN)
          .all()
          .map((alert) => alert.id);
        if (batched.length > 0) {
          tx.update(mailAlerts).set({ batchId: id }).where(inArray(mailAlerts.id, batched)).run();
        }
        const alerts = alertsOf(id);
        return { batch: alerts.length === 0 ? null : { id, alerts }, accessExpired };
      });
    },

    batchConversation(batchId) {
      return db.transaction((tx) => {
        const batch = tx
          .select({ conversationId: mailAlertBatches.conversationId })
          .from(mailAlertBatches)
          .where(eq(mailAlertBatches.id, batchId))
          .get();
        if (batch === undefined) return undefined;
        if (batch.conversationId !== null) return batch.conversationId;
        const alerts = alertsOf(batchId);
        if (alerts.length === 0) return undefined;
        const timestamp = now();
        const id = newId();
        tx.insert(conversations)
          .values({
            id,
            title: mailBatchTitle(alerts.map(({ subject }) => subject)),
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .run();
        tx.update(mailAlertBatches)
          .set({ conversationId: id })
          .where(eq(mailAlertBatches.id, batchId))
          .run();
        return id;
      });
    },

    conversationBatch(conversationId) {
      const batch = db
        .select({ id: mailAlertBatches.id })
        .from(mailAlertBatches)
        .where(eq(mailAlertBatches.conversationId, conversationId))
        .get();
      return batch === undefined ? undefined : alertsOf(batch.id);
    },

    switchedOff() {
      db.transaction((tx) => {
        tx.update(mailTriage)
          .set({ state: 'skipped' })
          .where(eq(mailTriage.state, 'pending'))
          .run();
        tx.delete(mailAlerts).where(isNull(mailAlerts.batchId)).run();
        writeWatch({ historyId: null });
      });
      afterErase();
    },

    purge(before) {
      db.transaction((tx) => {
        tx.delete(mailTriage).where(lt(mailTriage.createdAt, before)).run();
        // A batch goes with its alerts: none is ever delivered a second time.
        tx.delete(mailAlertBatches).where(lt(mailAlertBatches.createdAt, before)).run();
        tx.delete(mailAlerts).where(lt(mailAlerts.receivedAt, before)).run();
      });
      afterErase();
    },
  };
}
