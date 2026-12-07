import { GREETINGS_PER_PERIOD, GREETING_PERIODS } from '@murphy/shared';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { manualTimers } from '../../test/timers.js';
import { createDb } from '../db/client.js';
import type { LlmClient } from '../llm/client.js';
import { GREETING_TIMEOUT_MS, MAX_GREETING_ATTEMPTS_PER_DATE, createGreetings } from './service.js';

/** 2026-12-07T09:30:00.000Z, a Monday. */
const NOW = Date.UTC(2026, 11, 7, 9, 30);
const TODAY = '2026-12-07';
const MIGRATIONS = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** A valid batch as the model would answer it, one title per greeting. */
function batchJson(prefix: string): string {
  const greetings = GREETING_PERIODS.flatMap((period, periodIndex) =>
    Array.from({ length: GREETINGS_PER_PERIOD }, (_, index) => ({
      period,
      title: `${prefix} ${String(periodIndex)}.${String(index)}`,
      subtitle: `Sous-titre ${String(periodIndex)}.${String(index)}`,
    })),
  );
  return JSON.stringify({ greetings });
}

interface CompleteInput {
  instructions: string;
  prompt: string;
  signal: AbortSignal;
}

interface PendingCall extends CompleteInput {
  resolve(text: string): void;
  reject(error: unknown): void;
}

/** A model that answers nothing until the test does, and rejects once its signal aborts. */
function pendingLlm(): { llm: LlmClient; calls: CompleteInput[]; pending: PendingCall[] } {
  const calls: CompleteInput[] = [];
  const pending: PendingCall[] = [];
  const llm: LlmClient = {
    // eslint-disable-next-line @typescript-eslint/require-await, require-yield
    async *streamChat() {
      return;
    },
    complete(input) {
      calls.push(input);
      let resolve!: (text: string) => void;
      let reject!: (error: unknown) => void;
      const settled = new Promise<string>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      const onAbort = (): void => {
        reject(new Error('aborted'));
      };
      input.signal.addEventListener('abort', onAbort, { once: true });
      pending.push({
        ...input,
        resolve: (text) => {
          input.signal.removeEventListener('abort', onAbort);
          resolve(text);
        },
        reject,
      });
      // The test may leave a call pending: never an unhandled rejection.
      void settled.catch(() => undefined);
      return settled;
    },
  };
  return { llm, calls, pending };
}

/** A model that answers every call at once with the same text. */
function constantLlm(text: string): { llm: LlmClient; calls: CompleteInput[] } {
  const calls: CompleteInput[] = [];
  const llm: LlmClient = {
    // eslint-disable-next-line @typescript-eslint/require-await, require-yield
    async *streamChat() {
      return;
    },
    complete(input) {
      calls.push(input);
      return Promise.resolve(text);
    },
  };
  return { llm, calls };
}

interface LogLine {
  level: 'info' | 'warn';
  message: string;
  details: Record<string, unknown>;
}

function logCapture(): {
  log: { info(d: object, m: string): void; warn(d: object, m: string): void };
  lines: LogLine[];
} {
  const lines: LogLine[] = [];
  const record =
    (level: 'info' | 'warn') =>
    (details: object, message: string): void => {
      lines.push({ level, message, details: details as Record<string, unknown> });
    };
  return { log: { info: record('info'), warn: record('warn') }, lines };
}

interface Harness {
  db: ReturnType<typeof createDb>;
  greetings: ReturnType<typeof createGreetings>;
  llm: LlmClient;
  calls: CompleteInput[];
  pending: PendingCall[];
  lines: LogLine[];
  timers: ReturnType<typeof manualTimers>;
  respond(text: string): void;
  attempts(): number;
}

function harness(): Harness {
  const timers = manualTimers();
  const db = createDb(':memory:', {
    migrationsFolder: MIGRATIONS,
    now: () => NOW,
    newId: (() => {
      let index = 0;
      return () => `greeting-${String(++index).padStart(3, '0')}`;
    })(),
  });
  const { llm, calls, pending } = pendingLlm();
  const { log, lines } = logCapture();
  const greetings = createGreetings({ db, llm, timers, log });
  return {
    db,
    greetings,
    llm,
    calls,
    pending,
    lines,
    timers,
    respond: (text) => pending.shift()?.resolve(text),
    attempts: () => {
      const state = JSON.parse(db.settings.get('greetings') ?? '{}') as Record<
        string,
        { attempts: number }
      >;
      return state[TODAY]?.attempts ?? 0;
    },
  };
}

