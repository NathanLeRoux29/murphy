import { z } from 'zod';
import type { ToolContext, ToolDefinition, ToolResult } from '../src/tools/registry.js';

/**
 * A tool that writes, for the tests and the end-to-end server only: never registered in
 * production (`createProductionTools`), and never bundled, for it lives out of `src`. It covers
 * the whole cycle of an action: proposed, edited, confirmed or cancelled, failed then retried.
 */
export const TEST_WRITE_TOOL_NAME = 'test_note';

/** A title holding this word makes the default run break down, as an unreachable service would. */
export const TEST_OUTAGE_WORD = 'panne';

const parameters = z.object({
  title: z.string().trim().min(1).max(100).describe('The title of the note.'),
  body: z.string().trim().min(1).max(2000).describe('The text of the note.'),
});

export type TestNote = z.output<typeof parameters>;

/** Carries a confirmed note out: by default, done unless its title holds `TEST_OUTAGE_WORD`. */
type RunNote = (note: TestNote, context: ToolContext) => Promise<ToolResult>;

function defaultRun(note: TestNote): Promise<ToolResult> {
  if (note.title.toLowerCase().includes(TEST_OUTAGE_WORD)) {
    return Promise.resolve({ ok: false, error: 'Notebook unavailable.', outage: true });
  }
  return Promise.resolve({ ok: true, value: { label: `Note « ${note.title} » enregistrée` } });
}

export function createTestWriteTool({ run = defaultRun }: { run?: RunNote } = {}): ToolDefinition {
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
