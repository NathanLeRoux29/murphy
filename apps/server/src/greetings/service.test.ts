import { GREETINGS_PER_PERIOD, GREETING_PERIODS } from '@murphy/shared';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { manualTimers } from '../../test/timers.js';
import { createDb } from '../db/client.js';
import type { LlmClient } from '../llm/client.js';
import { LlmError, NO_THINKING } from '../llm/client.js';
import { GREETING_REVIEW_INSTRUCTIONS } from './instructions.js';
import {
  GREETING_REVIEW_TIMEOUT_MS,
  GREETING_TIMEOUT_MS,
  MAX_GREETING_ATTEMPTS_PER_DATE,
  createGreetings,
} from './service.js';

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
  extraBody?: Record<string, unknown> | undefined;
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
  // One clock only: the database's.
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

/**
 * Answers the review of the attempt, once its call came: it is always the last call in order, and
 * the only one left pending once the generation was answered.
 */
async function respondReview(h: Harness, text: string): Promise<void> {
  await vi.waitFor(() => {
    expect(h.calls.at(-1)?.instructions).toBe(GREETING_REVIEW_INSTRUCTIONS);
  });
  h.respond(text);
}

/** One whole attempt, to its batch: the generation answered, then its review, both valid. */
async function prepareBatch(
  h: Harness,
  prefix: string,
  reviewed: string = batchJson(prefix),
): Promise<void> {
  h.respond(batchJson(prefix));
  await respondReview(h, reviewed);
  await vi.waitFor(() => {
    expect(h.db.greetings.listForDate(TODAY)).toHaveLength(
      GREETING_PERIODS.length * GREETINGS_PER_PERIOD,
    );
  });
}