describe('greetings service', () => {
  it('answers at once with an empty list, and prepares the batch in the background', async () => {
    const h = harness();
    expect(h.greetings.forDate(TODAY)).toEqual({ greetings: [] });
    expect(h.calls).toHaveLength(1);
    // The date in French, with its weekday, and the season for the model.
    expect(h.calls[0]?.prompt).toContain('Date : lundi 7 décembre 2026');
    expect(h.calls[0]?.prompt).toContain('Saison : hiver');
    h.respond(batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.greetings.forDate(TODAY).greetings).toHaveLength(
        GREETING_PERIODS.length * GREETINGS_PER_PERIOD,
      );
    });
    // One generation, then the batch is served without calling the model again.
    expect(h.calls).toHaveLength(1);
  });

  it('sends the facts of the memory card alone, never a message of a conversation', async () => {
    const h = harness();
    const conversation = h.db.conversations.create();
    const SECRET =
      'Mon mot de passe est choucroute-42, ne le dis à personne, ceci est un message privé.';
    h.db.messages.append({
      conversationId: conversation.id,
      role: 'user',
      content: SECRET,
      status: 'complete',
    });
    h.db.memory.add('Aime les crêpes');
    h.greetings.forDate(TODAY);
    const prompt = h.calls[0]?.prompt ?? '';
    expect(prompt).toContain('Aime les crêpes');
    expect(prompt).not.toContain('choucroute');
    expect(prompt).not.toContain('message privé');
    h.respond(batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.attempts()).toBe(1);
    });
  });

  it('generates with an empty memory as well', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    expect(h.calls[0]?.prompt).toContain('aucun fait');
    h.respond(batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(
        GREETING_PERIODS.length * GREETINGS_PER_PERIOD,
      );
    });
  });

  it('records nothing when the model answers something else than the batch', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.respond('Pas du JSON du tout.');
    await vi.waitFor(() => {
      expect(h.attempts()).toBe(1);
    });
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    expect(h.lines).toContainEqual(
      expect.objectContaining({
        message: 'greetings not prepared',
        details: { reason: 'invalid_output' },
      }),
    );
    // An attempt was consumed: the next call tries again, within the cap.
    h.greetings.forDate(TODAY);
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });
  });

  it('runs one generation at a time', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    expect(h.calls).toHaveLength(1);
    h.greetings.forDate(TODAY);
    h.greetings.forDate(TODAY);
    expect(h.calls).toHaveLength(1);
    h.respond(batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(15);
    });
  });

  it('gives up after three attempts for a date, until the next day', async () => {
    const h = harness();
    for (let attempt = 1; attempt <= MAX_GREETING_ATTEMPTS_PER_DATE; attempt += 1) {
      h.greetings.forDate(TODAY);
      await vi.waitFor(() => {
        expect(h.calls).toHaveLength(attempt);
      });
      h.respond('Pas du JSON.');
      await vi.waitFor(() => {
        expect(h.attempts()).toBe(attempt);
      });
    }
    // The cap is reached: the memory changing changes nothing to it.
    h.db.memory.add('Aime le cidre');
    h.greetings.forDate(TODAY);
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.calls).toHaveLength(MAX_GREETING_ATTEMPTS_PER_DATE);
  });

  it('generates once more when the memory changed after the batch of the day', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.respond(batchJson('Premier'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(15);
    });
    // The memory did not change: no new generation, whatever the calls.
    h.greetings.forDate(TODAY);
    h.greetings.forDate(TODAY);
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.calls).toHaveLength(1);
    // The memory changed: one more generation, at the next call, with the new fact.
    h.db.memory.add('Aime le cidre');
    h.greetings.forDate(TODAY);
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });
    expect(h.calls[1]?.prompt).toContain('Aime le cidre');
    h.respond(batchJson('Second'));
    await vi.waitFor(() => {
      expect(
        h.db.greetings.listForDate(TODAY).some((greeting) => greeting.title.startsWith('Second')),
      ).toBe(true);
    });
    expect(
      h.db.greetings.listForDate(TODAY).every((greeting) => !greeting.title.startsWith('Premier')),
    ).toBe(true);
    // And no further generation while the memory stays as it is.
    h.greetings.forDate(TODAY);
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.calls).toHaveLength(2);
  });

  it('aborts the generation in flight when closed, the attempt consumed', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.greetings.close();
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({ message: 'greetings generation failed' }),
      );
    });
    expect(h.attempts()).toBe(1);
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
  });

  it('gives up when the model does not answer in time', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.timers.advance(GREETING_TIMEOUT_MS - 1);
    expect(h.calls).toHaveLength(1);
    h.timers.advance(1);
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings generation failed',
          details: { reason: 'timeout' },
        }),
      );
    });
    expect(h.attempts()).toBe(1);
    // The service works again afterwards.
    h.greetings.forDate(TODAY);
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });
  });

  it('gives up when the model is unreachable, and lets the next call try again', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.pending[0]?.reject(new Error('network down'));
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings generation failed',
          details: { reason: 'model' },
        }),
      );
    });
    expect(h.attempts()).toBe(1);
    h.greetings.forDate(TODAY);
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });
  });

  it('logs the outcome alone, never a phrase nor a fact', async () => {
    const h = harness();
    h.db.memory.add('Habite à Brest');
    h.greetings.forDate(TODAY);
    h.respond(batchJson('Titre secret'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(15);
    });
    expect(h.lines).toEqual([expect.objectContaining({ message: 'greetings prepared' })]);
    const printed = JSON.stringify(h.lines);
    expect(printed).not.toContain('Titre secret');
    expect(printed).not.toContain('Habite à Brest');
  });

  it('uses a constant llm output that is valid: records the batch', async () => {
    const { llm, calls } = constantLlm(batchJson('Titre'));
    const db = createDb(':memory:', { migrationsFolder: MIGRATIONS, now: () => NOW });
    const { log } = logCapture();
    const greetings = createGreetings({ db, llm, timers: manualTimers(), log });
    expect(greetings.forDate(TODAY)).toEqual({ greetings: [] });
    await vi.waitFor(() => {
      expect(db.greetings.listForDate(TODAY)).toHaveLength(
        GREETING_PERIODS.length * GREETINGS_PER_PERIOD,
      );
    });
    expect(calls).toHaveLength(1);
  });
});
