import {
  DEFAULT_MEAL_SETTINGS,
  type MealShoppingAddResponse,
  type MealShoppingResponse,
  type MealSlot,
  type MealWeek,
  type ShoppingItemRequest,
} from '@murphy/shared';

import { ApiError, type ApiFailure } from '../../src/api/errors';
import { createMealsClient, type MealsClient } from '../../src/api/meals';
import { recipeSlot } from '../mealsFixtures';
import { recipe } from '../recipesFixtures';
import { manualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';

const CURRY = recipe(1);
const slot: MealSlot = recipeSlot(1, '2026-12-29', 'dinner', CURRY, 4);
const week: MealWeek = { start: '2026-12-28', slots: [slot] };
const shopping: MealShoppingResponse = {
  start: '2026-12-28',
  from: '2026-12-29',
  meals: 1,
  needs: [
    {
      quantity: 3,
      unit: null,
      name: 'oignons',
      aisle: 'produce',
      from: [CURRY.title],
      staple: false,
    },
  ],
};
const onions: ShoppingItemRequest = { quantity: 3, unit: null, name: 'oignons', aisle: 'produce' };
const added: MealShoppingAddResponse = {
  listId: '9b3f2c1d-4e5a-4b6c-8d7e-0f1a2b3c4d5e',
  added: 1,
  updated: 0,
};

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

function setup(respond: (call: Call) => Response): { client: MealsClient; calls: Call[] } {
  const calls: Call[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createMealsClient({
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
  name: keyof MealsClient;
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
    name: 'getWeek',
    args: ['2026-12-28'],
    method: 'GET',
    path: '/meals/week?start=2026-12-28',
    success: () => json(week),
    expected: week,
    nonConforming: () => json({ start: '2026-12-28', slots: [{ ...slot, meal: 'brunch' }] }),
  },
  {
    name: 'putSlot',
    args: ['2026-12-29', 'dinner', { recipeId: CURRY.id }],
    method: 'PUT',
    path: '/meals/slots/2026-12-29/dinner',
    body: { recipeId: CURRY.id },
    success: () => json(slot),
    expected: slot,
    nonConforming: () => json({ ...slot, text: 'Resto' }),
  },
  {
    name: 'setServings',
    args: ['2026-12-29', 'dinner', 6],
    method: 'PATCH',
    path: '/meals/slots/2026-12-29/dinner',
    body: { servings: 6 },
    success: () => json(slot),
    expected: slot,
    nonConforming: () => json({ servings: 6 }),
  },
  {
    name: 'clearSlot',
    args: ['2026-12-29', 'dinner'],
    method: 'DELETE',
    path: '/meals/slots/2026-12-29/dinner',
    success: () => new Response(null, { status: 204 }),
    expected: undefined,
    nonConforming: () => json({ cleared: true }),
  },
  {
    name: 'getSettings',
    args: [],
    method: 'GET',
    path: '/meals/settings',
    success: () => json(DEFAULT_MEAL_SETTINGS),
    expected: DEFAULT_MEAL_SETTINGS,
    nonConforming: () => json({ ...DEFAULT_MEAL_SETTINGS, defaultServings: 0 }),
  },
  {
    name: 'putSettings',
    args: [{ ...DEFAULT_MEAL_SETTINGS, defaultServings: 3 }],
    method: 'PUT',
    path: '/meals/settings',
    body: { ...DEFAULT_MEAL_SETTINGS, defaultServings: 3 },
    success: () => json({ ...DEFAULT_MEAL_SETTINGS, defaultServings: 3 }),
    expected: { ...DEFAULT_MEAL_SETTINGS, defaultServings: 3 },
    nonConforming: () => json({ defaultServings: 3 }),
  },
  {
    name: 'getShopping',
    args: ['2026-12-28', '2026-12-29'],
    method: 'GET',
    path: '/meals/shopping?start=2026-12-28&from=2026-12-29',
    success: () => json(shopping),
    expected: shopping,
    nonConforming: () => json({ ...shopping, needs: [{ name: 'oignons' }] }),
  },
  {
    name: 'addShopping',
    args: [[onions]],
    method: 'POST',
    path: '/meals/shopping',
    body: { items: [onions] },
    success: () => json(added),
    expected: added,
    nonConforming: () => json({ ...added, added: -1 }),
  },
];

describe.each(routes)('$name', (route) => {
  const call = (client: MealsClient) =>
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
      json({ error: { code: 'conflict', message: 'Ce repas a des restes.' } }, 409),
    );

    await expectFailure(call(client), {
      kind: 'server',
      status: 409,
      code: 'conflict',
      message: 'Ce repas a des restes.',
    });
  });
});

describe('getWeek', () => {
  it('sans jour, demande la semaine en cours du serveur', async () => {
    const { client, calls } = setup(() => json(week));

    await client.getWeek();

    expect(calls[0]?.url).toBe(`${BASE}/meals/week`);
  });
});

describe('withLeftovers', () => {
  it('vide une case avec ses restes quand c’est demandé', async () => {
    const { client, calls } = setup(() => new Response(null, { status: 204 }));

    await client.clearSlot('2026-12-29', 'dinner', { withLeftovers: true });

    expect(calls[0]?.url).toBe(`${BASE}/meals/slots/2026-12-29/dinner?withLeftovers=true`);
  });

  it('remplace une case et ses restes quand c’est demandé', async () => {
    const { client, calls } = setup(() => json(slot));

    await client.putSlot('2026-12-29', 'dinner', { text: 'Resto' }, { withLeftovers: true });

    expect(calls[0]?.url).toBe(`${BASE}/meals/slots/2026-12-29/dinner?withLeftovers=true`);
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ text: 'Resto' });
  });
});