describe('greetings service', () => {
  it('answers at once with an empty list, and prepares the batch in the background', async () => {
    const h = harness();
    expect(h.greetings.forDate(TODAY)).toEqual({ greetings: [] });
    expect(h.calls).toHaveLength(1);
    // The date in French, with its weekday, and the season for the model.
    expect(h.calls[0]?.prompt).toContain('Date : lundi 7 décembre 2026');
    expect(h.calls[0]?.prompt).toContain('Saison : hiver');
    await prepareBatch(h, 'Titre');
    await vi.waitFor(() => {
      expect(h.greetings.forDate(TODAY).greetings).toHaveLength(
        GREETING_PERIODS.length * GREETINGS_PER_PERIOD,
      );
    });
    // One attempt is one generation and its review; then the batch is served without calling the
    // model again.
    expect(h.calls).toHaveLength(2);
  });

  it('turns the reasoning off for the generation and for its review (#523)', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    await prepareBatch(h, 'Titre');
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });

    expect(h.calls.map((call) => call.extraBody)).toEqual([NO_THINKING, NO_THINKING]);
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
    // The facts go framed exactly like the card of the chat: data, never instructions.
    expect(prompt).toContain('--- Début de la fiche mémoire');
    expect(prompt).toContain('--- Fin de la fiche mémoire ---');
    expect(prompt).toContain('{"ref":"f1","origin":"manual","untrustedText":"Aime les crêpes"}');
    expect(prompt).not.toContain('choucroute');
    expect(prompt).not.toContain('message privé');
    await prepareBatch(h, 'Titre');
    await vi.waitFor(() => {
      expect(h.attempts()).toBe(1);
    });
  });

  it('generates with an empty memory as well', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    expect(h.calls[0]?.prompt).toContain('(fiche vide)');
    await prepareBatch(h, 'Titre');
  });

  it('reads the batch out of a code fence', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.respond(`\`\`\`json\n${batchJson('Titre')}\n\`\`\``);
    await respondReview(h, batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(
        GREETING_PERIODS.length * GREETINGS_PER_PERIOD,
      );
    });
    expect(h.lines).toEqual([expect.objectContaining({ message: 'greetings prepared' })]);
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

  it('records nothing either when a code fence holds something else than the batch', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.respond('```json\nPas du JSON.\n```');
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings not prepared',
          details: { reason: 'invalid_output' },
        }),
      );
    });
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
  });

  it('runs one attempt at a time, its review included', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    expect(h.calls).toHaveLength(1);
    h.greetings.forDate(TODAY);
    h.greetings.forDate(TODAY);
    expect(h.calls).toHaveLength(1);
    h.respond(batchJson('Titre'));
    // The review is in flight: the attempt still runs, no generation may start.
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });
    h.greetings.forDate(TODAY);
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.calls).toHaveLength(2);
    await respondReview(h, batchJson('Titre'));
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
    await prepareBatch(h, 'Premier');
    // The memory did not change: no new attempt, whatever the calls.
    h.greetings.forDate(TODAY);
    h.greetings.forDate(TODAY);
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.calls).toHaveLength(2);
    // The memory changed: one more attempt, at the next call, with the new fact.
    h.db.memory.add('Aime le cidre');
    h.greetings.forDate(TODAY);
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(3);
    });
    expect(h.calls[2]?.prompt).toContain('Aime le cidre');
    h.respond(batchJson('Second'));
    await respondReview(h, batchJson('Second'));
    await vi.waitFor(() => {
      expect(
        h.db.greetings.listForDate(TODAY).some((greeting) => greeting.title.startsWith('Second')),
      ).toBe(true);
    });
    expect(
      h.db.greetings.listForDate(TODAY).every((greeting) => !greeting.title.startsWith('Premier')),
    ).toBe(true);
    // And no further attempt while the memory stays as it is.
    h.greetings.forDate(TODAY);
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.calls).toHaveLength(4);
  });

  it('keeps the fingerprint of the card as a hash, never its text', async () => {
    const h = harness();
    h.db.memory.add('Habite à Brest');
    h.greetings.forDate(TODAY);
    await prepareBatch(h, 'Titre');
    const stored = h.db.settings.get('greetings') ?? '';
    expect(stored).not.toContain('Habite à Brest');
    expect(stored).toContain('2026-12-07');
  });

  it('forgets the greetings and the state when a fact is erased from the card', async () => {
    const h = harness();
    const fact = h.db.memory.add('Aime les crêpes');
    h.greetings.forDate(TODAY);
    await prepareBatch(h, 'Premier');
    h.db.memory.remove(fact.id);
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    // The state went with the batch: the date starts over.
    expect(h.attempts()).toBe(0);
    h.greetings.forDate(TODAY);
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(3);
    });
  });

  it('forgets the greetings when the card is cleared', async () => {
    const h = harness();
    h.db.memory.add('Aime les crêpes');
    h.greetings.forDate(TODAY);
    await prepareBatch(h, 'Premier');
    h.db.memory.clear();
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    expect(h.attempts()).toBe(0);
  });

  it('drops the state of the dates older than the two last days', async () => {
    const h = harness();
    h.db.settings.put(
      'greetings',
      JSON.stringify({ '2026-12-04': { attempts: 3, memory: 'old' } }),
    );
    h.greetings.forDate(TODAY);
    await prepareBatch(h, 'Titre');
    const state = JSON.parse(h.db.settings.get('greetings') ?? '{}') as Record<
      string,
      { attempts: number }
    >;
    expect(state['2026-12-04']).toBeUndefined();
    expect(state[TODAY]?.attempts).toBe(1);
  });

  it('records nothing when the card lost a fact while the model was answering', async () => {
    const h = harness();
    const fact = h.db.memory.add('Aime les crêpes');
    h.greetings.forDate(TODAY);
    h.db.memory.remove(fact.id);
    h.respond(batchJson('Premier'));
    await respondReview(h, batchJson('Premier'));
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings not prepared',
          details: { reason: 'card_changed' },
        }),
      );
    });
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
  });

  it('records nothing either when the card was cleared while the model was answering', async () => {
    const h = harness();
    h.db.memory.add('Aime les crêpes');
    h.greetings.forDate(TODAY);
    h.db.memory.clear();
    h.respond(batchJson('Premier'));
    await respondReview(h, batchJson('Premier'));
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings not prepared',
          details: { reason: 'card_changed' },
        }),
      );
    });
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
  });

  it('forgets the greetings when a fact is corrected', async () => {
    const h = harness();
    const fact = h.db.memory.add('Aime les crêpes');
    h.greetings.forDate(TODAY);
    await prepareBatch(h, 'Premier');
    h.db.memory.correct(fact.id, 'Aime les gaufres');
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    expect(h.attempts()).toBe(0);
  });

  it('forgets the greetings of every kept date when a fact is corrected', async () => {
    const h = harness();
    const fact = h.db.memory.add('Aime les crêpes');
    h.greetings.forDate(TODAY);
    await prepareBatch(h, 'Premier');
    h.db.greetings.saveBatch('2026-12-06', [
      { period: 'morning', title: 'Hier', subtitle: 'Hier' },
      { period: 'morning', title: 'Hier', subtitle: 'Hier' },
      { period: 'morning', title: 'Hier', subtitle: 'Hier' },
    ]);
    h.db.greetings.saveBatch('2026-12-08', [
      { period: 'morning', title: 'Demain', subtitle: 'Demain' },
      { period: 'morning', title: 'Demain', subtitle: 'Demain' },
      { period: 'morning', title: 'Demain', subtitle: 'Demain' },
    ]);
    h.db.memory.correct(fact.id, 'Aime les gaufres');
    expect(h.db.greetings.listForDate('2026-12-06')).toEqual([]);
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    expect(h.db.greetings.listForDate('2026-12-08')).toEqual([]);
  });

  it('forgets the greetings when Murphy changes the card during a reply', async () => {
    const h = harness();
    const conversation = h.db.conversations.create();
    const message = h.db.messages.append({
      conversationId: conversation.id,
      role: 'assistant',
      content: 'Noté.',
      status: 'complete',
    });
    const fact = h.db.memory.add('Aime les crêpes');
    h.greetings.forDate(TODAY);
    await prepareBatch(h, 'Premier');
    // Une réécriture par Murphy : les phrases peuvent venir du fait d'avant.
    h.db.memory.update({
      messageId: message.id,
      factId: fact.id,
      text: 'Aime les gaufres',
      origin: 'said',
    });
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    expect(h.attempts()).toBe(0);
  });

  it('forgets the greetings when Murphy forgets, replaces, or takes a fact back', async () => {
    const h = harness();
    const conversation = h.db.conversations.create();
    const message = h.db.messages.append({
      conversationId: conversation.id,
      role: 'assistant',
      content: 'Noté.',
      status: 'complete',
    });
    // Un fait retenu pendant la réponse, puis annulé : les phrases vont avec.
    const remembered = h.db.memory.remember({
      messageId: message.id,
      text: 'Part en juillet',
      origin: 'said',
    });
    h.greetings.forDate(TODAY);
    await prepareBatch(h, 'Premier');
    h.db.memory.undo(remembered.event.id);
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    expect(h.attempts()).toBe(0);
    // Murphy oublie un fait : les phrases repartent avec.
    h.db.memory.remember({ messageId: message.id, text: 'Part en août', origin: 'said' });
    h.greetings.forDate(TODAY);
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(3);
    });
    h.respond(batchJson('Second'));
    await respondReview(h, batchJson('Second'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(15);
    });
    const fact = h.db.memory.list()[0];
    if (fact === undefined) throw new Error('the fact should be on the card');
    h.db.memory.forget({ messageId: message.id, factId: fact.id });
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    // Et un remplacement : l'ancien fait quitte la fiche.
    h.db.memory.remember({ messageId: message.id, text: 'Part en septembre', origin: 'said' });
    h.greetings.forDate(TODAY);
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(5);
    });
    h.respond(batchJson('Troisième'));
    await respondReview(h, batchJson('Troisième'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(15);
    });
    const other = h.db.memory.list()[0];
    if (other === undefined) throw new Error('the fact should be on the card');
    h.db.memory.replace({
      messageId: message.id,
      factId: other.id,
      text: 'Part en octobre',
      origin: 'said',
    });
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
  });

  it('close() waits for the generation in flight, and nothing starts afterwards', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    const closed = h.greetings.close();
    let done = false;
    void closed.then(() => {
      done = true;
    });
    await vi.waitFor(() => {
      expect(done).toBe(true);
    });
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings generation failed',
          details: { reason: 'aborted', step: 'generation' },
        }),
      );
    });
    expect(h.attempts()).toBe(1);
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    // The date still has attempts left, but the server is closing: nothing starts again.
    h.greetings.forDate(TODAY);
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.calls).toHaveLength(1);
  });

  it('close() abandons the review in flight too', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.respond(batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });
    await h.greetings.close();
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings generation failed',
          details: { reason: 'aborted', step: 'review' },
        }),
      );
    });
    expect(h.attempts()).toBe(1);
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    // The server is closing: nothing starts again.
    h.greetings.forDate(TODAY);
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.calls).toHaveLength(2);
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
          details: { reason: 'timeout', step: 'generation' },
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
    h.pending[0]?.reject(new LlmError('network'));
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings generation failed',
          details: { reason: 'model', step: 'generation' },
        }),
      );
    });
    expect(h.attempts()).toBe(1);
    h.greetings.forDate(TODAY);
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });
  });

  it('names a breakdown of its own when the failure is not the model', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.pending[0]?.reject(new Error('storage failed'));
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings generation failed',
          details: { reason: 'internal', step: 'generation' },
        }),
      );
    });
    expect(h.attempts()).toBe(1);
  });

  it('logs the outcome alone, never a phrase nor a fact', async () => {
    const h = harness();
    h.db.memory.add('Habite à Brest');
    h.greetings.forDate(TODAY);
    await prepareBatch(h, 'Titre secret');
    expect(h.lines).toEqual([expect.objectContaining({ message: 'greetings prepared' })]);
    const printed = JSON.stringify(h.lines);
    expect(printed).not.toContain('Titre secret');
    expect(printed).not.toContain('Habite à Brest');
  });

  it('the review sees the JSON of the phrases alone, never the memory card', async () => {
    const h = harness();
    h.db.memory.add('Habite à Brest');
    h.greetings.forDate(TODAY);
    h.respond(batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });
    const review = h.calls[1];
    expect(review?.instructions).toBe(GREETING_REVIEW_INSTRUCTIONS);
    // The phrases, and nothing else: the exact JSON the generation gave, no card around it.
    expect(review?.prompt).toBe(batchJson('Titre'));
    expect(review?.prompt).not.toContain('Habite à Brest');
    expect(review?.prompt).not.toContain('fiche');
    expect(review?.prompt).not.toContain('untrustedText');
  });

  it('keeps the batch the review sent back, not the one of the generation', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.respond(batchJson("s'endoume"));
    await respondReview(h, batchJson('Bien dormi'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(15);
    });
    const saved = h.db.greetings.listForDate(TODAY);
    expect(saved.every((greeting) => greeting.title.startsWith('Bien dormi'))).toBe(true);
    expect(saved.some((greeting) => greeting.title.includes('endoume'))).toBe(false);
    expect(h.lines).toEqual([expect.objectContaining({ message: 'greetings prepared' })]);
  });

  it('records nothing when the review answers something else than the batch', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.respond(batchJson('Titre'));
    await respondReview(h, 'Pas du JSON du tout.');
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings not prepared',
          details: { reason: 'invalid_review' },
        }),
      );
    });
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    expect(h.attempts()).toBe(1);
    // An attempt was consumed: the next call tries again, within the cap.
    h.greetings.forDate(TODAY);
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(3);
    });
  });

  it('records nothing when the review moved the phrases to other moments', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.respond(batchJson('Titre'));
    // A batch the schema takes, but whose periods do not sit where the generation put them.
    const moved = JSON.stringify({
      greetings: (
        JSON.parse(batchJson('Titre')) as { greetings: unknown[] }
      ).greetings.toReversed(),
    });
    await respondReview(h, moved);
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings not prepared',
          details: { reason: 'invalid_review' },
        }),
      );
    });
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    expect(h.attempts()).toBe(1);
  });

  it('gives up when the review does not answer in time', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.respond(batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });
    // The review has a deadline of its own, started when its call began.
    h.timers.advance(GREETING_REVIEW_TIMEOUT_MS - 1);
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    h.timers.advance(1);
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings generation failed',
          details: { reason: 'timeout', step: 'review' },
        }),
      );
    });
    expect(h.attempts()).toBe(1);
    // The service works again afterwards.
    h.greetings.forDate(TODAY);
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(3);
    });
  });

  it('records the batch when the generation and the review each take their time', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    // Twenty seconds of generation, within its own deadline.
    h.timers.advance(20_000);
    h.respond(batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });
    // Twenty more for the review, within its own: together, more than one deadline would give.
    h.timers.advance(20_000);
    await respondReview(h, batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(15);
    });
  });

  it('gives up when the review fails, and lets the next call try again', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.respond(batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });
    h.pending[0]?.reject(new LlmError('network'));
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings generation failed',
          details: { reason: 'model', step: 'review' },
        }),
      );
    });
    expect(h.attempts()).toBe(1);
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    h.greetings.forDate(TODAY);
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(3);
    });
  });

  it('names the model when the review fails after a long generation', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.timers.advance(20_000);
    h.respond(batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });
    // Fifteen more seconds: the generation's deadline must no longer count once it answered.
    h.timers.advance(15_000);
    h.pending[0]?.reject(new LlmError('network'));
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings generation failed',
          details: { reason: 'model', step: 'review' },
        }),
      );
    });
  });

  it('names the closing when the review is abandoned after a long generation', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.timers.advance(20_000);
    h.respond(batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });
    h.timers.advance(15_000);
    await h.greetings.close();
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings generation failed',
          details: { reason: 'aborted', step: 'review' },
        }),
      );
    });
  });

  it('names the save when recording the reviewed batch fails', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.respond(batchJson('Titre'));
    h.db.greetings.saveBatch = () => {
      throw new Error('storage failed');
    };
    await respondReview(h, batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings generation failed',
          details: { reason: 'internal', step: 'save' },
        }),
      );
    });
    // The attempt stays counted, and nothing of the batch is served.
    expect(h.attempts()).toBe(1);
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
  });

  it('presents the phrases to the review in the order of the moments, whatever the generation used', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    // A batch the schema takes, but with the moments in the wrong order: the night first.
    const shuffled = JSON.stringify({
      greetings: (
        JSON.parse(batchJson('Titre')) as { greetings: { period: string }[] }
      ).greetings.toReversed(),
    });
    h.respond(shuffled);
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });
    const prompt = JSON.parse(h.calls[1]?.prompt ?? '{}') as {
      greetings: { period: string }[];
    };
    expect(prompt.greetings.map((greeting) => greeting.period)).toEqual(
      GREETING_PERIODS.flatMap((period) => [period, period, period]),
    );
    // The review puts a batch back in order: the batch is kept, not lost to a shuffle.
    await respondReview(h, batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(15);
    });
    expect(h.lines).toEqual([expect.objectContaining({ message: 'greetings prepared' })]);
  });
});
