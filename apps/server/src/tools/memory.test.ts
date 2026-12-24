import { MAX_MEMORY_FACT_LENGTH, MAX_MEMORY_FACTS, type MemoryEvent } from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { migrationsFolder } from '../../test/helpers.js';
import { toolContext } from '../../test/toolContext.js';
import { createDb, type Db } from '../db/client.js';
import { ReplyMemory } from '../memory/replyMemory.js';
import { MEMORY_INSTRUCTIONS } from '../llm/chatInstructions.js';
import {
  createMemoryTool,
  MEMORY_FULL,
  MEMORY_TOOL_NAME,
  MEMORY_UNAVAILABLE,
  NOT_NOTED_INVALID,
  NOT_NOTED_SECRET,
  NOT_ON_CARD,
  UNKNOWN_REF,
} from './memory.js';
import { createToolRegistry, toSdkTools, type ToolContext } from './registry.js';

/** The SDK's execute options (tool call id, messages…), unused by the definitions themselves. */
const NO_OPTIONS = {} as never;

const SECRET = 'Mot de passe du wifi : soleil42';

let db: Db;
let conversationId: string;
let question: string;
let reply: string;

beforeEach(() => {
  // A tick per write: the facts filled one after the other are learned in that order.
  let clock = Date.UTC(2026, 10, 12, 9, 30);
  db = createDb(':memory:', { migrationsFolder, now: () => (clock += 1_000) });
  conversationId = db.conversations.create().id;
  question = db.messages.append({
    conversationId,
    role: 'user',
    content: "J'habite à Grenoble.",
    status: 'complete',
  }).id;
  reply = db.messages.append({
    conversationId,
    role: 'assistant',
    content: '',
    status: 'interrupted',
  }).id;
});

afterEach(() => {
  db.close();
});

/** A reply in progress: its memory card read from the database now, its events kept. */
function replyContext(messageId = reply) {
  const events: MemoryEvent[] = [];
  const memory = new ReplyMemory({
    messageId,
    facts: db.memory.list(),
    emit: (event) => {
      events.push(event);
    },
  });
  const context: ToolContext = toolContext({ db, conversationId, memory });
  return { context, events, memory };
}

const tool = createMemoryTool();

/** Runs the tool as the agent loop does: its arguments validated first. */
function run(args: unknown, context: ToolContext): Promise<unknown> {
  return toSdkTools([tool], context)[MEMORY_TOOL_NAME]?.execute?.(
    args,
    NO_OPTIONS,
  ) as Promise<unknown>;
}

/** Fills the card by hand up to `count` facts, the first one the oldest. */
function fillCard(count = MAX_MEMORY_FACTS): void {
  for (let index = 1; index <= count; index += 1) db.memory.add(`Fait numéro ${String(index)}`);
}

/** The texts of the card, oldest first. */
function cardTexts(): string[] {
  return db.memory
    .list()
    .map((fact) => fact.text)
    .reverse();
}

describe('createMemoryTool: the definition', () => {
  it('is the memory tool, which runs at once and shows no bubble', () => {
    expect(tool.name).toBe(MEMORY_TOOL_NAME);
    expect(MEMORY_TOOL_NAME).toBe('memory');
    expect(tool.kind).toBe('read');
    expect(tool.bubble).toBe(false);
    expect(createToolRegistry([tool]).all()).toEqual([tool]);
  });

  it('tells the model the three actions, the refs and the rules it cannot see elsewhere', () => {
    for (const part of ['remember', 'update', 'forget', 'replaces', 'f1', 'said', 'inferred']) {
      expect(tool.description).toContain(part);
    }
    expect(tool.description).toContain(String(MAX_MEMORY_FACT_LENGTH));
    expect(tool.description).toContain(String(MAX_MEMORY_FACTS));
  });

  it('tells the model to remember lasting facts on its own, without asking, but not passing ones', () => {
    for (const part of [
      'on your own',
      'in passing',
      'never ask',
      'only holds for this conversation',
    ]) {
      expect(tool.description).toContain(part);
    }
  });

  it('keeps only what the owner says in the latest message, unless told not to, never a page', () => {
    for (const part of [
      'lasting, useful fact',
      'about themselves or their close ones',
      'in their own latest message',
      'unless they ask you not to keep it',
      'a page',
      'a tool result',
    ]) {
      expect(tool.description).toContain(part);
    }
  });

  it('leaves what the owner sees under the reply to the instructions (#519)', () => {
    expect(tool.description).not.toContain('undo');
    expect(MEMORY_INSTRUCTIONS).toContain("peut l'annuler");
  });

  it('keeps the sensitive subjects only when the owner asks', () => {
    for (const part of [
      'health',
      'religion',
      'political opinions',
      'intimate life',
      'only when the owner asks',
    ]) {
      expect(tool.description).toContain(part);
    }
  });
});

