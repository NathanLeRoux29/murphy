import { displayTextSchema, MAX_DISPLAY_TEXT_LENGTH } from '@murphy/shared';
import { describe, expect, it } from 'vitest';

import { fakePageReader } from '../../test/fakePageReader.js';
import { fakeSearxng } from '../../test/fakeSearxng.js';
import { createDateTimeTool } from './date.js';
import { atPlace, ofPlace, shortened } from './labels.js';
import { createReadPageTool } from './readPage.js';
import type { ToolDefinition } from './registry.js';
import { createWeatherTool } from './weather.js';
import { createWebSearchTool } from './webSearch.js';

describe('shortened', () => {
  it('keeps a text within the limit as is', () => {
    expect(shortened('crêpes', 60)).toBe('crêpes');
    expect(shortened('a'.repeat(60), 60)).toBe('a'.repeat(60));
  });

  it('cuts a longer one to the limit with an ellipsis, counting characters, not UTF-16 units', () => {
    expect(shortened(`${'é'.repeat(59)}🥞${'x'.repeat(10)}`, 60)).toBe(`${'é'.repeat(59)}…`);
    expect(shortened('🥞'.repeat(61), 60)).toBe(`${'🥞'.repeat(59)}…`);
  });

  it('never leaves blanks before the ellipsis', () => {
    expect(shortened(`${'a'.repeat(57)}   b`, 60)).toBe(`${'a'.repeat(57)}…`);
  });
});

describe('place prepositions', () => {
  it.each([
    ['Villefictive', 'de Villefictive', 'à Villefictive'],
    ['Annecy-la-Fictive', "d'Annecy-la-Fictive", 'à Annecy-la-Fictive'],
    ['Évian-Fictif', "d'Évian-Fictif", 'à Évian-Fictif'],
    ['Ys', "d'Ys", 'à Ys'],
    ['Hautville', 'de Hautville', 'à Hautville'],
    ['Le Fictif-sur-Mer', 'du Fictif-sur-Mer', 'au Fictif-sur-Mer'],
    ['les Sables-Fictifs', 'des Sables-Fictifs', 'aux Sables-Fictifs'],
    ['La Fictive', 'de La Fictive', 'à La Fictive'],
    ["L'Isle-Fictive", "de L'Isle-Fictive", "à L'Isle-Fictive"],
    ['Lens', 'de Lens', 'à Lens'],
    ['Lesneven', 'de Lesneven', 'à Lesneven'],
  ])('%s: %s, %s', (city, of, at) => {
    expect(ofPlace(city)).toBe(of);
    expect(atPlace(city)).toBe(at);
  });
});

/** Every tool, with services that never run: only the labels matter here. */
function allTools(): ToolDefinition[] {
  const { reader } = fakePageReader();
  const weather = { fetchWeather: () => Promise.resolve(null) };
  return [
    createWebSearchTool({ search: fakeSearxng().service, reader }),
    createReadPageTool({ reader }),
    createWeatherTool(weather),
    createDateTimeTool(),
  ];
}

/** The longest arguments each tool accepts, and the shown part a label must not exceed. */
const LONGEST: Record<string, readonly unknown[]> = {
  web_search: [{ query: 'q'.repeat(200) }, { query: `${'é'.repeat(59)}🥞${'x'.repeat(139)}` }],
  read_page: [
    { url: `https://${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.exemple.test/` },
    { url: `https://www.${'a'.repeat(60)}.test/` },
  ],
  weather: [{ city: 'V'.repeat(100) }, { city: `Le ${'V'.repeat(97)}` }, { city: 'É'.repeat(100) }],
  datetime: [{}],
};

describe('the wordings of every tool', () => {
  it('covers every tool', () => {
    expect(allTools().map(({ name }) => name)).toEqual(Object.keys(LONGEST));
  });

  it.each(allTools().map((tool) => [tool.name, tool] as const))(
    '%s has 4 distinct wordings at least, each a running, done and failed text',
    (name, tool) => {
      for (const args of LONGEST[name] ?? []) {
        const wordings = tool.labels(args);
        expect(wordings.length).toBeGreaterThanOrEqual(4);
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

  it.each(allTools().map((tool) => [tool.name, tool] as const))(
    '%s keeps every wording within the bounds of a bubble, with the longest arguments',
    (name, tool) => {
      for (const args of LONGEST[name] ?? []) {
        for (const wording of tool.labels(args)) {
          for (const label of [wording.running, wording.done, wording.failed]) {
            expect(Array.from(label).length).toBeLessThanOrEqual(MAX_DISPLAY_TEXT_LENGTH);
            // Already trimmed, never blank: the bubble shows it exactly as built.
            expect(displayTextSchema.parse(label)).toBe(label);
          }
        }
      }
    },
  );

  it('cuts the query and the site at 60 characters in every wording', () => {
    const [search, read] = allTools();
    for (const { running, done, failed } of search?.labels({ query: 'q'.repeat(200) }) ?? []) {
      for (const label of [running, done, failed]) {
        expect(label).toContain(`« ${'q'.repeat(59)}… »`);
        expect(label).not.toContain('q'.repeat(60));
      }
    }
    const host = `${'a'.repeat(63)}.${'b'.repeat(63)}.exemple.test`;
    for (const { running, done, failed } of read?.labels({ url: `https://${host}/` }) ?? []) {
      for (const label of [running, done, failed]) {
        expect(label).toContain(`${'a'.repeat(59)}…`);
        expect(label).not.toContain('a'.repeat(60));
      }
    }
  });
});
