import type { Action } from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { migrationsFolder } from '../../test/helpers.js';
import { createTestWriteTool, TEST_WRITE_TOOL_NAME } from '../../test/testWriteTool.js';
import { toolContext } from '../../test/toolContext.js';
import { createDb, type Db } from '../db/client.js';
import {
  ACTION_PROPOSED,
  ACTION_UNAVAILABLE,
  ONE_ACTION_PER_REPLY,
  ProposalRefusal,
} from './proposeAction.js';
import { toSdkTools, type ToolDefinition } from './registry.js';

/** The SDK's execute options (tool call id, messages…), unused by the definitions themselves. */
const NO_OPTIONS = {} as never;

const NOTE = { title: 'Courses', body: 'Lait, beurre.' };
/** A card the app can display, whatever the arguments. */
const CARD = { title: 'Note', detail: 'Une note.' };

describe('a write tool called by the model', () => {
  let db: Db;
  let messageId: string;
  let conversationId: string;
  let proposed: Action[];

  beforeEach(() => {
    db = createDb(':memory:', { migrationsFolder });
    conversationId = db.conversations.create().id;
    messageId = db.messages.append({
      conversationId,
      role: 'assistant',
      content: '',
      status: 'interrupted',
    }).id;
    proposed = [];
  });
  afterEach(() => {
    db.close();
  });

  /** Calls the tool as the SDK does, in the reply `messageId`. */
  function call(
    input: unknown,
    definition: ToolDefinition = createTestWriteTool(),
    emit: (action: Action) => void = (action) => proposed.push(action),
  ): Promise<unknown> {
    const tools = toSdkTools(
      [definition],
      toolContext({
        db,
        conversationId,
        actions: { messageId, proposed: emit, client: {}, previousTools: [], toolsUsed: () => [] },
      }),
    );
    const tool = tools[definition.name];
    if (tool?.execute === undefined) throw new Error('No tool.');
    return Promise.resolve(tool.execute(input, NO_OPTIONS));
  }

  it('never runs it: the action is saved pending, passed on to the app, and the model learns nothing is done', async () => {
    const run = vi.fn();
    const result = await call(
      { title: ' Courses ', body: 'Lait, beurre.' },
      createTestWriteTool({ run }),
    );

    expect(result).toEqual({ ok: true, value: ACTION_PROPOSED });
    expect(run).not.toHaveBeenCalled();
    const [action] = db.actions.byMessage(conversationId).get(messageId) ?? [];
    expect(action).toEqual({
      id: expect.any(String) as unknown,
      tool: TEST_WRITE_TOOL_NAME,
      state: 'pending',
      // The arguments as the schema outputs them, the card built from them.
      args: NOTE,
      proposal: { title: 'Note : Courses', detail: 'Lait, beurre.' },
    });
    expect(proposed).toEqual([action]);
  });

  /** The refusal of a second action, as the model reads it: why, then the first one. */
  function refusal(error: unknown): { why: string; action: unknown } {
    if (typeof error !== 'string') throw new Error('No refusal.');
    const at = error.indexOf('{');
    return { why: error.slice(0, at).trim(), action: JSON.parse(error.slice(at)) as unknown };
  }

  it('refuses a second action in the same reply, and tells the model why', async () => {
    await call(NOTE);
    const result = await call({ title: 'Autre', body: 'Autre chose.' });
    expect(result).toMatchObject({ ok: false });
    expect(refusal((result as { error: unknown }).error)).toEqual({
      why: ONE_ACTION_PER_REPLY,
      action: {
        tool: TEST_WRITE_TOOL_NAME,
        untrustedTitle: 'Note : Courses',
        state: 'pending',
        outcome: 'Still waiting for the owner: nothing is done.',
      },
    });
    expect(db.actions.byMessage(conversationId).get(messageId)).toHaveLength(1);
    expect(proposed).toHaveLength(1);
  });

  it.each([
    [
      'done',
      "Done, on the owner's confirmation.",
      { label: 'Notée', url: 'https://exemple.test/1' },
    ],
    [
      'cancelled',
      'Cancelled by the owner. If an attempt failed before, it may have been carried out all ' +
        'the same: never say that nothing was done.',
      undefined,
    ],
  ] as const)(
    'tells the model, on a second action, what became of the first one: %s',
    async (state, outcome, result) => {
      await call(NOTE);
      const [first] = db.actions.byMessage(conversationId).get(messageId) ?? [];
      if (first === undefined) throw new Error('No action.');
      if (state === 'done') {
        db.actions.start(first.id);
        db.actions.finish(first.id, { state: 'done', result: { ...result } });
      } else {
        db.actions.cancel(first.id);
      }

      const second = await call(NOTE);
      expect(refusal((second as { error: unknown }).error)).toEqual({
        why: ONE_ACTION_PER_REPLY,
        action: {
          tool: TEST_WRITE_TOOL_NAME,
          untrustedTitle: 'Note : Courses',
          state,
          outcome,
          ...(result === undefined ? {} : { untrustedResult: result }),
        },
      });
      expect(proposed).toHaveLength(1);
    },
  );

  it('proposes nothing on arguments the schema rejects', async () => {
    const result = await call({ title: '', body: 'Lait.' });
    expect(result).toEqual({ ok: false, error: 'Invalid arguments: title' });
    expect(db.actions.byMessage(conversationId).size).toBe(0);
    expect(proposed).toEqual([]);
  });

  it('fills the arguments the server owns, whatever the model sent under their key', async () => {
    const parameters = z.object({ title: z.string(), body: z.string(), stamp: z.string() });
    const definition: ToolDefinition = {
      ...createTestWriteTool(),
      parameters,
      proposal: (args) => {
        const { title, stamp } = args as z.output<typeof parameters>;
        return { title, detail: `Tamponnée : ${stamp}` };
      },
      serverArgs: { key: 'stamp', collect: (context) => context.conversationId },
    };
    const result = await call({ ...NOTE, stamp: 'du modèle' }, definition);

    expect(result).toEqual({ ok: true, value: ACTION_PROPOSED });
    const [action] = db.actions.byMessage(conversationId).get(messageId) ?? [];
    expect(action?.args).toEqual({ ...NOTE, stamp: conversationId });
    expect(action?.proposal).toEqual({ title: 'Courses', detail: `Tamponnée : ${conversationId}` });
  });

  it('proposes nothing, and tells the model why, when the card refuses the arguments', async () => {
    const definition: ToolDefinition = {
      ...createTestWriteTool(),
      proposal: () => {
        throw new ProposalRefusal('Not proposed: tell the owner.', 'Refusé.');
      },
    };
    expect(await call(NOTE, definition)).toEqual({
      ok: false,
      error: 'Not proposed: tell the owner.',
    });
    expect(db.actions.byMessage(conversationId).size).toBe(0);
    expect(proposed).toEqual([]);
  });

  it('proposes nothing once the reply is gone', async () => {
    db.conversations.remove(conversationId);
    expect(await call(NOTE)).toEqual({ ok: false, error: ACTION_UNAVAILABLE });
    expect(proposed).toEqual([]);
  });

  it('keeps the action when the stream to the app is broken: the card shows on reload', async () => {
    const result = await call(NOTE, createTestWriteTool(), () => {
      throw new Error('stream closed');
    });
    expect(result).toEqual({ ok: true, value: ACTION_PROPOSED });
    expect(db.actions.byMessage(conversationId).get(messageId)).toHaveLength(1);
  });

  it.each([
    ['a card the app cannot display', { proposal: () => ({ title: '', detail: 'x' }) }],
    [
      'a card that throws',
      {
        proposal: () => {
          throw new Error('secret du propriétaire');
        },
      },
    ],
    [
      'arguments that are no JSON object',
      {
        parameters: z.object({ title: z.string() }).transform(({ title }) => [title]),
        proposal: () => CARD,
      },
    ],
    [
      'arguments its own schema would refuse once saved',
      {
        parameters: z.object({ title: z.string() }).transform(({ title }) => ({ name: title })),
        proposal: () => CARD,
      },
    ],
  ])('fails, proposing nothing, for %s: a bug of the tool', async (_name, broken) => {
    const definition = { ...createTestWriteTool(), ...broken } as ToolDefinition;
    const result = await call(NOTE, definition);
    expect(result).toEqual({ ok: false, error: 'Tool failed', outage: true });
    expect(db.actions.byMessage(conversationId).size).toBe(0);
    expect(proposed).toEqual([]);
  });
});