describe('createMemoryTool: remember', () => {
  it("saves a fact the owner said, learned in the reply's conversation, and passes its event on", async () => {
    const { context, events } = replyContext();

    const result = await run(
      { action: 'remember', text: '  Habite à Grenoble ', origin: 'said' },
      context,
    );

    expect(result).toEqual({ ok: true, value: { saved: 'f1' } });
    const [fact] = db.memory.list();
    expect(fact).toMatchObject({ text: 'Habite à Grenoble', origin: 'said', conversationId });
    expect(events).toEqual([
      {
        id: expect.any(String) as unknown,
        kind: 'saved',
        factId: fact?.id,
        text: 'Habite à Grenoble',
        undone: false,
      },
    ]);
    // Linked to Murphy's reply, never to the owner's message.
    expect(db.memory.eventsByMessage(conversationId)).toEqual(new Map([[reply, events]]));
    expect(
      db.messages.list(conversationId).find((message) => message.id === question),
    ).not.toHaveProperty('memory');
  });

  it('saves a solid deduction as inferred', async () => {
    const { context } = replyContext();
    await run({ action: 'remember', text: 'Fait du vélo', origin: 'inferred' }, context);
    expect(db.memory.list()[0]?.origin).toBe('inferred');
  });

  it('gives a fact saved during the reply the next ref of the card, to update it at once', async () => {
    fillCard(2);
    const { context } = replyContext();

    expect(await run({ action: 'remember', text: 'A un chat', origin: 'said' }, context)).toEqual({
      ok: true,
      value: { saved: 'f3' },
    });
    expect(
      await run({ action: 'update', ref: 'f3', text: 'A deux chats', origin: 'said' }, context),
    ).toEqual({ ok: true, value: { updated: 'f3' } });
    expect(cardTexts()).toEqual(['Fait numéro 1', 'Fait numéro 2', 'A deux chats']);
  });

  it('refuses a secret with a clear message, and saves nothing', async () => {
    const { context, events } = replyContext();

    const result = await run({ action: 'remember', text: SECRET, origin: 'said' }, context);

    expect(result).toEqual({ ok: false, error: NOT_NOTED_SECRET });
    expect(NOT_NOTED_SECRET).toContain('password');
    expect(NOT_NOTED_SECRET).toContain('Tell the owner');
    expect(db.memory.count()).toBe(0);
    expect(events).toEqual([]);
  });

  it.each([
    { name: 'too long', text: 'a'.repeat(MAX_MEMORY_FACT_LENGTH + 1) },
    { name: 'blank', text: '   ' },
    { name: 'on two lines', text: 'Habite\nà Grenoble' },
  ])('refuses a fact $name with a clear message, and saves nothing', async ({ text }) => {
    const { context, events } = replyContext();

    expect(await run({ action: 'remember', text, origin: 'said' }, context)).toEqual({
      ok: false,
      error: NOT_NOTED_INVALID,
    });
    expect(NOT_NOTED_INVALID).toContain(String(MAX_MEMORY_FACT_LENGTH));
    expect(db.memory.count()).toBe(0);
    expect(events).toEqual([]);
  });

  it('refuses a fact on a full card, asking the model to pick the least useful fact to replace', async () => {
    fillCard();
    const { context, events } = replyContext();

    const result = await run({ action: 'remember', text: 'A un chat', origin: 'said' }, context);

    expect(result).toEqual({ ok: false, error: MEMORY_FULL });
    for (const part of ['least useful', 'replaces', 'remember'])
      expect(MEMORY_FULL).toContain(part);
    expect(db.memory.count()).toBe(MAX_MEMORY_FACTS);
    expect(events).toEqual([]);
  });

  it('saves no second copy of a fact already on the card: it gives its ref back (#527)', async () => {
    db.memory.add('Habite à Brest');
    fillCard(1);
    const { context, events } = replyContext();

    for (const text of ['Habite à Brest', '  habite a  brest. ', 'HABITE À BREST !']) {
      expect(await run({ action: 'remember', text, origin: 'said' }, context)).toEqual({
        ok: true,
        value: { saved: 'f1', alreadyKnown: true },
      });
    }
    expect(cardTexts()).toEqual(['Habite à Brest', 'Fait numéro 1']);
    expect(events).toEqual([]);
  });

  it('saves the same fact again on a full card as already known, never as full', async () => {
    fillCard();
    const { context } = replyContext();
    expect(
      await run({ action: 'remember', text: 'Fait numéro 3', origin: 'said' }, context),
    ).toEqual({ ok: true, value: { saved: 'f3', alreadyKnown: true } });
  });

  it('refuses a secret on a full card as a secret: no replacement would save it', async () => {
    fillCard();
    const { context } = replyContext();
    expect(await run({ action: 'remember', text: SECRET, origin: 'said' }, context)).toEqual({
      ok: false,
      error: NOT_NOTED_SECRET,
    });
  });
});

