import { GREETINGS_PER_PERIOD, GREETING_PERIODS } from '@murphy/shared';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { manualTimers } from '../../test/timers.js';
import { createDb } from '../db/client.js';
import type { LlmClient } from '../llm/client.js';
import { LlmError } from '../llm/client.js';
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
    // The facts go framed exactly like the card of the chat: data, never instructions.
    expect(prompt).toContain('--- Début de la fiche mémoire');
    expect(prompt).toContain('--- Fin de la fiche mémoire ---');
    expect(prompt).toContain('{"ref":"f1","origin":"manual","untrustedText":"Aime les crêpes"}');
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
    expect(h.calls[0]?.prompt).toContain('(fiche vide)');
    h.respond(batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(
        GREETING_PERIODS.length * GREETINGS_PER_PERIOD,
      );
    });
  });

  it('reads the batch out of a code fence', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.respond(`\`\`\`json\n${batchJson('Titre')}\n\`\`\``);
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

  it('keeps the fingerprint of the card as a hash, never its text', async () => {
    const h = harness();
    h.db.memory.add('Habite à Brest');
    h.greetings.forDate(TODAY);
    h.respond(batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(15);
    });
    const stored = h.db.settings.get('greetings') ?? '';
    expect(stored).not.toContain('Habite à Brest');
    expect(stored).toContain('2026-12-07');
  });

  it('forgets the greetings and the state when a fact is erased from the card', async () => {
    const h = harness();
    const fact = h.db.memory.add('Aime les crêpes');
    h.greetings.forDate(TODAY);
    h.respond(batchJson('Premier'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(15);
    });
    h.db.memory.remove(fact.id);
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    // The state went with the batch: the date starts over.
    expect(h.attempts()).toBe(0);
    h.greetings.forDate(TODAY);
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });
  });

  it('forgets the greetings when the card is cleared', async () => {
    const h = harness();
    h.db.memory.add('Aime les crêpes');
    h.greetings.forDate(TODAY);
    h.respond(batchJson('Premier'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(15);
    });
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
    h.respond(batchJson('Titre'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(15);
    });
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
    h.respond(batchJson('Premier'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(15);
    });
    h.db.memory.correct(fact.id, 'Aime les gaufres');
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    expect(h.attempts()).toBe(0);
  });

  it('forgets the greetings of every kept date when a fact is corrected', async () => {
    const h = harness();
    const fact = h.db.memory.add('Aime les crêpes');
    h.greetings.forDate(TODAY);
    h.respond(batchJson('Premier'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(15);
    });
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
    h.respond(batchJson('Premier'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(15);
    });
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
    h.respond(batchJson('Premier'));
    await vi.waitFor(() => {
      expect(h.db.greetings.listForDate(TODAY)).toHaveLength(15);
    });
    h.db.memory.undo(remembered.event.id);
    expect(h.db.greetings.listForDate(TODAY)).toEqual([]);
    expect(h.attempts()).toBe(0);
    // Murphy oublie un fait : les phrases repartent avec.
    h.db.memory.remember({ messageId: message.id, text: 'Part en août', origin: 'said' });
    h.greetings.forDate(TODAY);
    await vi.waitFor(() => {
      expect(h.calls).toHaveLength(2);
    });
    h.respond(batchJson('Second'));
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
      expect(h.calls).toHaveLength(3);
    });
    h.respond(batchJson('Troisième'));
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
          details: { reason: 'aborted' },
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
    h.pending[0]?.reject(new LlmError('network'));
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

  it('names a breakdown of its own when the failure is not the model', async () => {
    const h = harness();
    h.greetings.forDate(TODAY);
    h.pending[0]?.reject(new Error('storage failed'));
    await vi.waitFor(() => {
      expect(h.lines).toContainEqual(
        expect.objectContaining({
          message: 'greetings generation failed',
          details: { reason: 'internal' },
        }),
      );
    });
    expect(h.attempts()).toBe(1);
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
});
