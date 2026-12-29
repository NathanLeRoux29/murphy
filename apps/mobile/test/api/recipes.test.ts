import type { Recipe, RecipeContent, RecipeSummary } from '@murphy/shared';

import { ApiError, type ApiFailure } from '../../src/api/errors';
import { recipePhotoSource } from '../../src/api/photos';
import { createRecipesClient, type RecipesClient } from '../../src/api/recipes';
import { manualTimers, type ManualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';
const RECIPE_ID = '5b1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b';

const content: RecipeContent = {
  title: 'Crêpes',
  servings: 4,
  prepMinutes: 10,
  cookMinutes: 20,
  category: 'dessert',
  ingredients: [{ quantity: 250, unit: 'g', name: 'farine', detail: null }],
  steps: [{ text: 'Mélanger.', durationSeconds: null }],
};
const recipe: Recipe = {
  id: RECIPE_ID,
  ...content,
  source: { kind: 'manual' },
  hasPhoto: false,
  rating: null,
  again: false,
  note: null,
  createdAt: '2026-12-29T10:00:00.000Z',
  updatedAt: '2026-12-29T10:00:00.000Z',
  cookedAt: null,
};
const summary: RecipeSummary = {
  id: RECIPE_ID,
  title: 'Crêpes',
  prepMinutes: 10,
  cookMinutes: 20,
  servings: 4,
  category: 'dessert',
  rating: null,
  again: false,
  hasPhoto: false,
};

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

function setup(respond: (call: Call) => Response | Promise<Response>): {
  client: RecipesClient;
  calls: Call[];
  timers: ManualTimers;
} {
  const calls: Call[] = [];
  const timers = manualTimers();
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createRecipesClient({
    getSettings: () => ({ serverUrl: BASE, accessToken: TOKEN }),
    fetch: fakeFetch,
    timers,
  });
  return { client, calls, timers };
}

/** A server that never answers: the request ends only when the client gives up. */
function hangUntilAborted({ init }: Call): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => {
      reject(init.signal?.reason as Error);
    });
  });
}

async function isSettled(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  return settled;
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

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

interface RouteCase {
  name: keyof RecipesClient;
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
    name: 'listRecipes',
    args: [{}],
    method: 'GET',
    path: '/recipes',
    success: () => json({ recipes: [summary] }),
    expected: [summary],
    nonConforming: () => json({ recipes: [{ ...summary, servings: 'quatre' }] }),
  },
  {
    name: 'countRecipes',
    args: [],
    method: 'GET',
    path: '/recipes/count',
    success: () => json({ count: 12 }),
    expected: 12,
    nonConforming: () => json({ count: -1 }),
  },
  {
    name: 'getRecipe',
    args: [RECIPE_ID],
    method: 'GET',
    path: `/recipes/${RECIPE_ID}`,
    success: () => json(recipe),
    expected: recipe,
    nonConforming: () => json({ ...recipe, steps: 'aucune' }),
  },
  {
    name: 'createRecipe',
    args: [content],
    method: 'POST',
    path: '/recipes',
    body: content,
    success: () => json(recipe, 201),
    expected: recipe,
    nonConforming: () => json({ id: RECIPE_ID }, 201),
  },
  {
    name: 'updateRecipe',
    args: [RECIPE_ID, content],
    method: 'PUT',
    path: `/recipes/${RECIPE_ID}`,
    body: content,
    success: () => json(recipe),
    expected: recipe,
    nonConforming: () => json({ id: RECIPE_ID }),
  },
  {
    name: 'markRecipe',
    args: [RECIPE_ID, { rating: 4 }],
    method: 'PUT',
    path: `/recipes/${RECIPE_ID}`,
    body: { rating: 4 },
    success: () => json({ ...recipe, rating: 4 }),
    expected: { ...recipe, rating: 4 },
    nonConforming: () => json({ rating: 4 }),
  },
  {
    name: 'deleteRecipe',
    args: [RECIPE_ID],
    method: 'DELETE',
    path: `/recipes/${RECIPE_ID}`,
    success: () => new Response(null, { status: 204 }),
    expected: undefined,
    nonConforming: () => json({ deleted: true }),
  },
  {
    name: 'markCooked',
    args: [RECIPE_ID],
    method: 'POST',
    path: `/recipes/${RECIPE_ID}/cooked`,
    success: () => json({ ...recipe, cookedAt: '2026-12-29T19:00:00.000Z' }),
    expected: { ...recipe, cookedAt: '2026-12-29T19:00:00.000Z' },
    nonConforming: () => json({ cooked: true }),
  },
  {
    name: 'setRecipePhoto',
    args: [RECIPE_ID, JPEG],
    method: 'PUT',
    path: `/recipes/${RECIPE_ID}/photo`,
    success: () => json({ ...recipe, hasPhoto: true }),
    expected: { ...recipe, hasPhoto: true },
    nonConforming: () => json({ hasPhoto: true }),
  },
  {
    name: 'removeRecipePhoto',
    args: [RECIPE_ID],
    method: 'DELETE',
    path: `/recipes/${RECIPE_ID}/photo`,
    success: () => new Response(null, { status: 204 }),
    expected: undefined,
    nonConforming: () => json({ removed: true }),
  },
];