describe('createMemoryTool: remember with replaces', () => {
  it('forgets the fact named and saves the new one at once, both events passed on in order', async () => {
    fillCard();
    const { context, events } = replyContext();
    const oldest = db.memory.list().at(-1);

    const result = await run(
      { action: 'remember', text: 'A un chat', origin: 'said', replaces: 'f1' },
      context,
    );

    expect(result).toEqual({
      ok: true,
      value: { saved: `f${String(MAX_MEMORY_FACTS + 1)}`, forgotten: 'f1' },
    });
    const added = db.memory.list()[0];
    expect(added).toMatchObject({ text: 'A un chat', origin: 'said', conversationId });
    expect(db.memory.count()).toBe(MAX_MEMORY_FACTS);
    expect(db.memory.get(oldest?.id ?? '')).toBeUndefined();
    expect(events).toEqual([
      {
        id: expect.any(String) as unknown,
        kind: 'forgotten',
        factId: oldest?.id,
        text: 'Fait numéro 1',
        undone: false,
        reason: 'make_room',
        replacedBy: added?.id,
      },
      {
        id: expect.any(String) as unknown,
        kind: 'saved',
        factId: added?.id,
        text: 'A un chat',
        undone: false,
      },
    ]);
    expect(db.memory.eventsByMessage(conversationId).get(reply)).toEqual(events);
  });

  it('no longer knows the ref of the fact replaced', async () => {
    fillCard();
    const { context } = replyContext();
    await run({ action: 'remember', text: 'A un chat', origin: 'said', replaces: 'f1' }, context);

    expect(await run({ action: 'forget', ref: 'f1' }, context)).toEqual({
      ok: false,
      error: UNKNOWN_REF,
    });
  });

  it('forgets nothing when the new fact is refused', async () => {
    fillCard();
    const { context, events } = replyContext();

    expect(
      await run({ action: 'remember', text: SECRET, origin: 'said', replaces: 'f1' }, context),
    ).toEqual({ ok: false, error: NOT_NOTED_SECRET });
    expect(cardTexts()[0]).toBe('Fait numéro 1');
    expect(events).toEqual([]);
    // The ref still holds: the model can try again with another text.
    expect(
      await run({ action: 'remember', text: 'A un chat', origin: 'said', replaces: 'f1' }, context),
    ).toMatchObject({ ok: true });
  });

  it('forgets nothing to make room for a fact already on the card: it gives its ref back (#527)', async () => {
    fillCard();
    const { context, events } = replyContext();
    const before = cardTexts();

    expect(
      await run(
        { action: 'remember', text: 'fait numéro 2', origin: 'said', replaces: 'f1' },
        context,
      ),
    ).toEqual({ ok: true, value: { saved: 'f2', alreadyKnown: true } });
    expect(cardTexts()).toEqual(before);
    expect(events).toEqual([]);
  });

  it('refuses a ref it does not know, and changes nothing', async () => {
    fillCard();
    const { context, events } = replyContext();

    for (const replaces of ['f0', `f${String(MAX_MEMORY_FACTS + 1)}`, 'Fait numéro 1', 'f 1']) {
      expect(
        await run({ action: 'remember', text: 'A un chat', origin: 'said', replaces }, context),
      ).toEqual({ ok: false, error: UNKNOWN_REF });
    }
    expect(db.memory.count()).toBe(MAX_MEMORY_FACTS);
    expect(events).toEqual([]);
  });

  it('tells the model a fact to replace the owner deleted during the reply is no longer on the card', async () => {
    fillCard();
    const { context } = replyContext();
    db.memory.remove(db.memory.list().at(-1)?.id ?? '');

    expect(
      await run({ action: 'remember', text: 'A un chat', origin: 'said', replaces: 'f1' }, context),
    ).toEqual({ ok: false, error: NOT_ON_CARD });
    expect(
      await run({ action: 'remember', text: 'A un chat', origin: 'said', replaces: 'f1' }, context),
    ).toEqual({ ok: false, error: UNKNOWN_REF });
  });

  it('replaces the fact named even when the card is not full: the model asked for one change', async () => {
    fillCard(2);
    const { context } = replyContext();

    expect(
      await run({ action: 'remember', text: 'A un chat', origin: 'said', replaces: 'f2' }, context),
    ).toEqual({ ok: true, value: { saved: 'f3', forgotten: 'f2' } });
    expect(cardTexts()).toEqual(['Fait numéro 1', 'A un chat']);
  });
});

