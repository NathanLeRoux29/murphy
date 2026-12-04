import { z } from 'zod';
import type { ToolContext, ToolDefinition, ToolResult } from '../src/tools/registry.js';

/**
 * A tool that writes, for the tests and the end-to-end server only: never registered in
 * production (`createProductionTools`), and never bundled, for it lives out of `src`. It covers
 * the whole cycle of an action: proposed, edited, confirmed or cancelled, failed then retried.
 */
export const TEST_WRITE_TOOL_NAME = 'test_note';

/**
 * A title holding this word makes the default run break down once per action, as a service out
 * for a moment would: the first confirmation fails, the next one succeeds.
 */
export const TEST_OUTAGE_WORD = 'panne';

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

/**
 * Writes the note in `notebook` under the action's key, as the write contract asks: never twice
 * for one action. Breaks down, writing nothing, on the first attempt of a note whose title
 * holds `TEST_OUTAGE_WORD`.
 */
export function noteWriter(notebook: TestNotebook): RunNote {
  return (note, { actionId }) => {
    if (
      actionId === undefined ||
      (note.title.toLowerCase().includes(TEST_OUTAGE_WORD) && notebook.breaksDown(actionId))
    ) {
      return Promise.resolve({ ok: false, error: 'Notebook unavailable.', outage: true });
    }
    return Promise.resolve(notebook.write(actionId, note));
  };
}

export function createTestWriteTool({
  run = noteWriter(new TestNotebook()),
}: { run?: RunNote } = {}): ToolDefinition {
  const definition: ToolDefinition<typeof parameters> = {
    name: TEST_WRITE_TOOL_NAME,
    description: 'Test only: write a note in the notebook, once the owner confirmed it.',
    parameters,
    kind: 'write',
    labels: [],
    proposal: (args) => {
      const { title, body } = args as TestNote;
      return { title: `Note : ${title}`, detail: body };
    },
    execute: (args, context) => run(args, context),
  };
  return definition;
}
