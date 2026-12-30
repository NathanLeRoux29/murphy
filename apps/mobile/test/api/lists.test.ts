import type { List, ListDetailResponse, ListItem, ListSummary } from '@murphy/shared';

import { ApiError, type ApiFailure } from '../../src/api/errors';
import { attemptListChange, createListsClient, type ListsClient } from '../../src/api/lists';
import { manualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';
const LIST_ID = '5b1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b';
const ITEM_ID = '3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b';
const OTHER_ITEM_ID = '7b6a5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d';

const list: List = {
  id: LIST_ID,
  name: 'Courses',
  fixed: false,
  createdAt: '2026-12-08T10:00:00.000Z',
  updatedAt: '2026-12-08T10:00:00.000Z',
};
const summary: ListSummary = { ...list, todoCount: 2, itemCount: 4 };
const toDoItem: ListItem = {
  id: ITEM_ID,
  listId: LIST_ID,
  text: 'Lait',
  checked: false,
  checkedAt: null,
  aisle: null,
};
const checkedItem: ListItem = {
  id: OTHER_ITEM_ID,
  listId: LIST_ID,
  text: 'Café',
  checked: true,
  checkedAt: '2026-12-08T11:00:00.000Z',
  aisle: null,
};
const detail: ListDetailResponse = { list, items: [toDoItem, checkedItem] };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function envelope(status: number, code: string, text: string): Response {
  return json({ error: { code, message: text } }, status);
}

interface Call {
  url: string;
  init: RequestInit;
}

function setup(respond: (call: Call) => Response): { client: ListsClient; calls: Call[] } {
  const calls: Call[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createListsClient({
    getSettings: () => ({ serverUrl: BASE, accessToken: TOKEN }),
    fetch: fakeFetch,
    timers: manualTimers(),
  });
  return { client, calls };
}

async function expectFailure(promise: Promise<unknown>, failure: ApiFailure): Promise<void> {
  const error: unknown = await promise.then(
    () => {
      throw new Error('la promesse aurait dû échouer');
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).failure).toEqual(failure);
  expect(String(error)).not.toContain(TOKEN);
}

interface RouteCase {
  name: keyof ListsClient;
  args: unknown[];
  method: string;
  path: string;
  body?: unknown;
  success: () => Response;
  expected: unknown;
  nonConforming: () => Response;
}

const routes: RouteCase[] = [
  {
    name: 'listLists',
    args: [],
    method: 'GET',
    path: '/lists',
    success: () => json({ lists: [summary] }),
    expected: [summary],
    nonConforming: () => json({ lists: [{ ...summary, todoCount: 'beaucoup' }] }),
  },
  {
    name: 'getList',
    args: [LIST_ID],
    method: 'GET',
    path: `/lists/${LIST_ID}`,
    success: () => json(detail),
    expected: detail,
    nonConforming: () => json({ list }),
  },
  {
    name: 'createList',
    args: ['Courses'],
    method: 'POST',
    path: '/lists',
    body: { name: 'Courses' },
    success: () => json(list, 201),
    expected: list,
    nonConforming: () => json({ list }),
  },
  {
    name: 'renameList',
    args: [LIST_ID, 'Épicerie'],
    method: 'PATCH',
    path: `/lists/${LIST_ID}`,
    body: { name: 'Épicerie' },
    success: () => json({ ...list, name: 'Épicerie' }),
    expected: { ...list, name: 'Épicerie' },
    nonConforming: () => json({ name: 'Épicerie' }),
  },
  {
    name: 'deleteList',
    args: [LIST_ID],
    method: 'DELETE',
    path: `/lists/${LIST_ID}`,
    success: () => new Response(null, { status: 204 }),
    expected: undefined,
    nonConforming: () => json({ deleted: true }),
  },
  {
    name: 'addItems',
    args: [LIST_ID, ['Lait', 'Pain']],
    method: 'POST',
    path: `/lists/${LIST_ID}/items`,
    body: { items: ['Lait', 'Pain'] },
    success: () => json({ items: [toDoItem] }, 201),
    expected: [toDoItem],
    nonConforming: () => json(toDoItem),
  },
  {
    name: 'setItemText',
    args: [LIST_ID, ITEM_ID, 'Lait demi-écrémé'],
    method: 'PATCH',
    path: `/lists/${LIST_ID}/items/${ITEM_ID}`,
    body: { text: 'Lait demi-écrémé' },
    success: () => json({ ...toDoItem, text: 'Lait demi-écrémé' }),
    expected: { ...toDoItem, text: 'Lait demi-écrémé' },
    nonConforming: () => json({ text: 'Lait demi-écrémé' }),
  },
  {
    name: 'updateItem',
    args: [LIST_ID, ITEM_ID, { text: 'Bananes', aisle: 'produce' }],
    method: 'PATCH',
    path: `/lists/${LIST_ID}/items/${ITEM_ID}`,
    body: { text: 'Bananes', aisle: 'produce' },
    success: () => json({ ...toDoItem, text: 'Bananes', aisle: 'produce' }),
    expected: { ...toDoItem, text: 'Bananes', aisle: 'produce' },
    nonConforming: () => json({ ...toDoItem, aisle: 'garage' }),
  },
  {
    name: 'setItemChecked',
    args: [LIST_ID, ITEM_ID, true],
    method: 'PATCH',
    path: `/lists/${LIST_ID}/items/${ITEM_ID}/checked`,
    body: { checked: true },
    success: () => json(checkedItem),
    expected: checkedItem,
    nonConforming: () => json({ checked: true }),
  },
  {
    name: 'deleteItem',
    args: [LIST_ID, ITEM_ID],
    method: 'DELETE',
    path: `/lists/${LIST_ID}/items/${ITEM_ID}`,
    success: () => new Response(null, { status: 204 }),
    expected: undefined,
    nonConforming: () => json({ deleted: true }),
  },
  {
    name: 'clearChecked',
    args: [LIST_ID],
    method: 'DELETE',
    path: `/lists/${LIST_ID}/checked`,
    success: () => new Response(null, { status: 204 }),
    expected: undefined,
    nonConforming: () => json({ cleared: true }),
  },
];

describe.each(routes)('$name', (route) => {
  it(`envoie ${route.method} ${route.path} avec le code d’accès`, async () => {
    const { client, calls } = setup(() => route.success());

    await expect(
      (client[route.name] as (...args: unknown[]) => Promise<unknown>)(...route.args),
    ).resolves.toEqual(route.expected);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(BASE + route.path);
    expect(calls[0]?.init.method).toBe(route.method);
    expect(calls[0]?.init.redirect).toBe('error');
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    if (route.body === undefined) {
      expect(calls[0]?.init.body).toBeUndefined();
    } else {
      expect(JSON.parse(calls[0]?.init.body as string)).toEqual(route.body);
    }
  });

  it('lit la réponse du serveur, et refuse une réponse non conforme', async () => {
    const call = (client: ListsClient) =>
      (client[route.name] as (...args: unknown[]) => Promise<unknown>)(...route.args);

    const { client } = setup(() => route.success());
    await expect(call(client)).resolves.toEqual(route.expected);

    const { client: other } = setup(route.nonConforming);
    await expectFailure(call(other), { kind: 'invalid-response' });
  });

  it('rend l’échec du serveur avec son message français', async () => {
    const { client } = setup(() => envelope(409, 'conflict', 'Une liste porte déjà ce nom.'));
    await expectFailure(
      (client[route.name] as (...args: unknown[]) => Promise<unknown>)(...route.args),
      { kind: 'server', status: 409, code: 'conflict', message: 'Une liste porte déjà ce nom.' },
    );
  });

  it('rend le serveur injoignable', async () => {
    const { client } = setup(() => {
      throw new Error('coupé');
    });
    await expectFailure(
      (client[route.name] as (...args: unknown[]) => Promise<unknown>)(...route.args),
      { kind: 'offline' },
    );
  });
});

describe('attemptListChange', () => {
  it('rend ok avec la réponse du serveur quand il a accepté', async () => {
    await expect(attemptListChange(() => Promise.resolve('la liste'))).resolves.toEqual({
      ok: true,
      value: 'la liste',
    });
  });

  it('rend le message français de l’échec, serveur ou réseau', async () => {
    const server = await attemptListChange(() =>
      Promise.reject(
        new ApiError({
          kind: 'server',
          status: 409,
          code: 'conflict',
          message: 'Une liste porte déjà ce nom.',
        }),
      ),
    );
    expect(server).toEqual({
      ok: false,
      message: 'Une liste porte déjà ce nom.',
      failure: {
        kind: 'server',
        status: 409,
        code: 'conflict',
        message: 'Une liste porte déjà ce nom.',
      },
    });

    const offline = await attemptListChange(() => Promise.reject(new Error('coupé')));
    expect(offline).toEqual({
      ok: false,
      message: 'Murphy fait dodo : impossible de joindre le serveur.',
      failure: { kind: 'offline' },
    });
  });
});
