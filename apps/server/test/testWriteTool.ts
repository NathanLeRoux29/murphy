import { z } from 'zod';
import { ProposalGone, ProposalUnavailable } from '../src/tools/proposeAction.js';
import { systemTimers, type Timers } from '../src/timers.js';
import type { ToolContext, ToolDefinition, ToolResult } from '../src/tools/registry.js';

/**
 * A tool that writes, for the tests and the end-to-end server only: never registered in
 * production (`createProductionTools`), and never bundled, for it lives out of `src`. It covers
 * the whole cycle of an action: proposed, edited, confirmed or cancelled, failed then retried —
 * and what a proposal that reads a service and the reasons of a failure add to it.
 */
export const TEST_WRITE_TOOL_NAME = 'test_note';

/**
 * A title holding one of these words makes the default run fail once per action with the reason
 * it names, as a service out for a moment, an access withdrawn, or a change made elsewhere
 * would: the first confirmation fails, the next one succeeds. `TEST_GONE_WORD` alone fails every
 * time: what the action acted on is no longer there, whatever the attempt.
 */
export const TEST_OUTAGE_WORD = 'panne';
export const TEST_DISCONNECTED_WORD = 'deconnecte';
export const TEST_CHANGED_WORD = 'change';
export const TEST_GONE_WORD = 'disparu';

/**
 * A title holding this word makes the card refuse to be built, as a service that cannot be
 * reached would: nothing is proposed, and the model learns why (`forModel`); a modification
 * answers 503 `unavailable` (`forOwner`).
 */
export const TEST_UNAVAILABLE_WORD = 'indisponible';

/**
 * A title holding this word makes the card slow to build, as a service that answers late would:
 * the proposal is asynchronous, and takes `TEST_SLOW_PROPOSAL_MS` to come.
 */
export const TEST_SLOW_WORD = 'lente';
export const TEST_SLOW_PROPOSAL_MS = 150;

/**
 * A title holding `TEST_GONE_WORD` and built more than once — a review, after a first proposal
 * — says that what the action acted on is no longer there: the action stays `failed`, of the
 * reason `gone`. With `TEST_CHANGED_WORD` beside it, the review is permitted at all.
 */
const TEST_GONE_FOR_MODEL =
  'Not proposed: what the action acted on is no longer there. Tell the owner, and propose ' +
  'something else.';
const TEST_GONE_FOR_OWNER = "Ce que l'action visait n'est plus là.";

// For the model, fixed: nothing of the service's own words, nor of the arguments.
const TEST_UNAVAILABLE_FOR_MODEL =
  'Not proposed: the service that builds the card cannot be reached. Nothing was done. ' +
  'Tell the owner, and propose it again later.';
// For the owner, on a modification or a review: fixed too.
const TEST_UNAVAILABLE_FOR_OWNER = 'Le service est en panne. Réessaie dans un instant.';

const parameters = z.object({
  title: z.string().trim().min(1).max(100).describe('The title of the note.'),
  body: z.string().trim().min(1).max(2000).describe('The text of the note.'),
});

export type TestNote = z.output<typeof parameters>;

/** Carries a confirmed note out: by default, written in a notebook of its own (`noteWriter`). */
type RunNote = (note: TestNote, context: ToolContext) => Promise<ToolResult>;

/** The notes written, by idempotency key: what a retry looks for before writing again. */
export class TestNotebook {
  readonly #notes = new Map<string, TestNote>();
  readonly #brokenDown = new Set<string>();

  /** How many notes are written. */
  get size(): number {
    return this.#notes.size;
  }

