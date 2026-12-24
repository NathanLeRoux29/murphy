import {
  GREETING_PERIODS,
  greetingBatchSchema,
  type Greeting,
  type GreetingsResponse,
} from '@murphy/shared';
import { createHash } from 'node:crypto';
import type { Db } from '../db/client.js';
import { GREETINGS_STATE_KEY } from '../db/greetings.js';
import { memoryCardSection } from '../llm/chatInstructions.js';
import { LlmError, NO_THINKING, type LlmClient } from '../llm/client.js';
import type { CardFact } from '../memory/replyMemory.js';
import type { Timers } from '../timers.js';
import { formatFrenchDate, previousDay, seasonOf, utcDate } from './dates.js';
import { GREETING_INSTRUCTIONS, GREETING_REVIEW_INSTRUCTIONS } from './instructions.js';

/** How many times the model may be asked for one date, whatever the outcome: then nothing until the next day. */
export const MAX_GREETING_ATTEMPTS_PER_DATE = 3;

/** How long the generation of one batch may take before the attempt is abandoned. */
export const GREETING_TIMEOUT_MS = 30_000;

/** How long the review of one batch may take before the attempt is abandoned. */
export const GREETING_REVIEW_TIMEOUT_MS = 30_000;

/** Where the greetings tell what they prepared, and what failed; satisfied by Fastify's logger. */
export interface GreetingLog {
  info(details: object, message: string): void;
  warn(details: object, message: string): void;
}

/** What Murphy says when a new conversation opens, prepared once a day by the model. */
export interface Greetings {
  /**
   * The greetings of the date, at once: an empty list while none is prepared. When the date has
   * none, or when the memory changed since the batch was prepared, and the date still has attempts
   * left, starts one generation in the background — one at a time, and the answer never waits.
   * Never starts anything once the server is closing.
   */
  forDate(date: string): GreetingsResponse;
  /** The server's today, `AAAA-MM-JJ`, as the route checks the date asked against it. */
  today(): string;
  /**
   * The server is closing: aborts the attempt in flight, its review included, and resolves once
   * it has settled. `forDate` starts nothing any more.
   */
  close(): Promise<void>;
}

/** The generation state of one date, as the settings keep it. */
interface DayState {
  /** How many times the model was asked for this date, whatever the outcome. */
  attempts: number;
  /** The SHA-256 of what the memory card looked like when the batch was prepared. */
  memory: string;
}

/** The states of the recent dates, as the single `greetings` setting holds them. */
type GreetingState = Partial<Record<string, DayState>>;

/** The state as stored, read defensively: a value of another version reads as no state. */
function readState(store: Db): GreetingState {
  const raw = store.settings.get(GREETINGS_STATE_KEY);
  if (raw === undefined) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null) return {};
  const state: GreetingState = {};
  for (const [date, value] of Object.entries(parsed)) {
    if (
      typeof value === 'object' &&
      value !== null &&
      typeof (value as DayState).attempts === 'number' &&
      typeof (value as DayState).memory === 'string'
    ) {
      state[date] = {
        attempts: (value as DayState).attempts,
        memory: (value as DayState).memory,
      };
    }
  }
  return state;
}

/**
 * The SHA-256 of what the generation may build on: the facts of the card, and nothing of the
 * conversations. The hash alone reaches the settings: a fact erased stays out of the database,
 * as `secure_delete` wants it.
 */
function memoryFingerprint(store: Db): string {
  const listed = store.memory
    .list()
    .map((fact) => `${fact.id}:${fact.origin}:${fact.text}`)
    .join('\n');
  return createHash('sha256').update(listed).digest('hex');
}

/** The prompt of one generation: the day, the season, and the card framed exactly like the chat's. */
function greetingPrompt(date: string, card: readonly CardFact[]): string {
  return [
    `Date : ${formatFrenchDate(date)}`,
    `Saison : ${seasonOf(date)}`,
    memoryCardSection(card),
  ].join('\n');
}

