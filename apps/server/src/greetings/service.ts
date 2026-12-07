import { greetingBatchSchema, type GreetingsResponse } from '@murphy/shared';
import type { Db } from '../db/client.js';
import type { LlmClient } from '../llm/client.js';
import type { Timers } from '../timers.js';
import { formatFrenchDate, previousDay, seasonOf, utcDate } from './dates.js';
import { GREETING_INSTRUCTIONS } from './instructions.js';

/** How many times the model may be asked for one date, whatever the outcome: then nothing until the next day. */
export const MAX_GREETING_ATTEMPTS_PER_DATE = 3;

/** How long one generation may take before it is abandoned. */
export const GREETING_TIMEOUT_MS = 30_000;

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
   */
  forDate(date: string): GreetingsResponse;
  /** The server's today, `AAAA-MM-JJ`, as the route checks the date asked against it. */
  today(): string;
  /** Aborts the generation in flight, on shutdown. */
  close(): void;
}

/** The generation state of one date, as the settings keep it. */
interface DayState {
  /** How many times the model was asked for this date, whatever the outcome. */
  attempts: number;
  /** What the memory card looked like when the batch was prepared. */
  memory: string;
}

/** The states of the recent dates, as the single `greetings` setting holds them. */
type GreetingState = Partial<Record<string, DayState>>;

const SETTINGS_KEY = 'greetings';

/** The state as stored, read defensively: a value of another version reads as no state. */
function readState(store: Db): GreetingState {
  const raw = store.settings.get(SETTINGS_KEY);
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

/** What the generation may build on: the facts of the card, and nothing of the conversations. */
function memoryFingerprint(store: Db): string {
  return store.memory
    .list()
    .map((fact) => `${fact.id}:${fact.origin}:${fact.text}`)
    .join('\n');
}

/** The prompt of one generation: the day, the season and the facts, in French. */
export function greetingPrompt(date: string, facts: readonly string[]): string {
  return [
    `Date : ${formatFrenchDate(date)}`,
    `Saison : ${seasonOf(date)}`,
    'Faits sur le propriétaire :',
    ...(facts.length === 0 ? ["(aucun fait pour l'instant)"] : facts.map((fact) => `- ${fact}`)),
  ].join('\n');
}

/** Why a generation stopped, for the log: never a content, only a fixed motif. */
type GreetingFailure = 'timeout' | 'aborted' | 'model' | 'invalid_output';

export function createGreetings(deps: {
  db: Db;
  llm: LlmClient;
  timers: Timers;
  log: GreetingLog;
  now?: () => number;
  /** The timeout of one generation; `GREETING_TIMEOUT_MS` by default. */
  timeoutMs?: number;
}): Greetings {
  const { db, llm, timers, log } = deps;
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? GREETING_TIMEOUT_MS;
  let running = false;
  let inFlight: AbortController | undefined;

  const today = () => utcDate(now());

  /** Keeps a date's state, dropping the dates older than the two last days. */
  function writeState(date: string, day: DayState): void {
    const yesterday = Date.parse(`${previousDay(today())}T00:00:00Z`);
    const state = Object.fromEntries(
      Object.entries(readState(db)).filter(
        ([known]) => Date.parse(`${known}T00:00:00Z`) >= yesterday,
      ),
    );
    state[date] = day;
    db.settings.put(SETTINGS_KEY, JSON.stringify(state));
  }

  /**
   * Asks the model for the batch of the date, records it when the answer is valid, and says so.
   * Never throws: every failure is logged with a fixed motif, and the service goes on.
   */
  async function generate(
    date: string,
    fingerprint: string,
    previous: DayState,
    own: AbortController,
  ): Promise<void> {
    const timeout = new AbortController();
    const timer = timers.setTimeout(() => {
      timeout.abort();
    }, timeoutMs);
    try {
      // The attempt is consumed before the call: a crash or a shutdown mid-way leaves it counted.
      writeState(date, { attempts: previous.attempts + 1, memory: previous.memory });
      const prompt = greetingPrompt(
        date,
        db.memory.list().map((fact) => fact.text),
      );
      const signal = AbortSignal.any([timeout.signal, own.signal]);
      const raw = await llm.complete({ instructions: GREETING_INSTRUCTIONS, prompt, signal });
      const parsed = greetingBatchSchema.safeParse(parseJson(raw));
      if (!parsed.success) {
        log.warn({ reason: 'invalid_output' satisfies GreetingFailure }, 'greetings not prepared');
        return;
      }
      db.transaction(() => {
        db.greetings.saveBatch(date, parsed.data.greetings);
        writeState(date, { attempts: previous.attempts + 1, memory: fingerprint });
      });
      log.info({}, 'greetings prepared');
    } catch {
      const reason: GreetingFailure = timeout.signal.aborted
        ? 'timeout'
        : own.signal.aborted
          ? 'aborted'
          : 'model';
      log.warn({ reason }, 'greetings generation failed');
    } finally {
      timers.clearTimeout(timer);
      // Freed inside the generation itself: the next call may generate at once.
      running = false;
      inFlight = undefined;
    }
  }

  return {
    forDate(date) {
      const greetings = db.greetings.listForDate(date);
      const fingerprint = memoryFingerprint(db);
      const day = readState(db)[date] ?? { attempts: 0, memory: '' };
      const due =
        (greetings.length === 0 || day.memory !== fingerprint) &&
        day.attempts < MAX_GREETING_ATTEMPTS_PER_DATE;
      if (due && !running) {
        running = true;
        inFlight = new AbortController();
        // Every failure is logged inside; this one only keeps the service usable.
        void generate(date, fingerprint, day, inFlight).catch(() => {
          running = false;
          inFlight = undefined;
        });
      }
      return { greetings };
    },
    today,
    close() {
      inFlight?.abort();
    },
  };
}

/** The model's answer as JSON, or `undefined`: a syntax error is one invalid output more. */
function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