  /** Whether the notebook breaks down for `key`: on its first attempt only. */
  breaksDown(key: string): boolean {
    if (this.#brokenDown.has(key)) return false;
    this.#brokenDown.add(key);
    return true;
  }

  /** Writes the note under `key`, unless an earlier attempt did: that one's result then. */
  write(key: string, note: TestNote): ToolResult {
    const written = this.#notes.get(key) ?? note;
    this.#notes.set(key, written);
    return { ok: true, value: { label: `Note « ${written.title} » enregistrée` } };
  }
}

/** Waits `ms`, by the timers of the context when it has some. */
function wait(ms: number, timers?: Timers): Promise<void> {
  return new Promise((resolve) => {
    (timers ?? systemTimers).setTimeout(resolve, ms);
  });
}

/**
 * Writes the note in `notebook` under the action's key, as the write contract asks: never twice
 * for one action. Fails, writing nothing, as the title of the note says it (`TEST_OUTAGE_WORD`
 * and the other words), and says why. `TEST_CHANGED_WORD` comes before `TEST_GONE_WORD`: a note
 * named by both fails of the reason `changed`, and its review says `gone`.
 */
export function noteWriter(notebook: TestNotebook): RunNote {
  return (note, { actionId }) => {
    if (actionId === undefined) {
      return Promise.resolve({ ok: false, error: 'Notebook unavailable.', outage: true });
    }
    const title = note.title.toLowerCase();
    if (title.includes(TEST_OUTAGE_WORD) && notebook.breaksDown(actionId)) {
      return Promise.resolve({
        ok: false,
        error: 'Notebook unavailable.',
        outage: true,
        failure: 'outage',
      });
    }
    if (title.includes(TEST_DISCONNECTED_WORD) && notebook.breaksDown(actionId)) {
      return Promise.resolve({
        ok: false,
        error: 'Notebook disconnected.',
        failure: 'disconnected',
      });
    }
    if (title.includes(TEST_CHANGED_WORD) && notebook.breaksDown(actionId)) {
      return Promise.resolve({
        ok: false,
        error: 'The note changed elsewhere.',
        failure: 'changed',
      });
    }
    if (title.includes(TEST_GONE_WORD)) {
      return Promise.resolve({ ok: false, error: 'The note is gone.', failure: 'gone' });
    }
    return Promise.resolve(notebook.write(actionId, note));
  };
}

export interface TestWriteToolOptions {
  /** How the note is carried out; the notebook of its own by default. */
  run?: RunNote;
  /** How the card is built, when the tests need one of their own. */
  build?: (note: TestNote, context: ToolContext) => Promise<void> | void;
}

/**
 * The test write tool. Its proposal may be refused (`TEST_UNAVAILABLE_WORD`) and is asynchronous
 * when the title says so (`TEST_SLOW_WORD`); it may be replaced by `build` for the tests that
 * need a card of their own.
 */
export function createTestWriteTool({ run, build }: TestWriteToolOptions = {}): ToolDefinition {
  const notebook = new TestNotebook();
  const builds = new Map<string, number>();
  const definition: ToolDefinition<typeof parameters> = {
    name: TEST_WRITE_TOOL_NAME,
    description: 'Test only: write a note in the notebook, once the owner confirmed it.',
    parameters,
    kind: 'write',
    labels: [],
    proposal: async (rawArgs, context) => {
      const note = rawArgs as TestNote;
      const title = note.title.toLowerCase();
      if (title.includes(TEST_UNAVAILABLE_WORD)) {
        throw new ProposalUnavailable(TEST_UNAVAILABLE_FOR_MODEL, TEST_UNAVAILABLE_FOR_OWNER);
      }
      const built = (builds.get(title) ?? 0) + 1;
      builds.set(title, built);
      if (title.includes(TEST_GONE_WORD) && built > 1) {
        throw new ProposalGone(TEST_GONE_FOR_MODEL, TEST_GONE_FOR_OWNER);
      }
      if (title.includes(TEST_SLOW_WORD)) {
        await wait(TEST_SLOW_PROPOSAL_MS, context.timers);
      }
      await build?.(note, context);
      return { title: `Note : ${note.title}`, detail: note.body };
    },
    execute: (args, context) => (run ?? noteWriter(notebook))(args, context),
  };
  return definition;
}