/** Why an attempt stopped, for the log: never a content, only a fixed motif. */
type GreetingFailure =
  | 'timeout'
  | 'aborted'
  | 'model'
  | 'internal'
  | 'invalid_output'
  | 'invalid_review'
  | 'card_changed';

/** The model's answer as JSON, or `undefined`: a syntax error is one invalid output more. */
function parseAnswer(raw: string): unknown {
  // A code fence around the JSON is stripped, as the title reads its own answer.
  const stripped = raw
    .trim()
    .replace(/^```[^\n]*\n/, '')
    .replace(/\n?```$/, '');
  try {
    return JSON.parse(stripped);
  } catch {
    return undefined;
  }
}

/** The periods of the day, in the order the greetings come in. */
const PERIOD_ORDER = new Map(GREETING_PERIODS.map((period, index) => [period, index]));

/** The phrases in the order of the moments, the ones of a moment in the order they came. */
function inPeriodOrder(greetings: readonly Greeting[]): Greeting[] {
  // A stable sort: the phrases of a moment keep the order the generation gave them.
  return [...greetings].sort(
    (left, right) => (PERIOD_ORDER.get(left.period) ?? 0) - (PERIOD_ORDER.get(right.period) ?? 0),
  );
}

/** Whether the review kept the moments where the generation put them, three per moment. */
function keptThePeriods(before: readonly Greeting[], after: readonly Greeting[]): boolean {
  // The batch schema already takes only three per period: the review may not add, drop, or move
  // one. Its periods must also sit where the generation's did, phrase after phrase.
  return before.every((greeting, index) => after[index]?.period === greeting.period);
}