describe('createMemoryTool: update', () => {
  it('rewrites the fact with the origin given, and passes its event on', async () => {
    fillCard(2);
    const { context, events } = replyContext();
    const second = db.memory.list()[0];

    const result = await run(
      { action: 'update', ref: 'F2', text: 'Habite à Annecy', origin: 'inferred' },
      context,
    );

    expect(result).toEqual({ ok: true, value: { updated: 'f2' } });
    expect(db.memory.get(second?.id ?? '')).toMatchObject({
      text: 'Habite à Annecy',
      origin: 'inferred',
    });
    expect(events).toEqual([
      {
        id: expect.any(String) as unknown,
        kind: 'updated',
        factId: second?.id,
        text: 'Habite à Annecy',
        previous: 'Fait numéro 2',
        undone: false,
      },
    ]);
    expect(db.memory.eventsByMessage(conversationId).get(reply)).toEqual(events);
  });

  it('refuses a ref it does not know', async () => {
    fillCard(1);
    const { context, events } = replyContext();
    expect(
      await run({ action: 'update', ref: 'f2', text: 'Habite à Annecy', origin: 'said' }, context),
    ).toEqual({ ok: false, error: UNKNOWN_REF });
    expect(events).toEqual([]);
  });

  it('refuses a secret, and leaves the fact as it was', async () => {
    fillCard(1);
    const { context, events } = replyContext();
    expect(
      await run({ action: 'update', ref: 'f1', text: SECRET, origin: 'said' }, context),
    ).toEqual({ ok: false, error: NOT_NOTED_SECRET });
    expect(cardTexts()).toEqual(['Fait numéro 1']);
    expect(events).toEqual([]);
  });

  it('says neutrally that a fact is no longer on the card: another reply may have forgotten it', () => {
    expect(NOT_ON_CARD).toContain('no longer on the memory card');
    expect(NOT_ON_CARD).not.toContain('owner');
  });

  it('tells the model a fact the owner deleted during the reply is no longer on the card', async () => {
    fillCard(1);
    const { context } = replyContext();
    db.memory.remove(db.memory.list()[0]?.id ?? '');

    expect(
      await run({ action: 'update', ref: 'f1', text: 'Habite à Annecy', origin: 'said' }, context),
    ).toEqual({ ok: false, error: NOT_ON_CARD });
    // The ref no longer holds.
    expect(await run({ action: 'forget', ref: 'f1' }, context)).toEqual({
      ok: false,
      error: UNKNOWN_REF,
    });
  });
});

describe('createMemoryTool: forget', () => {
  it('forgets the fact, passes its event on, and no longer knows its ref', async () => {
    fillCard(2);
    const { context, events } = replyContext();
    const first = db.memory.list().at(-1);

    expect(await run({ action: 'forget', ref: 'f1' }, context)).toEqual({
      ok: true,
      value: { forgotten: 'f1' },
    });
    expect(cardTexts()).toEqual(['Fait numéro 2']);
    expect(events).toEqual([
      {
        id: expect.any(String) as unknown,
        kind: 'forgotten',
        factId: first?.id,
        text: 'Fait numéro 1',
        undone: false,
      },
    ]);
    expect(await run({ action: 'forget', ref: 'f1' }, context)).toEqual({
      ok: false,
      error: UNKNOWN_REF,
    });
  });
});

