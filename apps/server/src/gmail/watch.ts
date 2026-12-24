import { DEFAULT_GMAIL_SETTINGS, gmailSettingsSchema, type GmailSettings } from '@murphy/shared';
import type { Db } from '../db/client.js';
import { readJson } from '../db/json.js';
import { GMAIL_KEY } from '../db/settings.js';
import type { GmailClient } from '../google/gmail.js';
import { GoogleError } from '../google/http.js';
import { grantedRights } from '../google/oauth.js';
import { LlmError, NO_THINKING, type LlmClient } from '../llm/client.js';
import type { CardFact } from '../memory/replyMemory.js';
import type { Timers } from '../timers.js';
import { mailAddressText, type GmailAccount } from '../tools/gmailCommon.js';
import {
  parseTriage,
  TRIAGE_TEXT_LENGTH,
  triageInstructions,
  triagePrompt,
  type TriageMail,
} from './triage.js';

/** How often the inbox is read. */
export const MAIL_WATCH_INTERVAL_MS = 5 * 60_000;

/** How often the old judgements and alerts are purged, besides at the start. */
export const MAIL_PURGE_INTERVAL_MS = 24 * 3_600_000;

/** How long the judgements, the alerts and the batches are kept. */
export const MAIL_RETENTION_MS = 30 * 24 * 3_600_000;

/** A mail received longer ago is never told: no late notice. */
export const ALERT_WINDOW_MS = 24 * 3_600_000;

/** The most mails judged in one reading; the others wait for the next. */
const MAX_JUDGED_PER_READING = 50;

/** How many mails one call of the model judges. */
const TRIAGE_GROUP_SIZE = 10;

/** After this many answers the model failed to give, a mail is left. */
const MAX_TRIAGE_ATTEMPTS = 3;

/** The most new mails one reading takes from the history: the newest. */
const MAX_NEW_PER_READING = 100;

/** How long the judgement waits for the replies of Murphy in progress, at most. */
export const REPLY_WAIT_MS = 2 * 60_000;

/** How often the judgement looks again whether a reply is still in progress. */
const REPLY_CHECK_MS = 5_000;

/** How long one call of the judgement may take. */
const TRIAGE_TIMEOUT_MS = 60_000;

/** How many mails are read from Gmail at the same time. */
const READ_GROUP_SIZE = 10;

/** Where the reading tells what it did, in numbers only; satisfied by Fastify's logger. */
export interface MailWatchLog {
  info(details: object, message: string): void;
  warn(details: object, message: string): void;
}

/** The reading of the inbox and the judgement of each new mail (#440). */
export interface MailWatch {
  /** Purges at once and every day, and reads the inbox at once and every 5 minutes. */
  start(): void;
  /**
   * One reading now, when Gmail is connected and the switch on: the one in progress, if any.
   * Never rejects: every failure is logged with a fixed reason.
   */
  poll(): Promise<void>;
  /** Stops the timers, aborts the reading in progress, and resolves once it has settled. */
  close(): Promise<void>;
}

/** The settings of Gmail as stored, or the default ones when none read. */
export function readGmailSettings(db: Pick<Db, 'settings'>): GmailSettings {
  const stored = db.settings.get(GMAIL_KEY);
  if (stored === undefined) return DEFAULT_GMAIL_SETTINGS;
  return gmailSettingsSchema.safeParse(readJson(stored)).data ?? DEFAULT_GMAIL_SETTINGS;
}

/** Whether Gmail works: a connection that holds its right, not expired. */
export function gmailConnected(db: Pick<Db, 'googleConnection'>): boolean {
  const connection = db.googleConnection.get();
  return connection?.state === 'connected' && grantedRights(connection.scope).gmail;
}

/** Why a reading or a judgement stopped, for the log: never a content, only a fixed motif. */
type WatchFailure = GoogleError['reason'] | 'model' | 'timeout' | 'invalid_output' | 'internal';

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let at = 0; at < items.length; at += size) result.push(items.slice(at, at + size));
  return result;
}

/** Each item read, in groups; those gone meanwhile (404) left aside. */
async function readEach<I, T>(
  items: readonly I[],
  read: (item: I) => Promise<T>,
): Promise<{ item: I; value: T | undefined }[]> {
  const result: { item: I; value: T | undefined }[] = [];
  for (const group of chunks(items, READ_GROUP_SIZE)) {
    const values = await Promise.all(
      group.map((item) =>
        read(item).then(
          (value) => ({ item, value }),
          (error: unknown) => {
            if (error instanceof GoogleError && error.reason === 'notFound') {
              return { item, value: undefined };
            }
            throw error;
          },
        ),
      ),
    );
    result.push(...values);
  }
  return result;
}

