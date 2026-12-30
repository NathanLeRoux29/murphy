import type { PantryItem } from '@murphy/shared';

import { ApiError, type ApiFailure } from '../../src/api/errors';
import { createPantryClient, type PantryClient } from '../../src/api/pantry';
import { pantryItem } from '../pantryFixtures';
import { manualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';

const EGGS: PantryItem = pantryItem(1, 'Œufs', { quantity: 6 });
const ID = EGGS.id;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

interface Call {
  url: string;
  init: RequestInit;
}

function setup(respond: (call: Call) => Response): { client: PantryClient; calls: Call[] } {
  const calls: Call[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createPantryClient({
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
}

interface RouteCase {
  name: keyof PantryClient;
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
    name: 'list',
    args: [],
    method: 'GET',
    path: '/pantry',
    success: () => json({ items: [EGGS] }),
    expected: [EGGS],
    nonConforming: () => json({ items: [{ ...EGGS, place: 'cave' }] }),
  },
  {
    name: 'add',
    args: [{ name: 'Lait', quantity: 2, unit: 'l', place: 'fridge', expiresOn: null }],
    method: 'POST',
    path: '/pantry',
    body: { name: 'Lait', quantity: 2, unit: 'l', place: 'fridge', expiresOn: null },
    success: () => json({ item: EGGS, merged: true }, 201),
    expected: { item: EGGS, merged: true },
    nonConforming: () => json({ item: EGGS }, 201),
  },
  {
    name: 'update',
    args: [ID, { quantity: 5 }],
    method: 'PATCH',
    path: `/pantry/${ID}`,
    body: { quantity: 5 },
    success: () => json({ ...EGGS, quantity: 5 }),
    expected: { ...EGGS, quantity: 5 },
    nonConforming: () => json({ quantity: 5 }),
  },
  {
    name: 'remove',
    args: [ID],
    method: 'DELETE',
    path: `/pantry/${ID}`,
    success: () => new Response(null, { status: 204 }),
    expected: undefined,
    nonConforming: () => json({ removed: true }),
  },
  {
    name: 'finish',
    args: [ID, true],
    method: 'POST',
    path: `/pantry/${ID}/finish`,
    body: { restock: true },
    success: () =>
      json({ shopping: { listId: '9b3f2c1d-4e5a-4b6c-8d7e-0f1a2b3c4d5e', action: 'merged' } }),
    expected: { shopping: { listId: '9b3f2c1d-4e5a-4b6c-8d7e-0f1a2b3c4d5e', action: 'merged' } },
    nonConforming: () => json({ shopping: { action: 'merged' } }),
  },
];

describe.each(routes)('$name', (route) => {
  const call = (client: PantryClient) =>
    (client[route.name] as (...args: unknown[]) => Promise<unknown>)(...route.args);

  it(`envoie ${route.method} ${route.path} avec le code d’accès`, async () => {
    const { client, calls } = setup(() => route.success());

    await expect(call(client)).resolves.toEqual(route.expected);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(BASE + route.path);
    expect(calls[0]?.init.method).toBe(route.method);
    expect((calls[0]?.init.headers as Record<string, string>)['authorization']).toBe(
      `Bearer ${TOKEN}`,
    );
    expect(calls[0]?.init.redirect).toBe('error');
    if (route.body !== undefined) {
      expect(JSON.parse(calls[0]?.init.body as string)).toEqual(route.body);
    }
  });

  it('refuse une réponse qui ne suit pas le contrat', async () => {
    const { client } = setup(() => route.nonConforming());

    await expectFailure(call(client), { kind: 'invalid-response' });
  });

  it('garde le message du serveur', async () => {
    const { client } = setup(() =>
      json({ error: { code: 'conflict', message: 'Le placard est plein.' } }, 409),
    );

    await expectFailure(call(client), {
      kind: 'server',
      status: 409,
      code: 'conflict',
      message: 'Le placard est plein.',
    });
  });
});

describe('finish', () => {
  it('sans « à racheter », envoie restock faux', async () => {
    const { client, calls } = setup(() => json({ shopping: null }));

    await expect(client.finish(ID, false)).resolves.toEqual({ shopping: null });

    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ restock: false });
  });
});