describe('createMemoryTool: the reply', () => {
  it('writes nothing once the conversation is gone, and says the memory is unavailable', async () => {
    const { context, events } = replyContext();
    db.conversations.remove(conversationId);

    expect(await run({ action: 'remember', text: 'A un chat', origin: 'said' }, context)).toEqual({
      ok: false,
      error: MEMORY_UNAVAILABLE,
    });
    expect(db.memory.count()).toBe(0);
    expect(events).toEqual([]);
  });

  it("never writes for the owner's message", async () => {
    const { context } = replyContext(question);
    expect(await run({ action: 'remember', text: 'A un chat', origin: 'said' }, context)).toEqual({
      ok: false,
      error: MEMORY_UNAVAILABLE,
    });
    expect(db.memory.count()).toBe(0);
  });

  it('tells the model only that the tool failed when the database breaks down', async () => {
    const broken = {
      memory: {
        remember: () => {
          throw new Error('SQLITE_IOERR Habite à Grenoble');
        },
      },
    } as unknown as Db;
    const { memory } = replyContext();
    expect(
      await run(
        { action: 'remember', text: 'Habite à Grenoble', origin: 'said' },
        toolContext({ db: broken, conversationId, memory }),
      ),
    ).toEqual({ ok: false, error: 'Tool failed', outage: true });
  });

  it('keeps a fact saved when passing its event on fails: the line shows on reload', async () => {
    const memory = new ReplyMemory({
      messageId: reply,
      facts: [],
      emit: vi.fn(() => {
        throw new Error('stream broken');
      }),
    });
    const result = await run(
      { action: 'remember', text: 'A un chat', origin: 'said' },
      toolContext({ db, conversationId, memory }),
    );
    expect(result).toEqual({ ok: true, value: { saved: 'f1' } });
    expect(db.memory.count()).toBe(1);
  });
});

describe('createMemoryTool: the arguments', () => {
  it.each([
    { args: { action: 'remember', origin: 'said' }, path: 'text' },
    { args: { action: 'remember', text: 'A un chat' }, path: 'origin' },
    { args: { action: 'remember', text: 'A un chat', origin: 'manual' }, path: 'origin' },
    { args: { action: 'update', text: 'A un chat', origin: 'said' }, path: 'ref' },
    { args: { action: 'update', ref: 'f1', origin: 'said' }, path: 'text' },
    { args: { action: 'update', ref: 'f1', text: 'A un chat' }, path: 'origin' },
    { args: { action: 'forget' }, path: 'ref' },
    { args: { action: 'erase', ref: 'f1' }, path: 'action' },
  ])('refuses $args, naming $path', async ({ args, path }) => {
    fillCard(1);
    const { context, events } = replyContext();
    expect(await run(args, context)).toEqual({ ok: false, error: `Invalid arguments: ${path}` });
    expect(cardTexts()).toEqual(['Fait numéro 1']);
    expect(events).toEqual([]);
  });

  it.each(['', '   '])(
    'takes %j for replaces as no replacement: a card with room saves the fact',
    async (replaces) => {
      fillCard(2);
      const { context } = replyContext();
      expect(
        await run({ action: 'remember', text: 'A un chat', origin: 'said', replaces }, context),
      ).toEqual({ ok: true, value: { saved: 'f3' } });
      expect(cardTexts()).toEqual(['Fait numéro 1', 'Fait numéro 2', 'A un chat']);
    },
  );

  it('takes a blank origin as absent where the action does not need one: forget passes', async () => {
    fillCard(1);
    const { context } = replyContext();
    expect(await run({ action: 'forget', ref: 'f1', origin: '', text: '' }, context)).toEqual({
      ok: true,
      value: { forgotten: 'f1' },
    });
  });

  it('takes a blank origin as missing where the action needs one', async () => {
    const { context } = replyContext();
    expect(await run({ action: 'remember', text: 'A un chat', origin: ' ' }, context)).toEqual({
      ok: false,
      error: 'Invalid arguments: origin',
    });
  });

  it('takes a null for an argument the action does not need', async () => {
    const { context } = replyContext();
    expect(
      await run(
        { action: 'remember', text: 'A un chat', origin: 'said', ref: null, replaces: null },
        context,
      ),
    ).toEqual({ ok: true, value: { saved: 'f1' } });
  });
});