export function createMailWatch(deps: {
  db: Db;
  /** Gmail, when Google is configured; without it, the reading never reads anything. */
  gmail: { client: GmailClient; account: GmailAccount } | undefined;
  llm: LlmClient;
  timers: Timers;
  log: MailWatchLog;
  /** The replies of Murphy in progress: the judgement waits for them, `REPLY_WAIT_MS` at most. */
  replies: { readonly inFlight: number };
}): MailWatch {
  const { db, gmail, llm, timers, log, replies } = deps;
  const now = () => db.now();
  let running: Promise<void> | undefined;
  let controller: AbortController | undefined;
  let closed = false;
  const intervals: unknown[] = [];

  /** Resolves once no reply is in progress, or `REPLY_WAIT_MS` later; rejects on abort. */
  function quiet(signal: AbortSignal): Promise<void> {
    if (replies.inFlight === 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const end = (): void => {
        timers.clearInterval(check);
        timers.clearTimeout(deadline);
        signal.removeEventListener('abort', aborted);
      };
      const check = timers.setInterval(() => {
        if (replies.inFlight > 0) return;
        end();
        resolve();
      }, REPLY_CHECK_MS);
      const deadline = timers.setTimeout(() => {
        end();
        resolve();
      }, REPLY_WAIT_MS);
      const aborted = (): void => {
        end();
        reject(signal.reason as Error);
      };
      signal.addEventListener('abort', aborted);
    });
  }

  /** The memory card as the chat reads it, the oldest fact first under `f1`. */
  function card(): CardFact[] {
    return [...db.memory.list()].reverse().map((fact, index) => ({
      ref: `f${String(index + 1)}`,
      origin: fact.origin,
      text: fact.text,
    }));
  }

  /** The new mails of the history, without the owner's own, kept pending; how many were new. */
  async function readHistory(
    client: GmailClient,
    account: GmailAccount,
    historyId: string,
    signal: AbortSignal,
  ): Promise<number> {
    const history = await client.history(historyId, signal);
    // The labels of each entry first: a mail may reach the inbox in a later entry than its first.
    const seen = new Set<string>();
    const candidates = history.added.filter(({ id, labelIds }) => {
      const inbox =
        labelIds.includes('INBOX') && !labelIds.includes('SENT') && !labelIds.includes('DRAFT');
      if (!inbox || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    const known = db.mailAlerts.knownMails(candidates.map(({ id }) => id));
    const unknown = candidates.filter(({ id }) => !known.has(id));
    // The newest only: past them, the reading was stopped too long to tell anything in time. The
    // others are kept as left aside, never judged, and only their number is logged.
    const fresh = unknown.slice(-MAX_NEW_PER_READING);
    const dropped = unknown.slice(0, unknown.length - fresh.length).map(({ id }) => id);
    if (dropped.length > 0) log.warn({ dropped: dropped.length }, 'gmail watch overflow');
    const owner = fresh.length === 0 ? '' : (await account.address(db, signal)).toLowerCase();
    const read = await readEach(fresh, ({ id }) => client.message(id, signal));
    const mails = read.flatMap(({ value }) => {
      if (value === undefined || value.from?.address.toLowerCase() === owner) return [];
      const received = value.date === null ? now() : Date.parse(value.date);
      return [{ messageId: value.id, receivedAt: received }];
    });
    return db.mailAlerts.recordHistory(mails, history.historyId, dropped);
  }

  /** Judges one group of pending mails; returns how many were important. */
  async function judgeGroup(
    client: GmailClient,
    group: readonly { messageId: string; receivedAt: number }[],
    signal: AbortSignal,
  ): Promise<number> {
    // Each mail read on its own: one that cannot be read never holds the others back.
    const read = await readEach(group, async ({ messageId }) => {
      try {
        return { mail: await client.mail(messageId, TRIAGE_TEXT_LENGTH, signal) };
      } catch (error) {
        // Gone from Gmail (left aside by `readEach`), the reading stopped, or Gmail disconnected:
        // not a failure of this mail.
        if (
          signal.aborted ||
          (error instanceof GoogleError &&
            (error.reason === 'notFound' || error.reason === 'disconnected'))
        ) {
          throw error;
        }
        const failure: WatchFailure = error instanceof GoogleError ? error.reason : 'internal';
        return { failure };
      }
    });
    const toJudge: {
      ref: string;
      messageId: string;
      receivedAt: number;
      mail: TriageMail & {
        threadId: string;
        sender: string;
      };
    }[] = [];
    for (const { item, value: answer } of read) {
      if (answer !== undefined && 'failure' in answer) {
        db.mailAlerts.failAttempt([item.messageId], MAX_TRIAGE_ATTEMPTS);
        log.warn({ reason: answer.failure }, 'gmail triage failed');
        continue;
      }
      const value = answer?.mail;
      // Gone from Gmail, or already read or archived by the owner: nothing to tell.
      if (value === undefined || !value.unread || !value.labelIds.includes('INBOX')) {
        db.mailAlerts.markJudged(item.messageId, 'skipped');
        continue;
      }
      const ref = `mail${String(toJudge.length + 1)}`;
      toJudge.push({
        ref,
        messageId: item.messageId,
        receivedAt: item.receivedAt,
        mail: {
          ref,
          from: mailAddressText(value.from),
          subject: value.subject,
          date: value.date,
          text: value.text,
          threadId: value.threadId,
          sender:
            value.from?.name !== undefined && value.from.name !== ''
              ? value.from.name
              : (value.from?.address ?? ''),
        },
      });
    }
    if (toJudge.length === 0) return 0;
    const ids = toJudge.map(({ messageId }) => messageId);
    const timeout = new AbortController();
    const timer = timers.setTimeout(() => {
      timeout.abort();
    }, TRIAGE_TIMEOUT_MS);
    let raw: string;
    try {
      raw = await llm.complete({
        instructions: triageInstructions(card()),
        prompt: triagePrompt(toJudge.map(({ mail }) => mail)),
        signal: AbortSignal.any([signal, timeout.signal]),
        // A sorting needs no reasoning (#523).
        extraBody: NO_THINKING,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      const reason: WatchFailure = timeout.signal.aborted
        ? 'timeout'
        : error instanceof LlmError
          ? 'model'
          : 'internal';
      db.mailAlerts.failAttempt(ids, MAX_TRIAGE_ATTEMPTS);
      log.warn({ reason }, 'gmail triage failed');
      return 0;
    } finally {
      timers.clearTimeout(timer);
    }
    const judged = parseTriage(
      raw,
      toJudge.map(({ ref }) => ref),
    );
    if (judged === undefined) {
      db.mailAlerts.failAttempt(ids, MAX_TRIAGE_ATTEMPTS);
      log.warn({ reason: 'invalid_output' satisfies WatchFailure }, 'gmail triage failed');
      return 0;
    }
    let important = 0;
    for (const { ref, messageId, receivedAt, mail } of toJudge) {
      const judgement = judged.get(ref);
      if (judgement === undefined) {
        db.mailAlerts.failAttempt([messageId], MAX_TRIAGE_ATTEMPTS);
      } else if (judgement.important) {
        db.mailAlerts.markImportant({
          messageId,
          threadId: mail.threadId,
          sender: mail.sender,
          subject: mail.subject,
          summary: judgement.summary,
          reason: judgement.reason,
          receivedAt,
        });
        important += 1;
      } else {
        db.mailAlerts.markJudged(messageId, 'ordinary');
      }
    }
    return important;
  }

  /** Judges the pending mails of the last 24 hours, 50 at most; returns how many were important. */
  async function triage(client: GmailClient, signal: AbortSignal): Promise<number> {
    const since = now() - ALERT_WINDOW_MS;
    db.mailAlerts.skipPendingBefore(since);
    const pending = db.mailAlerts.pendingMails(since, MAX_JUDGED_PER_READING);
    if (pending.length === 0) return 0;
    await quiet(signal);
    let important = 0;
    for (const group of chunks(pending, TRIAGE_GROUP_SIZE)) {
      important += await judgeGroup(client, group, signal);
    }
    return important;
  }

  async function read(signal: AbortSignal): Promise<void> {
    if (gmail === undefined || !readGmailSettings(db).alerts || !gmailConnected(db)) return;
    const connectedAt = db.googleConnection.get()?.connectedAt ?? null;
    const { client, account } = gmail;
    const state = db.mailAlerts.watch();
    let added = 0;
    if (state.historyId === null || state.connectedAt !== connectedAt || connectedAt === null) {
      // The first reading, or a new connection: from now on, no mail of before is judged.
      const { historyId } = await client.profile(signal);
      db.mailAlerts.restartWatch(historyId, connectedAt ?? now());
    } else {
      try {
        added = await readHistory(client, account, state.historyId, signal);
      } catch (error) {
        if (!(error instanceof GoogleError) || error.reason !== 'notFound' || signal.aborted) {
          throw error;
        }
        // The history is too old (the server stopped for more than a week): from now on.
        const { historyId } = await client.profile(signal);
        db.mailAlerts.restartWatch(historyId, connectedAt);
        log.info({}, 'gmail history reset');
      }
    }
    const important = await triage(client, signal);
    if (added > 0 || important > 0) log.info({ added, important }, 'gmail watch');
  }

  function poll(): Promise<void> {
    if (closed) return Promise.resolve();
    if (running !== undefined) return running;
    const own = new AbortController();
    controller = own;
    const run = read(own.signal)
      .catch((error: unknown) => {
        if (own.signal.aborted) return;
        const reason: WatchFailure = error instanceof GoogleError ? error.reason : 'internal';
        log.warn({ reason }, 'gmail watch failed');
      })
      .finally(() => {
        running = undefined;
        controller = undefined;
      });
    running = run;
    return run;
  }

  function purge(): void {
    try {
      db.mailAlerts.purge(now() - MAIL_RETENTION_MS);
    } catch {
      log.warn({ reason: 'internal' satisfies WatchFailure }, 'gmail purge failed');
    }
  }

  return {
    start() {
      if (closed) return;
      purge();
      intervals.push(timers.setInterval(purge, MAIL_PURGE_INTERVAL_MS));
      intervals.push(
        timers.setInterval(() => {
          void poll();
        }, MAIL_WATCH_INTERVAL_MS),
      );
      void poll();
    },
    poll,
    async close() {
      closed = true;
      for (const interval of intervals.splice(0)) timers.clearInterval(interval);
      controller?.abort();
      await running;
    },
  };
}
