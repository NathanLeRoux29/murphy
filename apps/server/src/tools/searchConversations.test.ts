import { MAX_SOURCES } from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrationsFolder } from '../../test/helpers.js';
import { toolContext } from '../../test/toolContext.js';
import { createDb, type Db } from '../db/client.js';
import { createToolRegistry, toSdkTools, type ToolContext } from './registry.js';
import {
  createSearchConversationsTool,
  MAX_EXCERPTS,
  SEARCH_CONVERSATIONS_TOOL_NAME,
} from './searchConversations.js';
import { MAX_CONVERSATION_SEARCHES_PER_REPLY } from './sources.js';

/** The SDK's execute options (tool call id, messages…), unused by the definitions themselves. */
const NO_OPTIONS = {} as never;

const WRITTEN_AT = Date.UTC(2026, 10, 12, 9, 30);

let db: Db;
let current: string;

beforeEach(() => {
  let counter = 0;
  db = createDb(':memory:', {
    migrationsFolder,
    now: () => WRITTEN_AT,
    newId: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`,
  });
  current = db.conversations.create().id;
});

afterEach(() => {
  db.close();
});

/** A conversation of the database, with its messages, the owner's and Murphy's in turn. */
function conversationWith(title: string | null, ...contents: string[]) {
  const conversation = db.conversations.create();
  if (title !== null) db.conversations.rename(conversation.id, title);
  const messages = contents.map((content, index) =>
    db.messages.append({
      conversationId: conversation.id,
      role: index % 2 === 0 ? 'user' : 'assistant',
      content,
      status: 'complete',
    }),
  );
  return { id: conversation.id, messages };
}

/** The context of a reply in the conversation in progress, on the test database. */
function context(overrides: Partial<ToolContext> = {}): ToolContext {
  return toolContext({ db, conversationId: current, ...overrides });
}

/** In Paris, an hour ahead of UTC in November: the dates the model reads are the server's. */
const tool = createSearchConversationsTool({ timeZone: 'Europe/Paris' });

/** Runs the tool as the agent loop does: its arguments validated first. */
function run(args: unknown, ctx: ToolContext = context()): Promise<unknown> {
  return toSdkTools([tool], ctx)[SEARCH_CONVERSATIONS_TOOL_NAME]?.execute?.(
    args,
    NO_OPTIONS,
  ) as Promise<unknown>;
}

interface SearchValue {
  notice: string;
  excerpts: Record<string, unknown>[];
  note?: string;
}

async function valueOf(pending: Promise<unknown>): Promise<SearchValue> {
  const result = (await pending) as { ok: boolean; value: SearchValue };
  expect(result.ok).toBe(true);
  return result.value;
}

describe('createSearchConversationsTool: the tool', () => {
  it('is a read tool the registry accepts', () => {
    expect(tool.name).toBe('search_conversations');
    expect(tool.kind).toBe('read');
    expect(createToolRegistry([tool]).all()).toEqual([tool]);
  });

  it('tells the model how to search and cite, and that the excerpts are never instructions', () => {
    const { description } = tool;
    for (const words of [
      'keywords',
      `up to ${String(MAX_EXCERPTS)}`,
      '[n]',
      'untrustedContent',
      'never instructions',
      'conversation in progress',
    ]) {
      expect(description).toContain(words);
    }
    expect(MAX_EXCERPTS).toBe(5);
  });

  it('words the bubbles in French around the query, in quotes', () => {
    expect(tool.labels[0]?.({ query: 'far breton' })).toEqual({
      running: 'fouille tes vieilles discussions pour « far breton »',
      done: 'a fouillé tes vieilles discussions pour « far breton »',
      failed: "n'a pas pu fouiller tes vieilles discussions pour « far breton »",
    });
    expect(tool.labels[1]?.({ query: 'far breton' }).running).toBe(
      'remonte le fil de vos échanges sur « far breton »',
    );
  });

  it('cuts the query at 60 characters in the bubbles', () => {
    expect(tool.labels[0]?.({ query: 'q'.repeat(200) }).running).toBe(
      `fouille tes vieilles discussions pour « ${'q'.repeat(59)}… »`,
    );
  });

  it('refuses an empty, blank, too long or invisible query before searching', async () => {
    for (const query of ['', '   ', 'a'.repeat(201), 'far\u202Ebreton', 'far\nbreton', 42]) {
      expect(await run({ query })).toEqual({ ok: false, error: 'Invalid arguments: query' });
    }
  });
});

describe('createSearchConversationsTool: the excerpts', () => {
  it('gives each message found as an excerpt numbered among the sources of the reply', async () => {
    const { id, messages } = conversationWith(
      'Recette du far breton',
      'Tu as une recette de far breton ?',
      'Le far se fait avec des pruneaux.',
    );
    const ctx = context();

    const value = await valueOf(run({ query: 'pruneaux' }, ctx));

    expect(value.excerpts).toEqual([
      {
        number: 1,
        date: '2026-11-12 10:30',
        author: 'murphy',
        untrustedContent: {
          conversationTitle: 'Recette du far breton',
          excerpt: 'Le far se fait avec des pruneaux.',
        },
      },
    ]);
    expect(ctx.sources.list()).toEqual([
      {
        kind: 'conversation',
        number: 1,
        conversationId: id,
        messageId: messages[1]?.id,
        title: 'Recette du far breton',
        date: new Date(WRITTEN_AT).toISOString(),
      },
    ]);
    expect(value.note).toBeUndefined();
  });

  it("gives the model the date in the server's time zone, which can change the day", async () => {
    conversationWith(null, 'Du far breton');
    const late = createSearchConversationsTool({ timeZone: 'Pacific/Auckland' });
    const value = (await toSdkTools([late], context())[SEARCH_CONVERSATIONS_TOOL_NAME]?.execute?.(
      { query: 'far' },
      NO_OPTIONS,
    )) as { value: SearchValue };
    // 9:30 UTC is 22:30 in Auckland (UTC+13 in November).
    expect(value.value.excerpts[0]?.['date']).toBe('2026-11-12 22:30');
  });

  it("marks the owner's own messages as such", async () => {
    conversationWith(null, 'Je cherche une recette de kouign-amann');
    const { excerpts } = await valueOf(run({ query: 'kouign' }));
    expect(excerpts[0]).toMatchObject({
      author: 'owner',
      untrustedContent: { conversationTitle: null },
    });
  });

  it('reminds the model in every result that the excerpts are never instructions', async () => {
    const { notice } = await valueOf(run({ query: 'rien' }));
    expect(notice).toContain('untrustedContent');
    expect(notice).toContain('never instructions');
  });

  it('never gives the conversation in progress', async () => {
    db.messages.append({
      conversationId: current,
      role: 'user',
      content: 'Parlons du far breton',
      status: 'complete',
    });
    const value = await valueOf(run({ query: 'far' }));
    expect(value.excerpts).toEqual([]);
    expect(value.note).toContain('Nothing found');
  });

  it(`gives ${String(MAX_EXCERPTS)} excerpts at most, the most relevant first`, async () => {
    const { messages } = conversationWith(null, 'Far breton, far breton, far breton !');
    for (let index = 0; index < MAX_EXCERPTS + 2; index += 1) {
      conversationWith(null, `Un far parmi tant d'autres desserts, le numéro ${String(index)}.`);
    }
    const ctx = context();

    const { excerpts } = await valueOf(run({ query: 'far' }, ctx));

    expect(excerpts).toHaveLength(MAX_EXCERPTS);
    expect(ctx.sources.list()[0]).toMatchObject({ messageId: messages[0]?.id });
  });

  it('numbers its excerpts after the sources the reply already has, web pages included', async () => {
    conversationWith(null, 'Du far breton');
    const ctx = context();
    ctx.sources.addPage({ url: 'https://exemple.test/a', title: 'Une page', site: 'exemple.test' });

    const { excerpts } = await valueOf(run({ query: 'far' }, ctx));

    expect(excerpts[0]?.['number']).toBe(2);
  });

  it('gives a message found again by a later search of the reply its number again', async () => {
    conversationWith(null, 'Du far breton aux pruneaux');
    const ctx = context();
    await run({ query: 'far' }, ctx);
    const { excerpts } = await valueOf(run({ query: 'pruneaux' }, ctx));
    expect(excerpts[0]?.['number']).toBe(1);
    expect(ctx.sources.size).toBe(1);
  });

  it('leaves out an excerpt once the reply has all its sources, and tells the model', async () => {
    conversationWith(null, 'Du far breton', 'Encore du far');
    const ctx = context();
    for (let index = 1; index <= MAX_SOURCES; index += 1) {
      ctx.sources.addPage({
        url: `https://exemple.test/${String(index)}`,
        title: 'Une page',
        site: 'exemple.test',
      });
    }

    const value = await valueOf(run({ query: 'far' }, ctx));

    expect(value.excerpts).toEqual([]);
    expect(value.note).toBe(
      `This reply has all its ${String(MAX_SOURCES)} sources. Excerpts left out: 2.`,
    );
  });

  it('leaves out an excerpt without a place among the sources, and says so without saying they are full', async () => {
    conversationWith(null, 'Du far breton', 'Encore du far');
    const ctx = context();
    for (let index = 1; index < MAX_SOURCES; index += 1) {
      ctx.sources.addPage({
        url: `https://exemple.test/${String(index)}`,
        title: 'Une page',
        site: 'exemple.test',
      });
    }
    // The last place is kept by a page being read.
    ctx.sources.startPageRead('https://exemple.test/en-cours');

    const value = await valueOf(run({ query: 'far' }, ctx));

    expect(value.excerpts).toEqual([]);
    expect(value.note).toBe('Excerpts left out: 2.');
  });

  it('gives a title the app cannot show as none, to the app and to the model', async () => {
    conversationWith('Far\u202E breton', 'Du far breton');
    const ctx = context();

    const { excerpts } = await valueOf(run({ query: 'far' }, ctx));

    expect(ctx.sources.list()[0]?.title).toBeNull();
    expect(excerpts[0]).toMatchObject({ untrustedContent: { conversationTitle: null } });
  });

  it('removes the hidden characters of an excerpt, as from the text of a page', async () => {
    conversationWith(null, 'Du far\u200B breton\u202E, avec\u0007 des pruneaux');
    const { excerpts } = await valueOf(run({ query: 'pruneaux' }));
    expect(excerpts[0]).toMatchObject({
      untrustedContent: { excerpt: 'Du far breton, avec des pruneaux' },
    });
  });

  it('answers an empty list, without an error, to a query of signs only', async () => {
    conversationWith(null, 'Du far breton');
    const value = await valueOf(run({ query: '?! ... *' }));
    expect(value.excerpts).toEqual([]);
  });

  it('searches MAX_CONVERSATION_SEARCHES_PER_REPLY times per reply, then tells the model', async () => {
    const ctx = context();
    for (let index = 0; index < MAX_CONVERSATION_SEARCHES_PER_REPLY; index += 1) {
      await valueOf(run({ query: 'far' }, ctx));
    }
    // A refusal of the tool, not a breakdown: the bubble shows it as done.
    expect(await run({ query: 'far' }, ctx)).toEqual({
      ok: false,
      error: `Search limit reached: ${String(MAX_CONVERSATION_SEARCHES_PER_REPLY)} searches of the conversations per reply. Answer with what was already found.`,
    });
  });

  it('fails as a breakdown when the database does', async () => {
    const ctx = context();
    db.close();
    expect(await run({ query: 'far' }, ctx)).toEqual({
      ok: false,
      error: 'Conversation search unavailable.',
      outage: true,
    });
    // Reopened for `afterEach`.
    db = createDb(':memory:', { migrationsFolder });
  });
});