export function createGreetings(deps: {
  db: Db;
  llm: LlmClient;
  timers: Timers;
  log: GreetingLog;
}): Greetings {
  const { db, llm, timers, log } = deps;
  // One clock only: the database's, the one the stores were built on.
  const now = () => db.now();
  const today = () => utcDate(now());
  let running = false;
  let inFlight: AbortController | undefined;
  let closed = false;
  /** Resolves once the generation in flight, if any, has settled. */
  let settling: Promise<void> = Promise.resolve();

  /** Keeps a date's state, dropping the dates older than the two last days. */
  function writeState(date: string, day: DayState): void {
    const yesterday = Date.parse(`${previousDay(today())}T00:00:00Z`);
    const state = Object.fromEntries(
      Object.entries(readState(db)).filter(
        ([known]) => Date.parse(`${known}T00:00:00Z`) >= yesterday,
      ),
    );
    state[date] = day;
    db.settings.put(GREETINGS_STATE_KEY, JSON.stringify(state));
  }

  /**
   * Asks the model for the batch of the date, has a second call review it, and records the
   * reviewed batch when it all holds. Never throws: every failure is logged with a fixed motif,
   * and the service goes on.
   */
  async function generate(
    date: string,
    fingerprint: string,
    previous: DayState,
    own: AbortController,
  ): Promise<void> {
    const timeout = new AbortController();
    // The generation has a deadline of its own: a generation that took its time does not eat the
    // review's, which gets one just as long when its call begins.
    const timer = timers.setTimeout(() => {
      timeout.abort();
    }, GREETING_TIMEOUT_MS);
    // The step that failed, for the log: the attempt holds two calls and a save, and the log says
    // which one.
    let step: 'generation' | 'review' | 'save' = 'generation';
    let reviewTimeout: AbortController | undefined;
    let reviewTimer: unknown;
    try {
      // The attempt is consumed before the call: a crash or a shutdown mid-way leaves it counted.
      writeState(date, { attempts: previous.attempts + 1, memory: previous.memory });
      // The card as the chat reads it, the oldest fact first under `f1`.
      const card: CardFact[] = [...db.memory.list()].reverse().map((fact, index) => ({
        ref: `f${String(index + 1)}`,
        origin: fact.origin,
        text: fact.text,
      }));
      const prompt = greetingPrompt(date, card);
      const signal = AbortSignal.any([timeout.signal, own.signal]);
      // Short phrases, and their review below: no reasoning needed (#523).
      const raw = await llm.complete({
        instructions: GREETING_INSTRUCTIONS,
        prompt,
        signal,
        extraBody: NO_THINKING,
      });
      // The generation answered: its deadline no longer counts, and must not mislabel a later
      // failure of the review or of the save.
      timers.clearTimeout(timer);
      const parsed = greetingBatchSchema.safeParse(parseAnswer(raw));
      if (!parsed.success) {
        log.warn({ reason: 'invalid_output' satisfies GreetingFailure }, 'greetings not prepared');
        return;
      }
      // The review sees the JSON of the phrases alone, never the card: it cannot pull a fact out
      // of it, and its answer is held to the same shape as the generation's. The phrases reach it
      // in the order of the moments, whatever order the generation used: a batch the review puts
      // back in order is not lost to a shuffle.
      const ordered = inPeriodOrder(parsed.data.greetings);
      reviewTimeout = new AbortController();
      reviewTimer = timers.setTimeout(() => {
        reviewTimeout?.abort();
      }, GREETING_REVIEW_TIMEOUT_MS);
      step = 'review';
      const reviewed = await llm.complete({
        instructions: GREETING_REVIEW_INSTRUCTIONS,
        prompt: JSON.stringify({ greetings: ordered }),
        signal: AbortSignal.any([reviewTimeout.signal, own.signal]),
        extraBody: NO_THINKING,
      });
      // The review answered: its deadline no longer counts either.
      timers.clearTimeout(reviewTimer);
      const checked = greetingBatchSchema.safeParse(parseAnswer(reviewed));
      if (!checked.success || !keptThePeriods(ordered, checked.data.greetings)) {
        log.warn({ reason: 'invalid_review' satisfies GreetingFailure }, 'greetings not prepared');
        return;
      }
      // The card may have lost a fact, or changed, while the model was answering: a batch built
      // on the card of before is never recorded.
      if (memoryFingerprint(db) !== fingerprint) {
        log.warn({ reason: 'card_changed' satisfies GreetingFailure }, 'greetings not prepared');
        return;
      }
      step = 'save';
      db.transaction(() => {
        db.greetings.saveBatch(date, checked.data.greetings);
        writeState(date, { attempts: previous.attempts + 1, memory: fingerprint });
      });
      log.info({}, 'greetings prepared');
    } catch (error) {
      // Only the deadline of the step in flight can mean a timeout: a deadline whose call has
      // answered was cleared, and says nothing of a later failure.
      const timedOut =
        step === 'generation'
          ? timeout.signal.aborted
          : step === 'review'
            ? (reviewTimeout?.signal.aborted ?? false)
            : false;
      const reason: GreetingFailure = timedOut
        ? 'timeout'
        : own.signal.aborted
          ? 'aborted'
          : error instanceof LlmError
            ? 'model'
            : 'internal';
      // Which step failed, and nothing more: never a content.
      log.warn({ reason, step }, 'greetings generation failed');
    } finally {
      timers.clearTimeout(timer);
      if (reviewTimer !== undefined) timers.clearTimeout(reviewTimer);
      // Freed inside the attempt itself: the next call may generate at once.
      running = false;
      inFlight = undefined;
    }
  }

  return {
    forDate(date) {
      const greetings = db.greetings.listForDate(date);
      const fingerprint = memoryFingerprint(db);
      const state = readState(db)[date];
      const attempts = state?.attempts ?? 0;
      // A batch without any state can only be one written beside the service: it counts as
      // unchanged. Otherwise the date is due when it has no batch, or when the card changed
      // since the batch was prepared — always within the attempts of the date.
      const due =
        attempts < MAX_GREETING_ATTEMPTS_PER_DATE &&
        (greetings.length === 0 || (state !== undefined && state.memory !== fingerprint));
      if (due && !running && !closed) {
        running = true;
        inFlight = new AbortController();
        // Every failure is logged inside: the promise never rejects.
        settling = generate(date, fingerprint, state ?? { attempts: 0, memory: '' }, inFlight);
      }
      return { greetings };
    },
    today,
    close() {
      closed = true;
      inFlight?.abort();
      return settling;
    },
  };
}