describe.each(routes)('$name', (route) => {
  const call = (client: RecipesClient) =>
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
    const { client } = setup(() => envelope(404, 'not_found', 'Recette introuvable.'));

    await expectFailure(call(client), {
      kind: 'server',
      status: 404,
      code: 'not_found',
      message: 'Recette introuvable.',
    });
  });
});

describe('listRecipes', () => {
  it('envoie la recherche et les filtres combinés', async () => {
    const { client, calls } = setup(() => json({ recipes: [] }));

    await client.listRecipes({
      query: 'lait de coco & riz',
      category: 'main',
      favorites: true,
      again: true,
      maxMinutes: 30,
    });

    expect(calls[0]?.url).toBe(
      `${BASE}/recipes?query=lait%20de%20coco%20%26%20riz&category=main&favorites=true&again=true&maxMinutes=30`,
    );
  });

  it('laisse de côté les filtres éteints et une recherche vide', async () => {
    const { client, calls } = setup(() => json({ recipes: [] }));

    await client.listRecipes({ query: '   ', favorites: false, again: false });

    expect(calls[0]?.url).toBe(`${BASE}/recipes`);
  });
});

describe('setRecipePhoto', () => {
  it('envoie le JPEG tel quel', async () => {
    const { client, calls } = setup(() => json({ ...recipe, hasPhoto: true }));

    await client.setRecipePhoto(RECIPE_ID, JPEG);

    expect((calls[0]?.init.headers as Record<string, string>)['content-type']).toBe('image/jpeg');
    expect(calls[0]?.init.body).toBe(JPEG);
  });

  it('laisse une minute à l’envoi de la photo, contre 15 s aux autres requêtes', async () => {
    const { client, calls, timers } = setup(hangUntilAborted);

    const promise = client.setRecipePhoto(RECIPE_ID, JPEG);
    await Promise.resolve();
    timers.advance(59_999);

    expect(await isSettled(promise)).toBe(false);
    expect(calls[0]?.init.signal?.aborted).toBe(false);

    timers.advance(1);

    await expectFailure(promise, { kind: 'offline' });
    expect(calls[0]?.init.signal?.aborted).toBe(true);
  });
});

describe('statut de succès inattendu', () => {
  it('refuse une recette créée qui revient en 200 au lieu de 201', async () => {
    const { client } = setup(() => json(recipe, 200));

    await expectFailure(client.createRecipe(content), { kind: 'invalid-response' });
  });

  it('refuse une suppression qui revient en 200 au lieu de 204', async () => {
    const { client } = setup(() => json(recipe, 200));

    await expectFailure(client.deleteRecipe(RECIPE_ID), { kind: 'invalid-response' });
  });
});

describe('recipePhotoSource', () => {
  it('charge la photo du plat avec le code d’accès dans l’en-tête, et sa version dans l’adresse', () => {
    expect(
      recipePhotoSource({ serverUrl: BASE, accessToken: TOKEN }, RECIPE_ID, recipe.updatedAt),
    ).toEqual({
      uri: `${BASE}/recipes/${RECIPE_ID}/photo?v=${encodeURIComponent(recipe.updatedAt)}`,
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
  });
});
