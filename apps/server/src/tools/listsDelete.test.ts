import type { Action } from '@murphy/shared';
import { asSchema } from 'ai';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrationsFolder } from '../../test/helpers.js';
import { toolContext } from '../../test/toolContext.js';
import { createDb, type Db } from '../db/client.js';
import { FIXED_LIST_REFUSAL } from './lists.js';
import { ACTION_PROPOSED } from './proposeAction.js';
import {
  createToolRegistry,
  toSdkTools,
  type ToolContext,
  type ToolDefinition,
} from './registry.js';
import {
  createListsDeleteTool,
  LIST_DELETE_UNKNOWN,
  LISTS_DELETE_TOOL_NAME,
} from './listsDelete.js';

/** The SDK's execute options (tool call id, messages…), unused by the definitions themselves. */
const NO_OPTIONS = {} as never;

const ACTION_ID = '6f1c2b8e-4d3a-4f5b-9c7e-1a2b3c4d5e6f';

describe('lists_delete', () => {
  let tool: ToolDefinition;
  let db: Db;
  let conversationId: string;
  let messageId: string;
  let proposed: Action[];

  beforeEach(() => {
    tool = createListsDeleteTool();
    // An owned clock: a check and an uncheck one statement apart move `updatedAt`, whatever the
    // real time.
    let clock = Date.UTC(2026, 11, 9, 9, 30);
    db = createDb(':memory:', { migrationsFolder, now: () => (clock += 1_000) });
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

  /** The lists of the owner but the fixed « À faire », which every base holds (#457). */
  function ownLists() {
    return db.lists.list().filter((list) => !list.fixed);
  }

  /** A list named `name`, with the items of `texts` still to do. */
  function seedList(name: string, texts: string[] = []): string {
    const list = db.lists.create(name);
    if (texts.length > 0) db.lists.addItems(list.id, texts);
    return list.id;
  }

  /** The model calls the tool, in the reply `messageId`. */
  function call(input: unknown): Promise<unknown> {
    const sdk = toSdkTools(
      [tool],
      toolContext({
        db,
        conversationId,
        actions: {
          messageId,
          proposed: (action) => proposed.push(action),
          client: {},
          previousTools: [],
          toolsUsed: () => [],
        },
      }),
    );
    return Promise.resolve(sdk[LISTS_DELETE_TOOL_NAME]?.execute?.(input, NO_OPTIONS));
  }

  /** The action of the reply, once proposed. */
  function action(): Action | undefined {
    return db.actions.byMessage(conversationId).get(messageId)?.[0];
  }

  /** Carries the action out, as a confirmation does, on its saved arguments. */
  function run(args: unknown, overrides: Partial<ToolContext> = {}) {
    return tool.execute(
      tool.parameters.parse(args),
      toolContext({ db, actionId: ACTION_ID, ...overrides }),
    );
  }

  /** A fresh reply of the conversation: each proposal gets its own, one action at most per reply. */
  function newReply(): void {
    messageId = db.messages.append({
      conversationId,
      role: 'assistant',
      content: '',
      status: 'interrupted',
    }).id;
    proposed = [];
  }

  it('is a write tool without bubble, which the registry accepts', () => {
    expect(tool.name).toBe(LISTS_DELETE_TOOL_NAME);
    expect(LISTS_DELETE_TOOL_NAME).toBe('lists_delete');
    expect(tool.kind).toBe('write');
    expect(tool.labels).toEqual([]);
    expect(createToolRegistry([tool]).all()).toEqual([tool]);
  });

  it('never lets the model give the list itself, only its name', async () => {
    const schema = (await asSchema(
      toSdkTools([tool], toolContext())[LISTS_DELETE_TOOL_NAME]?.inputSchema,
    ).jsonSchema) as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties).sort()).toEqual(['list']);
  });

  it('tells the model the owner decides, and to read the lists first', () => {
    for (const part of ['Nothing is deleted', 'whatever its case or its accents', 'lists']) {
      expect(tool.description).toContain(part);
    }
  });

  describe('its proposal', () => {
    it('shows the list and its items as they will go, and freezes them in the arguments', async () => {
      const id = seedList('Idées cadeaux', ['Un livre', 'Des chaussettes']);
      const result = await call({ list: 'idées cadeaux' });

      expect(result).toEqual({ ok: true, value: ACTION_PROPOSED });
      expect(proposed).toHaveLength(1);
      const saved = action();
      expect(saved?.state).toBe('pending');
      expect(saved?.args).toEqual({
        list: 'idées cadeaux',
        target: {
          id,
          name: 'Idées cadeaux',
          items: [
            ...(db.lists
              .get(id)
              ?.items.map(({ id: itemId }) => itemId)
              .sort() ?? []),
          ],
        },
      });
      expect(saved?.proposal).toEqual({
        title: 'Idées cadeaux · 2 éléments',
        detail:
          'La liste « Idées cadeaux » et ses 2 éléments seront supprimés. Cette action est définitive.',
      });
    });

    it('tells an empty list apart from one of a single item', async () => {
      seedList('Vide');
      await call({ list: 'vide' });
      expect(action()?.proposal.title).toBe('Vide · vide');
      expect(action()?.proposal.detail).toBe(
        'La liste « Vide » sera supprimée. Elle est vide. Cette action est définitive.',
      );

      newReply();
      seedList('Une seule', ['Du lait']);
      await call({ list: 'une seule' });
      expect(action()?.proposal.title).toBe('Une seule · 1 élément');
      expect(action()?.proposal.detail).toBe(
        'La liste « Une seule » et son seul élément seront supprimés. Cette action est définitive.',
      );
    });

    it('proposes nothing when no list carries that name, and tells the model', async () => {
      const result = await call({ list: 'Noël' });
      expect(result).toEqual({ ok: false, error: LIST_DELETE_UNKNOWN });
      expect(proposed).toEqual([]);
      expect(action()).toBeUndefined();
    });

    it('proposes nothing when several lists meet the name once the article is dropped, naming them', async () => {
      seedList('Courses', ['Du lait']);
      seedList('Les courses', ['Du pain']);
      const result = (await call({ list: 'mes courses' })) as { ok: boolean; error: string };
      expect(result.ok).toBe(false);
      expect(result.error).toContain('Several lists');
      expect(result.error).toContain('"Courses"');
      expect(result.error).toContain('"Les courses"');
      expect(proposed).toEqual([]);
      expect(action()).toBeUndefined();
    });
  });

  describe('the fixed list « À faire » (#457)', () => {
    /** The id of « À faire ». */
    function todoId(): string {
      const found = db.lists.list().find((list) => list.fixed);
      if (found === undefined) throw new Error('No fixed list.');
      return found.id;
    }

    it('is never proposed for deletion: the model reads why, in French', async () => {
      db.lists.addItems(todoId(), ['Appeler le plombier']);
      const result = await call({ list: 'a faire' });
      expect(result).toEqual({ ok: false, error: FIXED_LIST_REFUSAL });
      expect(proposed).toEqual([]);
      expect(action()).toBeUndefined();
    });

    it('is never deleted, even by a card frozen on it before it was fixed', async () => {
      const id = todoId();
      const result = await run({ list: 'À faire', target: { id, name: 'À faire', items: [] } });
      expect(result).toEqual({ ok: false, error: FIXED_LIST_REFUSAL, failure: 'changed' });
      expect(db.lists.get(id)?.list).toMatchObject({ name: 'À faire', fixed: true });
    });
  });

  describe('once confirmed', () => {
    it('removes the list it was proposed for, standing as the card showed it', async () => {
      seedList('Idées cadeaux', ['Un livre']);
      await call({ list: 'Idées cadeaux' });
      const saved = action();

      const result = await run(saved?.args);
      expect(result).toEqual({ ok: true, value: { label: 'Liste supprimée' } });
      expect(ownLists()).toEqual([]);
    });

    it('deletes a list whose items were checked since the card: ticking changes nothing', async () => {
      const id = seedList('Courses', ['Du lait', '6 œufs']);
      await call({ list: 'Courses' });
      db.lists.setItemChecked(id, db.lists.get(id)?.items[0]?.id ?? '', true);
      const saved = action();

      const result = await run(saved?.args);
      expect(result).toEqual({ ok: true, value: { label: 'Liste supprimée' } });
      expect(ownLists()).toEqual([]);
    });

    it('deletes a list whose items were unchecked since the card', async () => {
      const id = seedList('Courses', ['Du lait', '6 œufs']);
      const lait = db.lists.get(id)?.items.find(({ text }) => text === 'Du lait')?.id ?? '';
      db.lists.setItemChecked(id, lait, true);
      await call({ list: 'Courses' });
      db.lists.setItemChecked(id, lait, false);
      const saved = action();

      const result = await run(saved?.args);
      expect(result).toEqual({ ok: true, value: { label: 'Liste supprimée' } });
      expect(ownLists()).toEqual([]);
    });

    it('deletes nothing of a list renamed since the card, and says so', async () => {
      const id = seedList('Courses', ['Du lait']);
      await call({ list: 'Courses' });
      db.lists.rename(id, 'Travail');
      const saved = action();

      const result = await run(saved?.args);
      expect(result).toMatchObject({ ok: false, failure: 'changed' });
      expect(db.lists.get(id)?.list.name).toBe('Travail');
    });

    it('deletes nothing of a list an item was added to since the card, and says so', async () => {
      const id = seedList('Courses', ['Du lait']);
      await call({ list: 'Courses' });
      db.lists.addItems(id, ['Du beurre']);
      const saved = action();

      const result = await run(saved?.args);
      expect(result).toMatchObject({ ok: false, failure: 'changed' });
      expect(db.lists.get(id)?.items).toHaveLength(2);
    });

    it('deletes nothing of a list an item was removed from since the card, and says so', async () => {
      const id = seedList('Courses', ['Du lait', '6 œufs']);
      await call({ list: 'Courses' });
      db.lists.removeItem(id, db.lists.get(id)?.items[0]?.id ?? '');
      const saved = action();

      const result = await run(saved?.args);
      expect(result).toMatchObject({ ok: false, failure: 'changed' });
      expect(db.lists.get(id)?.items).toHaveLength(1);
    });

    it('deletes nothing of a list one item of which was swapped for another since the card', async () => {
      const id = seedList('Courses', ['Du lait', '6 œufs']);
      await call({ list: 'Courses' });
      db.lists.removeItem(id, db.lists.get(id)?.items[0]?.id ?? '');
      db.lists.addItems(id, ['Du beurre']);
      const saved = action();

      const result = await run(saved?.args);
      expect(result).toMatchObject({ ok: false, failure: 'changed' });
      expect(db.lists.get(id)?.items.map(({ text }) => text)).toEqual(['6 œufs', 'Du beurre']);
    });

    it('deletes a list whose items the base holds in another order than their sorted ids', async () => {
      const id = seedList('Courses');
      // Random ids: items are added one at a time until their order in the list is not the
      // sorted one, which two items already give half of the time.
      const ids = (): string[] => db.lists.get(id)?.items.map((item) => item.id) ?? [];
      for (let added = 0; added < 12 && ids().join() === [...ids()].sort().join(); added += 1) {
        db.lists.addItems(id, [`Élément ${String(added)}`]);
      }
      expect(ids().join()).not.toBe([...ids()].sort().join());
      await call({ list: 'Courses' });
      const saved = action();

      const result = await run(saved?.args);
      expect(result).toEqual({ ok: true, value: { label: 'Liste supprimée' } });
      expect(ownLists()).toEqual([]);
    });

    it('deletes nothing of the new list a deleted one gave its name back to', async () => {
      seedList('Courses', ['Du lait']);
      await call({ list: 'Courses' });
      db.lists.remove(ownLists()[0]?.id ?? '');
      const again = db.lists.create('Courses');
      const saved = action();

      const result = await run(saved?.args);
      expect(result).toMatchObject({ ok: false, failure: 'gone' });
      expect(ownLists()).toEqual([
        expect.objectContaining({ id: again.id, name: 'Courses', itemCount: 0 }) as unknown,
      ]);
    });

    it('says the list is gone when it was deleted before the confirmation', async () => {
      const id = seedList('Idées cadeaux', ['Un livre']);
      await call({ list: 'Idées cadeaux' });
      db.lists.remove(id);
      const saved = action();

      const result = await run(saved?.args);
      expect(result).toMatchObject({ ok: false, failure: 'gone' });
      expect(ownLists()).toEqual([]);
    });

    it('does nothing without an action to carry out', async () => {
      const id = seedList('Idées cadeaux');
      await call({ list: 'Idées cadeaux' });
      const saved = action();

      const result = await tool.execute(tool.parameters.parse(saved?.args), toolContext({ db }));
      expect(result).toEqual({ ok: false, error: 'Not carried out: no action to carry out.' });
      expect(db.lists.get(id)).not.toBeUndefined();
    });
  });

  it('leaves the list as it stands when the owner cancels', async () => {
    const id = seedList('Idées cadeaux', ['Un livre']);
    await call({ list: 'Idées cadeaux' });
    const saved = action();

    // A cancellation is the actions store's: the tool is never run, the list stays.
    expect(saved?.state).toBe('pending');
    expect(db.lists.get(id)).not.toBeUndefined();
  });
});
