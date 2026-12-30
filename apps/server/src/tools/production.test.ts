import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fakePageReader } from '../../test/fakePageReader.js';
import { fakeRecipeReader } from '../../test/fakeRecipeReader.js';
import { FAKE_SEARCH_RESULTS, fakeSearxng } from '../../test/fakeSearxng.js';
import { toolContext } from '../../test/toolContext.js';
import type { WritableCalendarClient } from '../google/calendar.js';
import type { GmailClient } from '../google/gmail.js';
import { GoogleError } from '../google/http.js';
import { createGmailAccount } from './gmailCommon.js';
import type { CurrencyRatesService, RatesOutcome } from './currencyRates.js';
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
  it('registers the date and time tool, the calculation tool, the search in the conversations, the documents and the memory without web tools: no weather tool', () => {
    // The weather comes from web search (`WEB_SEARCH_INSTRUCTIONS`).
    const names = createProductionTools({})
      .all()
      .map((tool) => tool.name);
    expect(names).toEqual([
      'datetime',
      'calculate',
      'search_conversations',
      'documents',
      'memory',
      'lists',
      'lists_delete',
      'reminders',
      'timers',
      'training_read',
      'exercise_search',
      'training_program_propose',
      'training_week_propose',
      'training_phases_describe',
      'training_session_change',
      'training_log',
      'training_pain_update',
    ]);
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
      'documents',
      'memory',
      'lists',
      'lists_delete',
      'reminders',
      'timers',
      'training_read',
      'exercise_search',
      'training_program_propose',
      'training_week_propose',
      'training_phases_describe',
      'training_session_change',
      'training_log',
      'training_pain_update',
      'calendar_events',
      'calendar_create_event',
      'calendar_update_event',
      'calendar_delete_event',
    ]);
    // A creation may name the session of the training it is the event of (#337).
    const create = createProductionTools({ calendar })
      .all()
      .find((tool) => tool.name === 'calendar_create_event');
    const session = '00000000-0000-4000-8000-000000000001';
    expect(
      create?.parameters.safeParse({
        title: 'Salle',
        start: '2026-12-17T18:30',
        end: '2026-12-17T19:30',
        allDay: false,
        trainingSessionId: session,
      }),
    ).toMatchObject({ success: true, data: { trainingSessionId: session } });
  });

  it('gives the tools of Google where to connect it again (#570)', async () => {
    const lost = () => Promise.reject(new GoogleError('disconnected'));
    const calendar = { listCalendars: lost, listEvents: lost } as unknown as WritableCalendarClient;
    const client = { search: lost } as unknown as GmailClient;
    const gmail = {
      client,
      documents: { extract: () => Promise.reject(new Error('unused')) },
      account: createGmailAccount(client),
    };
    const errors = async (googleAppConnect: boolean | undefined): Promise<string[]> => {
      const tools = createProductionTools({
        calendar,
        gmail,
        ...(googleAppConnect === undefined ? {} : { googleAppConnect }),
      });
      const named = (name: string) => tools.all().find((tool) => tool.name === name);
      const results = [
        await named('calendar_events')?.execute(
          { from: '2026-12-08', to: '2026-12-08' },
          toolContext(),
        ),
        await named('gmail_search')?.execute({ query: 'devis' }, toolContext()),
      ];
      return results.map((result) => (result?.ok === false ? result.error : ''));
    };
    for (const error of await errors(true)) expect(error).toContain('Réglages › Google');
    for (const error of await errors(undefined)) expect(error).toContain('from the PC');
  });

  it('adds the tools of Gmail when it is given Gmail, after those of the agenda', () => {
    const client = {} as GmailClient;
    const names = createProductionTools({
      gmail: {
        client,
        documents: { extract: () => Promise.reject(new Error('unused')) },
        account: createGmailAccount(client),
      },
    })
      .all()
      .map((tool) => tool.name);
    expect(names.slice(-7)).toEqual([
      'gmail_search',
      'gmail_read',
      'gmail_attachment',
      'gmail_show',
      'gmail_draft',
      'gmail_send',
      'gmail_organize',
    ]);
    expect(
      createProductionTools({})
        .all()
        .map((tool) => tool.name),
    ).not.toContain('gmail_send');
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
      'documents',
      'memory',
      'lists',
      'lists_delete',
      'reminders',
      'timers',
      'training_read',
      'exercise_search',
      'training_program_propose',
      'training_week_propose',
      'training_phases_describe',
      'training_session_change',
      'training_log',
      'training_pain_update',
      'report_issue',
    ]);
  });

  it('adds the tools of the notebook of recipes and of the week of meals, after the training, when given their services', () => {
    const recipes = {
      reader: fakeRecipeReader().reader,
      photos: { save: vi.fn(), removeRecipe: vi.fn() },
      log: { warn: vi.fn() },
    };
    const names = createProductionTools({ recipes })
      .all()
      .map((tool) => tool.name);
    expect(names.slice(names.indexOf('training_pain_update'))).toEqual([
      'training_pain_update',
      'recipes',
      'recipes_save',
      'recipes_delete',
      'meals',
      'meals_plan',
      'pantry',
      'pantry_add',
    ]);
    const without = createProductionTools({})
      .all()
      .map((tool) => tool.name);
    expect(without).not.toContain('recipes');
    expect(without).not.toContain('meals');
    expect(without).not.toContain('pantry');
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
      'documents',
      'memory',
      'lists',
      'lists_delete',
      'reminders',
      'timers',
      'training_read',
      'exercise_search',
      'training_program_propose',
      'training_week_propose',
      'training_phases_describe',
      'training_session_change',
      'training_log',
      'training_pain_update',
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

  it('runs the currency conversions of calculate on the rates it is given', async () => {
    const outcome: RatesOutcome = {
      ok: true,
      stale: false,
      rates: { date: '2026-12-04', rates: { EUR: '1', USD: '1.25' } },
    };
    const rates: CurrencyRatesService = { rates: () => Promise.resolve(outcome) };
    const tools = createProductionTools({ rates }).all();
    const calculate = tools.find((tool) => tool.name === 'calculate');
    expect(await calculate?.execute({ expression: '120 USD to EUR' }, toolContext())).toMatchObject(
      { ok: true, value: { result: '96 EUR', rateDate: '2026-12-04' } },
    );
  });

  it('refuses a currency conversion when no rates are given, like an unknown symbol', async () => {
    const tools = createProductionTools({}).all();
    const calculate = tools.find((tool) => tool.name === 'calculate');
    const result = await calculate?.execute({ expression: '120 USD to EUR' }, toolContext());
    expect(result).toMatchObject({ ok: false });
    expect(result !== undefined && !result.ok ? result.error : '').toMatch(/unknown symbol "USD"/);
  });

  it('tells the log given the code of a breakdown of the documents tool', async () => {
    const warn = vi.fn();
    const tools = createProductionTools({ log: { warn } }).all();
    const documents = tools.find((tool) => tool.name === 'documents');
    const broken = {
      documents: {
        search: () => {
          throw Object.assign(new Error('texte'), { code: 'SQLITE_BUSY' });
        },
      },
    } as never;
    const result = await documents?.execute(
      { action: 'search', query: 'préavis', documentId: null },
      toolContext({ db: broken }),
    );
    expect(result).toMatchObject({ ok: false, outage: true });
    expect(warn).toHaveBeenCalledWith({ code: 'SQLITE_BUSY' }, 'documents tool failed');
  });
});
