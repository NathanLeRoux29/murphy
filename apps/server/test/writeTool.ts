import { z } from 'zod';
import type { ToolDefinition } from '../src/tools/registry.js';

export interface TestWriteTool {
  /** The `note` tool: a write tool, so it runs only once the owner approved its action. */
  definition: ToolDefinition;
  /** What it noted, in order: empty as long as it never ran. */
  notes: string[];
}

/**
 * A write tool for the tests only: Murphy has no real one yet (memory comes with plan C, the
 * calendar with plan F). Never registered in production (`createProductionTools`). Plain code,
 * without vitest, like the other fakes of this folder.
 */
export function testWriteTool(): TestWriteTool {
  const notes: string[] = [];
  const text = (args: unknown): string => (args as { text: string }).text;
  return {
    notes,
    definition: {
      name: 'note',
      description: 'Write a note for the owner.',
      parameters: z.object({ text: z.string().min(1).max(100) }),
      kind: 'write',
      label: (args) => `note « ${text(args)} »`,
      resultLabel: (args) => `a noté « ${text(args)} »`,
      proposal: (args) => ({ title: 'Noter', detail: `Noter « ${text(args)} »` }),
      execute: (args) => {
        notes.push(text(args));
        return Promise.resolve({ ok: true, value: 'noted' });
      },
    },
  };
}
