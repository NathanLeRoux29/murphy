import type { List, ListItem, ListSummary } from '@murphy/shared';

import { listNameKey } from '@murphy/shared';

import type { Request } from './fakeServer';

/** A UUID built from a counter, so that each fixture keeps its own. */
function id(n: number): string {
  return `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
}

/** The id of the fixture item `n`: the rows of a list carry it, not the item's text. */
export function itemId(n: number): string {
  return id(n);
}

/** A list of the fixtures; `fixed` makes it the fixed one « À faire » of the server (#457). */
export function list(
  n: number,
  name: string,
  updated = '2026-12-08T10:00:00.000Z',
  fixed = false,
): List {
  return { id: id(n), name, fixed, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: updated };
}

export function item(
  n: number,
  listId: string,
  text: string,
  checked = false,
  checkedAt: string | null = null,
  aisle: ListItem['aisle'] = null,
): ListItem {
  return { id: id(n), listId, text, checked, checkedAt, aisle };
}

/**
 * The fake server's state: the lists, and the flat table of their items. The counts and the
 * reading order (the to-do ones in order, then the checked ones, most recently checked first)
 * are computed like the real server's.
 */
export interface ListsState {
  lists: List[];
  items: ListItem[];
  nextId: number;
}

/** The next id the fake server hands out; each test starts from the same table. */
const NEXT_ID = 1000;

export function stateOf(lists: List[], items: ListItem[]): ListsState {
  return { lists, items, nextId: NEXT_ID };
}

/** The summaries, with their counts, the fixed list first, then the most recently touched first. */
function summaries(state: ListsState): ListSummary[] {
  return [...state.lists]
    .sort((a, b) => Number(b.fixed) - Number(a.fixed) || b.updatedAt.localeCompare(a.updatedAt))
    .map((list) => {
      const items = state.items.filter((item) => item.listId === list.id);
      return {
        ...list,
        todoCount: items.filter((item) => !item.checked).length,
        itemCount: items.length,
      };
    });
}

/** The detail of a list: its to-do items in order, then its checked ones, the latest first. */
function detailOf(state: ListsState, id: string): { list: List; items: ListItem[] } | null {
  const list = state.lists.find((l) => l.id === id);
  if (list === undefined) return null;
  const items = state.items.filter((item) => item.listId === id);
  return {
    list,
    items: [
      ...items.filter((i) => !i.checked),
      ...items
        .filter((i) => i.checked)
        .sort((a, b) => (b.checkedAt ?? '').localeCompare(a.checkedAt ?? '')),
    ],
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function notFound(): Response {
  return json({ error: { code: 'not_found', message: 'Liste introuvable.' } }, 404);
}

/** The fixed list refused a rename or a deletion, as the server says it. */
function fixedList(): Response {
  return json(
    {
      error: {
        code: 'conflict',
        message: 'La liste « À faire » est fixe : elle ne peut être ni renommée ni supprimée.',
      },
    },
    409,
  );
}

function itemNotFound(): Response {
  return json({ error: { code: 'not_found', message: 'Élément introuvable.' } }, 404);
}

/** A copy of `list`, touched now: the fixtures themselves are never mutated. */
function touched(id: string): List {
  const list = state.lists.find((l) => l.id === id);
  if (list === undefined) throw new Error(`Liste inconnue : ${id}`);
  return { ...list, updatedAt: new Date().toISOString() };
}

/** The texts cleaned like the server does: no length check here, the routes' bodies stay simple. */
function clean(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

let state: ListsState;

/** Answers the lists' routes like the real server, changing `state` as it goes. */
function handle(request: Request): Response {
  const { method, path, body } = request;
  if (path === '/lists' && method === 'GET') return json({ lists: summaries(state) });
  if (path === '/lists' && method === 'POST') {
    const name = clean((body as { name: string }).name);
    if (state.lists.some((l) => listNameKey(l.name) === listNameKey(name))) {
      return json({ error: { code: 'conflict', message: 'Une liste porte déjà ce nom.' } }, 409);
    }
    const created: List = {
      id: id(state.nextId),
      name,
      fixed: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    state.nextId += 1;
    state.lists.push(created);
    return json(created, 201);
  }
  const listMatch = /^\/lists\/([^/]+)$/.exec(path);
  if (listMatch !== null) {
    const id = decodeURIComponent(listMatch[1] ?? '');
    const list = state.lists.find((l) => l.id === id);
    if (list === undefined) return notFound();
    if (method === 'GET') {
      const detail = detailOf(state, id);
      return detail === null ? notFound() : json(detail);
    }
    if ((method === 'PATCH' || method === 'DELETE') && list.fixed) return fixedList();
    if (method === 'PATCH') {
      const name = clean((body as { name: string }).name);
      if (state.lists.some((l) => l.id !== id && listNameKey(l.name) === listNameKey(name))) {
        return json({ error: { code: 'conflict', message: 'Une liste porte déjà ce nom.' } }, 409);
      }
      const renamed = { ...touched(id), name };
      state.lists = state.lists.map((l) => (l.id === id ? renamed : l));
      return json(renamed);
    }
    if (method === 'DELETE') {
      state.lists = state.lists.filter((l) => l.id !== id);
      state.items = state.items.filter((i) => i.listId !== id);
      return new Response(null, { status: 204 });
    }
  }
  const itemsMatch = /^\/lists\/([^/]+)\/items$/.exec(path);
  if (itemsMatch !== null && method === 'POST') {
    const id = decodeURIComponent(itemsMatch[1] ?? '');
    if (!state.lists.some((l) => l.id === id)) return notFound();
    const texts = (body as { items: string[] }).items.map(clean);
    const added = texts.map((text) => item(state.nextId++, id, text));
    state.nextId += added.length;
    state.items = [...state.items, ...added];
    state.lists = state.lists.map((l) => (l.id === id ? touched(id) : l));
    return json({ items: added }, 201);
  }
  const checkedMatch = /^\/lists\/([^/]+)\/checked$/.exec(path);
  if (checkedMatch !== null && method === 'DELETE') {
    const id = decodeURIComponent(checkedMatch[1] ?? '');
    if (!state.lists.some((l) => l.id === id)) return notFound();
    state.items = state.items.filter((i) => !(i.listId === id && i.checked));
    state.lists = state.lists.map((l) => (l.id === id ? touched(id) : l));
    return new Response(null, { status: 204 });
  }
  const itemMatch = /^\/lists\/([^/]+)\/items\/([^/]+)(\/checked)?$/.exec(path);
  if (itemMatch !== null) {
    const listId = decodeURIComponent(itemMatch[1] ?? '');
    const itemId = decodeURIComponent(itemMatch[2] ?? '');
    const target = state.items.find((i) => i.listId === listId && i.id === itemId);
    if (target === undefined) return itemNotFound();
    if (itemMatch[3] === '/checked') {
      const checked = (body as { checked: boolean }).checked;
      if (checked !== target.checked) {
        const updated: ListItem = {
          ...target,
          checked,
          checkedAt: checked ? new Date().toISOString() : null,
        };
        state.items = state.items.map((i) => (i === target ? updated : i));
        state.lists = state.lists.map((l) => (l.id === listId ? touched(listId) : l));
        return json(updated);
      }
      return json(target);
    }
    if (method === 'PATCH') {
      const { text, aisle } = body as { text?: string; aisle?: ListItem['aisle'] };
      const changed: ListItem = {
        ...target,
        ...(text !== undefined && { text: clean(text) }),
        ...(aisle !== undefined && { aisle }),
      };
      state.items = state.items.map((i) => (i === target ? changed : i));
      state.lists = state.lists.map((l) => (l.id === listId ? touched(listId) : l));
      return json(changed);
    }
    if (method === 'DELETE') {
      state.items = state.items.filter((i) => i !== target);
      state.lists = state.lists.map((l) => (l.id === listId ? touched(listId) : l));
      return new Response(null, { status: 204 });
    }
  }
  throw new Error(`Requête inattendue : ${method} ${path}`);
}

/**
 * Serves the lists' routes from `state`, which the tests may then change; `override` answers
 * first (a failure, say), `undefined` falls back to the fake.
 */
export function listsServer(
  serve: (handler: (request: Request) => Response | Promise<Response>) => unknown,
  initialState: ListsState,
  override?: (request: Request) => Response | Promise<Response> | undefined,
): { requests: Request[]; state: ListsState } {
  state = initialState;
  const requests = serve((request) => {
    const answer = override?.(request);
    if (answer !== undefined) return answer;
    return handle(request);
  }) as Request[];
  return { requests, state };
}
