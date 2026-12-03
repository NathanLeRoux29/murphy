import { displayTextSchema, MAX_DISPLAY_TEXT_LENGTH } from '@murphy/shared';
import { describe, expect, it } from 'vitest';

import { fakePageReader } from '../../test/fakePageReader.js';
import { fakeSearxng } from '../../test/fakeSearxng.js';
import { createDateTimeTool } from './date.js';
import { LABEL_PART_LENGTH, wordingsAround } from './labels.js';
import { createReadPageTool } from './readPage.js';
import type { ToolDefinition, ToolLabels } from './registry.js';
import { createSearchConversationsTool } from './searchConversations.js';
import { createWebSearchTool } from './webSearch.js';

describe('wordingsAround', () => {
  it('builds each wording around what it takes from the arguments, only when asked', () => {
    const taken: unknown[] = [];
    const wordings = wordingsAround(
      (args) => {
        taken.push(args);
        return (args as { key: string }).key;
      },
      [
        (key) => ({ running: `r1 ${key}`, done: `d1 ${key}`, failed: `f1 ${key}` }),
        (key) => ({ running: `r2 ${key}`, done: `d2 ${key}`, failed: `f2 ${key}` }),
      ],
    );
    expect(taken).toEqual([]);
    expect(wordings[1]?.({ key: 'k' })).toEqual({ running: 'r2 k', done: 'd2 k', failed: 'f2 k' });
    expect(taken).toEqual([{ key: 'k' }]);
  });
});

/** Every tool, by name, with services that never run: only the labels matter here. */
function allTools(): Map<string, ToolDefinition> {
  const { reader } = fakePageReader();
  const tools = [
    createWebSearchTool({ search: fakeSearxng().service, reader }),
    createReadPageTool({ reader }),
    createDateTimeTool(),
    createSearchConversationsTool(),
  ];
  return new Map(tools.map((tool) => [tool.name, tool]));
}

function toolNamed(name: string): ToolDefinition {
  const tool = allTools().get(name);
  if (tool === undefined) throw new Error(`No tool named ${name}.`);
  return tool;
}

/** The longest arguments each tool accepts. */
const LONGEST: Readonly<Record<string, readonly unknown[]>> = {
  web_search: [{ query: 'q'.repeat(200) }, { query: `${'é'.repeat(59)}🥞${'x'.repeat(139)}` }],
  read_page: [
    { url: `https://${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.exemple.test/` },
    { url: `https://www.${'a'.repeat(60)}.test/` },
  ],
  datetime: [{}],
  search_conversations: [
    { query: 'q'.repeat(200) },
    { query: `${'é'.repeat(59)}🥞${'x'.repeat(139)}` },
  ],
};

function longestArgs(name: string): readonly unknown[] {
  const args = LONGEST[name];
  if (args === undefined || args.length === 0) throw new Error(`No arguments for ${name}.`);
  return args;
}

function wordingsOf(tool: ToolDefinition, args: unknown): ToolLabels[] {
  return tool.labels.map((wording) => wording(args));
}

describe('the wordings of every tool', () => {
  it('covers every tool', () => {
    expect([...allTools().keys()]).toEqual(Object.keys(LONGEST));
  });

  it.each(Object.keys(LONGEST))(
    '%s has 4 distinct wordings at least, each a running, done and failed text',
    (name) => {
      const tool = toolNamed(name);
      expect(tool.labels.length).toBeGreaterThanOrEqual(4);
      for (const args of longestArgs(name)) {
        const wordings = wordingsOf(tool, args);
        for (const kind of ['running', 'done', 'failed'] as const) {
          expect(new Set(wordings.map((wording) => wording[kind])).size).toBe(wordings.length);
        }
        for (const { running, done, failed } of wordings) {
          // A verb after « Murphy »: no capital, no subject.
          for (const label of [running, done, failed]) {
            expect(label).toMatch(/^[a-zéèêàâîôûç]/u);
            expect(label).not.toMatch(/^murphy/iu);
          }
          expect(failed.startsWith("n'a pas pu ")).toBe(true);
          expect(done).toMatch(/^(a|est) /u);
        }
      }
    },
  );

  it.each(Object.keys(LONGEST))(
    '%s keeps every wording within the bounds of a bubble, with the longest arguments',
    (name) => {
      const tool = toolNamed(name);
      for (const args of longestArgs(name)) {
        for (const { running, done, failed } of wordingsOf(tool, args)) {
          for (const label of [running, done, failed]) {
            expect(Array.from(label).length).toBeLessThanOrEqual(MAX_DISPLAY_TEXT_LENGTH);
            // Already trimmed, never blank: the bubble shows it exactly as built.
            expect(displayTextSchema.parse(label)).toBe(label);
          }
        }
      }
    },
  );

  it('cuts the query and the site at 60 characters in every wording', () => {
    expect(LABEL_PART_LENGTH).toBe(60);
    const searches = wordingsOf(toolNamed('web_search'), { query: 'q'.repeat(200) });
    const conversations = wordingsOf(toolNamed('search_conversations'), {
      query: 'q'.repeat(200),
    });
    const host = `${'a'.repeat(63)}.${'b'.repeat(63)}.exemple.test`;
    const reads = wordingsOf(toolNamed('read_page'), { url: `https://${host}/` });
    for (const [wordings, cut] of [
      [searches, `« ${'q'.repeat(59)}… »`],
      [conversations, `« ${'q'.repeat(59)}… »`],
      [reads, `${'a'.repeat(59)}…`],
    ] as const) {
      expect(wordings.length).toBeGreaterThan(0);
      for (const { running, done, failed } of wordings) {
        for (const label of [running, done, failed]) expect(label).toContain(cut);
      }
    }
  });
});
