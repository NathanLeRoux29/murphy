import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fakePageReader } from '../../test/fakePageReader.js';
import { FAKE_SEARCH_RESULTS, fakeSearxng } from '../../test/fakeSearxng.js';
import { toolContext } from '../../test/toolContext.js';
import type { WritableCalendarClient } from '../google/calendar.js';
import { createProductionTools } from './production.js';

const fetchStub = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchStub);
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(fetchStub).not.toHaveBeenCalled();
  fetchStub.mockClear();
});

describe('createProductionTools', () => {
  it('registers the date and time tool, the calculation tool, the search in the conversations and the memory without web tools: no weather tool', () => {
    // The weather comes from web search (`WEB_SEARCH_INSTRUCTIONS`).
    const names = createProductionTools({})
      .all()
      .map((tool) => tool.name);
    expect(names).toEqual(['datetime', 'calculate', 'search_conversations', 'memory']);
  });

  it('adds the reading tool of the agenda and the three writes when it is given the calendar', () => {
    const calendar: WritableCalendarClient = {
      listCalendars: () => Promise.resolve([]),
      listEvents: () => Promise.resolve({ events: [], more: false }),
      getEvent: () => Promise.resolve(undefined),
      insertEvent: () => Promise.reject(new Error('unused')),
      patchEvent: () => Promise.reject(new Error('unused')),
      deleteEvent: () => Promise.resolve(),
      moveEvent: () => Promise.reject(new Error('unused')),
      instances: () => Promise.resolve({ events: [], more: false }),
    };
    const names = createProductionTools({ calendar })
      .all()
      .map((tool) => tool.name);
    expect(names).toEqual([
      'datetime',
      'calculate',
      'search_conversations',
      'memory',
      'calendar_events',
      'calendar_create_event',
      'calendar_update_event',
      'calendar_delete_event',
    ]);
  });

  it('adds report_issue, last, when it is given the issues of the repository', () => {
    const tracker = { repo: 'proprietaire/depot', create: vi.fn(), recentIssues: vi.fn() };
    const names = createProductionTools({ issues: tracker })
      .all()
      .map((tool) => tool.name);
    expect(names).toEqual([
      'datetime',
      'calculate',
      'search_conversations',
      'memory',
      'report_issue',
    ]);
  });

  it('adds the web tools when they are given their services, and runs them on them', async () => {
    const third = { title: 'Forum fictif', url: 'https://forum.exemple.test/', snippet: 'Avis.' };
    const searxng = fakeSearxng([...FAKE_SEARCH_RESULTS, third]);
    const pages = fakePageReader();
    const tools = createProductionTools({
      web: { search: searxng.service, reader: pages.reader },
    }).all();
    expect(tools.map((tool) => tool.name)).toEqual([
      'datetime',
      'calculate',
      'search_conversations',
      'memory',
      'web_search',
      'read_page',
    ]);

    const context = toolContext();
    const webSearch = tools.find((tool) => tool.name === 'web_search');
    expect(await webSearch?.execute({ query: 'crêpes' }, context)).toMatchObject({
      ok: true,
    });
    expect(searxng.queries).toEqual(['crêpes']);
    expect(pages.urls).toHaveLength(2);

    // The third result: web_search gave it, without reading it.
    const readPage = tools.find((tool) => tool.name === 'read_page');
    expect(await readPage?.execute({ url: third.url }, context)).toMatchObject({
      ok: true,
      value: { number: 3 },
    });
    expect(pages.urls).toHaveLength(3);
  });
});
