import fs from 'node:fs';
import {
  apiErrorSchema,
  MAX_RECIPE_PHOTO_BYTES,
  MAX_RECIPES,
  recipeCountResponseSchema,
  recipeListResponseSchema,
  recipeSchema,
  type RecipeContent,
} from '@murphy/shared';
import { describe, expect, it, vi } from 'vitest';
import { buildTestApp, type TestApp } from '../../test/helpers.js';
import {
  buildJpeg,
  EXIF_WITH_GPS,
  FAKE_GPS,
  JFIF,
  jpegOfSize,
  plainJpeg,
} from '../../test/jpeg.js';

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

const RECIPE_NOT_FOUND = 'Recette introuvable.';
const INVALID_RECIPE_ID = 'Identifiant de recette invalide.';
const INVALID_TITLE = 'Le titre doit contenir entre 1 et 120 caractères.';
const INVALID_SERVINGS = 'Le nombre de parts doit être un entier de 1 à 50.';
const INVALID_RATING = 'Les étoiles vont de 1 à 5, ou null.';
const INVALID_RECIPE = 'Recette invalide.';
const INVALID_FILTERS =
  'Filtres invalides : une recherche de 120 caractères au plus, un type de plat connu, true ou false pour les favoris et « à refaire », et un temps en minutes entières.';
const RECIPES_FULL = "Le carnet est plein (500 recettes) : supprime d'abord une recette.";
const INVALID_PHOTO = 'La photo doit être une image JPEG, PNG ou WebP.';
const PHOTO_TOO_LARGE = 'La photo dépasse 5 Mo.';
const NOT_AN_IMAGE = 'La photo doit être envoyée en image/jpeg, image/png ou image/webp.';
const DISK_FULL = "Le disque du serveur est plein : la photo n'a pas pu être enregistrée.";
const PHOTO_TOO_WIDE = 'La photo dépasse 4096 px de côté.';

const JPEG = plainJpeg();
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF', 'latin1'),
  Buffer.from([4, 0, 0, 0]),
  Buffer.from('WEBPVP8 ', 'latin1'),
]);

const CONTENT: RecipeContent = {
  title: 'Curry de lentilles',
  servings: 4,
  prepMinutes: 15,
  cookMinutes: 25,
  category: 'main',
  ingredients: [
    { quantity: 200, unit: 'g', name: 'lentilles corail', detail: null },
    { quantity: 40, unit: 'cl', name: 'lait de coco', detail: null },
  ],
  steps: [
    { text: 'Rincer les lentilles.', durationSeconds: null },
    { text: 'Cuire 20 min.', durationSeconds: 1200 },
  ],
};

function expectError(body: unknown, code: string, message: string): void {
  expect(apiErrorSchema.parse(body).error).toEqual({ code, message });
}

function filesIn(dir: string): string[] {
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
}

function request(
  test: TestApp,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: unknown,
) {
  return test.app.inject({
    method,
    url,
    headers: test.authHeaders,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

async function created(test: TestApp, content: Partial<RecipeContent> = {}) {
  const response = await request(test, 'POST', '/recipes', { ...CONTENT, ...content });
  expect(response.statusCode).toBe(201);
  return recipeSchema.parse(response.json());
}

function uploadPhoto(test: TestApp, id: string, body: Buffer | string, contentType: string) {
  return test.app.inject({
    method: 'PUT',
    url: `/recipes/${id}/photo`,
    headers: { ...test.authHeaders, 'content-type': contentType },
    payload: body,
  });
}

describe('recipe routes', () => {
  it('rejects every route without the access code', async () => {
    const { app } = await buildTestApp();
    const routes = [
      ['GET', '/recipes'],
      ['GET', '/recipes/count'],
      ['POST', '/recipes'],
      ['GET', `/recipes/${UNKNOWN_ID}`],
      ['PUT', `/recipes/${UNKNOWN_ID}`],
      ['DELETE', `/recipes/${UNKNOWN_ID}`],
      ['POST', `/recipes/${UNKNOWN_ID}/cooked`],
      ['PUT', `/recipes/${UNKNOWN_ID}/photo`],
      ['DELETE', `/recipes/${UNKNOWN_ID}/photo`],
      ['GET', `/recipes/${UNKNOWN_ID}/photo`],
    ] as const;
    for (const [method, url] of routes) {
      const response = await app.inject({ method, url });
      expect(response.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  describe('POST /recipes', () => {
    it('creates a recipe written by hand', async () => {
      const test = await buildTestApp();
      const recipe = await created(test);
      expect(recipe).toMatchObject({
        ...CONTENT,
        source: { kind: 'manual' },
        hasPhoto: false,
        rating: null,
        again: false,
        note: null,
        cookedAt: null,
      });
      expect(test.db.recipes.get(recipe.id)).toEqual(recipe);
    });

    it('always keeps it as written by hand, whatever source the body claims', async () => {
      const test = await buildTestApp();
      const response = await request(test, 'POST', '/recipes', {
        ...CONTENT,
        source: { kind: 'link', url: 'https://cuisine.example/', site: 'cuisine.example' },
      });
      expect(recipeSchema.parse(response.json()).source).toEqual({ kind: 'manual' });
    });

    it.each([
      ['an empty title', { title: ' ' }, INVALID_TITLE],
      ['0 servings', { servings: 0 }, INVALID_SERVINGS],
    ])('refuses %s, in French', async (_label, change, message) => {
      const test = await buildTestApp();
      const response = await request(test, 'POST', '/recipes', { ...CONTENT, ...change });
      expect(response.statusCode).toBe(400);
      expectError(response.json(), 'invalid_request', message);
      expect(test.db.recipes.count()).toBe(0);
    });

    it('refuses no body', async () => {
      const test = await buildTestApp();
      const response = await request(test, 'POST', '/recipes');
      expect(response.statusCode).toBe(400);
      expectError(response.json(), 'invalid_request', INVALID_RECIPE);
    });

    it(`refuses a recipe beyond ${String(MAX_RECIPES)}`, async () => {
      const test = await buildTestApp();
      for (let index = 0; index < MAX_RECIPES; index++) {
        test.db.recipes.create(CONTENT, { kind: 'manual' });
      }
      const response = await request(test, 'POST', '/recipes', CONTENT);
      expect(response.statusCode).toBe(409);
      expectError(response.json(), 'conflict', RECIPES_FULL);
    });
  });

  describe('GET /recipes and /recipes/count', () => {
    it('lists the summaries, the most recently cooked or added first, and counts them', async () => {
      const test = await buildTestApp();
      const first = await created(test, { title: 'Premier' });
      await created(test, { title: 'Deuxième' });
      await request(test, 'POST', `/recipes/${first.id}/cooked`);
      const response = await request(test, 'GET', '/recipes');
      expect(response.statusCode).toBe(200);
      const { recipes } = recipeListResponseSchema.parse(response.json());
      expect(recipes.map(({ title }) => title)).toEqual(['Premier', 'Deuxième']);
      expect(Object.keys(response.json<{ recipes: object[] }>().recipes[0] ?? {}).sort()).toEqual(
        [
          'again',
          'category',
          'cookMinutes',
          'hasPhoto',
          'id',
          'prepMinutes',
          'rating',
          'servings',
          'title',
        ].sort(),
      );
      const count = await request(test, 'GET', '/recipes/count');
      expect(recipeCountResponseSchema.parse(count.json())).toEqual({ count: 2 });
    });

    it('applies the search and the filters of the query string', async () => {
      const test = await buildTestApp();
      const curry = await created(test, { title: 'Curry' });
      await created(test, { title: 'Tarte', category: 'dessert' });
      await request(test, 'PUT', `/recipes/${curry.id}`, { rating: 5, again: true });
      const titles = async (query: string) =>
        recipeListResponseSchema
          .parse((await request(test, 'GET', `/recipes?${query}`)).json())
          .recipes.map(({ title }) => title);
      expect(await titles('query=COCO')).toEqual(['Tarte', 'Curry']);
      expect(await titles('query=tarte')).toEqual(['Tarte']);
      expect(await titles('category=dessert')).toEqual(['Tarte']);
      expect(await titles('favorites=true')).toEqual(['Curry']);
      expect(await titles('again=true')).toEqual(['Curry']);
      expect(await titles('maxMinutes=30')).toEqual([]);
      expect(await titles('maxMinutes=40&favorites=true&query=cur')).toEqual(['Curry']);
    });

    it.each(['favorites=yes', 'maxMinutes=0', 'category=soup', `query=${'x'.repeat(121)}`])(
      'refuses %s, in French',
      async (query) => {
        const test = await buildTestApp();
        const response = await request(test, 'GET', `/recipes?${query}`);
        expect(response.statusCode).toBe(400);
        expectError(response.json(), 'invalid_request', INVALID_FILTERS);
      },
    );
  });

  describe('GET /recipes/:id', () => {
    it('reads a recipe whole', async () => {
      const test = await buildTestApp();
      const recipe = await created(test);
      const response = await request(test, 'GET', `/recipes/${recipe.id}`);
      expect(response.statusCode).toBe(200);
      expect(recipeSchema.parse(response.json())).toEqual(recipe);
    });

    it('answers 404 for an unknown recipe and 400 for an invalid id', async () => {
      const test = await buildTestApp();
      const unknown = await request(test, 'GET', `/recipes/${UNKNOWN_ID}`);
      expect(unknown.statusCode).toBe(404);
      expectError(unknown.json(), 'not_found', RECIPE_NOT_FOUND);
      const invalid = await request(test, 'GET', '/recipes/abc');
      expect(invalid.statusCode).toBe(400);
      expectError(invalid.json(), 'invalid_request', INVALID_RECIPE_ID);
    });
  });

  describe('PUT /recipes/:id', () => {
    it('writes the whole recipe again', async () => {
      const test = await buildTestApp();
      const recipe = await created(test);
      const changed = {
        ...CONTENT,
        title: 'Dal',
        steps: [{ text: 'Mijoter.', durationSeconds: null }],
      };
      const response = await request(test, 'PUT', `/recipes/${recipe.id}`, changed);
      expect(response.statusCode).toBe(200);
      expect(recipeSchema.parse(response.json())).toMatchObject(changed);
    });

    it('changes only the stars, « à refaire » or the note', async () => {
      const test = await buildTestApp();
      const recipe = await created(test);
      const response = await request(test, 'PUT', `/recipes/${recipe.id}`, {
        rating: 4,
        note: 'Moins de sel.',
      });
      expect(response.statusCode).toBe(200);
      expect(recipeSchema.parse(response.json())).toMatchObject({
        ...CONTENT,
        rating: 4,
        again: false,
        note: 'Moins de sel.',
      });
    });

    it.each([
      ['a rating of 6', { rating: 6 }, INVALID_RATING],
      ['a whole recipe with an empty title', { ...CONTENT, title: '' }, INVALID_TITLE],
      ['a part of the recipe', { title: 'Dal' }, INVALID_SERVINGS],
      ['an empty body', {}, INVALID_RECIPE],
      ['a whole recipe with marks mixed in', { ...CONTENT, rating: 4 }, INVALID_RECIPE],
    ])('refuses %s, in French', async (_label, body, message) => {
      const test = await buildTestApp();
      const recipe = await created(test);
      const response = await request(test, 'PUT', `/recipes/${recipe.id}`, body);
      expect(response.statusCode).toBe(400);
      expectError(response.json(), 'invalid_request', message);
      expect(test.db.recipes.get(recipe.id)).toEqual(recipe);
    });

    it('answers 404 for an unknown recipe', async () => {
      const test = await buildTestApp();
      const response = await request(test, 'PUT', `/recipes/${UNKNOWN_ID}`, { again: true });
      expect(response.statusCode).toBe(404);
      expectError(response.json(), 'not_found', RECIPE_NOT_FOUND);
    });
  });

  describe('DELETE /recipes/:id', () => {
    it('removes the recipe and the file of its photo', async () => {
      const test = await buildTestApp();
      const recipe = await created(test);
      await uploadPhoto(test, recipe.id, JPEG, 'image/jpeg');
      expect(filesIn(test.recipePhotosDir)).toHaveLength(1);
      const response = await request(test, 'DELETE', `/recipes/${recipe.id}`);
      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');
      expect(test.db.recipes.get(recipe.id)).toBeUndefined();
      expect(filesIn(test.recipePhotosDir)).toEqual([]);
    });

    it('answers 404 for an unknown recipe', async () => {
      const test = await buildTestApp();
      const response = await request(test, 'DELETE', `/recipes/${UNKNOWN_ID}`);
      expect(response.statusCode).toBe(404);
      expectError(response.json(), 'not_found', RECIPE_NOT_FOUND);
    });
  });

  describe('POST /recipes/:id/cooked', () => {
    it('notes the recipe cooked now', async () => {
      const test = await buildTestApp();
      const recipe = await created(test);
      const response = await request(test, 'POST', `/recipes/${recipe.id}/cooked`);
      expect(response.statusCode).toBe(200);
      expect(recipeSchema.parse(response.json()).cookedAt).not.toBeNull();
    });

    it('answers 404 for an unknown recipe', async () => {
      const test = await buildTestApp();
      const response = await request(test, 'POST', `/recipes/${UNKNOWN_ID}/cooked`);
      expect(response.statusCode).toBe(404);
      expectError(response.json(), 'not_found', RECIPE_NOT_FOUND);
    });
  });

  describe('the photo of the dish', () => {
    it('serves the photos of the dishes it is given, the ones the tools keep, prepared at start', async () => {
      const start = vi.fn(() => Promise.resolve());
      const test = await buildTestApp({
        recipePhotos: {
          start,
          save: () => Promise.reject(new Error('not here')),
          read: () => Promise.resolve({ data: PNG, type: 'image/png', tag: '"partagee"' }),
          clear: () => Promise.resolve(),
          removeRecipe: () => Promise.resolve(false),
        },
      });
      await test.app.ready();
      expect(start).toHaveBeenCalledOnce();
      const recipe = await created(test);
      const response = await test.app.inject({
        method: 'GET',
        url: `/recipes/${recipe.id}/photo`,
        headers: test.authHeaders,
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers.etag).toBe('"partagee"');
    });

    it.each([
      ['a JPEG', JPEG, 'image/jpeg'],
      ['a PNG', PNG, 'image/png'],
      ['a WebP', WEBP, 'image/webp'],
    ])('keeps %s and serves it with its type, its tag and nosniff', async (_label, body, type) => {
      const test = await buildTestApp();
      const recipe = await created(test);
      const put = await uploadPhoto(test, recipe.id, body, type);
      expect(put.statusCode).toBe(200);
      expect(recipeSchema.parse(put.json()).hasPhoto).toBe(true);
      const got = await request(test, 'GET', `/recipes/${recipe.id}/photo`);
      expect(got.statusCode).toBe(200);
      expect(got.rawPayload).toEqual(body);
      expect(got.headers['content-type']).toBe(type);
      expect(got.headers['x-content-type-options']).toBe('nosniff');
      expect(got.headers['cache-control']).toBe('private, no-cache');
      expect(got.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
      expect(got.headers.etag).toMatch(/^"[0-9a-f-]{36}"$/u);
    });

    it('keeps a JPEG without its metadata (the GPS position first)', async () => {
      const test = await buildTestApp();
      const recipe = await created(test);
      const put = await uploadPhoto(
        test,
        recipe.id,
        buildJpeg({ before: [JFIF, EXIF_WITH_GPS] }),
        'image/jpeg',
      );
      expect(put.statusCode).toBe(200);
      const got = await request(test, 'GET', `/recipes/${recipe.id}/photo`);
      expect(got.rawPayload.includes(Buffer.from(FAKE_GPS))).toBe(false);
      for (const name of filesIn(test.recipePhotosDir)) {
        const file = fs.readFileSync(`${test.recipePhotosDir}/${name}`);
        expect(file.includes(Buffer.from(FAKE_GPS))).toBe(false);
      }
    });

    it('refuses a JPEG beyond 4096 px of side, nothing kept', async () => {
      const test = await buildTestApp();
      const recipe = await created(test);
      const response = await uploadPhoto(test, recipe.id, plainJpeg(4097, 8), 'image/jpeg');
      expect(response.statusCode).toBe(400);
      expectError(response.json(), 'invalid_request', PHOTO_TOO_WIDE);
      expect(filesIn(test.recipePhotosDir)).toEqual([]);
    });

    it('believes the bytes, never the type the client says', async () => {
      const test = await buildTestApp();
      const recipe = await created(test);
      await uploadPhoto(test, recipe.id, PNG, 'image/jpeg');
      const got = await request(test, 'GET', `/recipes/${recipe.id}/photo`);
      expect(got.headers['content-type']).toBe('image/png');
    });

    it('answers 304 to the tag it already gave, and a new tag for a new photo', async () => {
      const test = await buildTestApp();
      const recipe = await created(test);
      await uploadPhoto(test, recipe.id, JPEG, 'image/jpeg');
      const first = await request(test, 'GET', `/recipes/${recipe.id}/photo`);
      const tag = String(first.headers.etag);
      const again = await test.app.inject({
        method: 'GET',
        url: `/recipes/${recipe.id}/photo`,
        headers: { ...test.authHeaders, 'if-none-match': tag },
      });
      expect(again.statusCode).toBe(304);
      expect(again.body).toBe('');
      await uploadPhoto(test, recipe.id, PNG, 'image/png');
      const replaced = await test.app.inject({
        method: 'GET',
        url: `/recipes/${recipe.id}/photo`,
        headers: { ...test.authHeaders, 'if-none-match': tag },
      });
      expect(replaced.statusCode).toBe(200);
      expect(replaced.headers.etag).not.toBe(tag);
      expect(filesIn(test.recipePhotosDir)).toHaveLength(1);
    });

    it.each([
      ['text', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/png'],
      ['a GIF', Buffer.from('GIF89a\u0001\u0000\u0001\u0000', 'latin1'), 'image/jpeg'],
      ['nothing', Buffer.alloc(0), 'image/jpeg'],
      [
        'a JPEG that is not well formed',
        Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 1]),
        'image/jpeg',
      ],
    ])('refuses %s, nothing kept', async (_label, body, type) => {
      const test = await buildTestApp();
      const recipe = await created(test);
      const response = await uploadPhoto(test, recipe.id, body, type);
      expect(response.statusCode).toBe(400);
      expectError(response.json(), 'invalid_request', INVALID_PHOTO);
      expect(filesIn(test.recipePhotosDir)).toEqual([]);
    });

    it('refuses a photo beyond 5 Mo', async () => {
      const test = await buildTestApp();
      const recipe = await created(test);
      const heavy = Buffer.concat([JPEG, Buffer.alloc(MAX_RECIPE_PHOTO_BYTES)]);
      const response = await uploadPhoto(test, recipe.id, heavy, 'image/jpeg');
      expect(response.statusCode).toBe(413);
      expectError(response.json(), 'invalid_request', PHOTO_TOO_LARGE);
      expect(filesIn(test.recipePhotosDir)).toEqual([]);
    });

    it('takes a photo of 5 Mo exactly', async () => {
      const test = await buildTestApp();
      const recipe = await created(test);
      const heaviest = jpegOfSize(MAX_RECIPE_PHOTO_BYTES);
      const response = await uploadPhoto(test, recipe.id, heaviest, 'image/jpeg');
      expect(response.statusCode).toBe(200);
    });

    it.each([
      ['as raw bytes', 'application/octet-stream', JPEG],
      ['as JSON', 'application/json', '{}'],
    ])('refuses a photo sent %s', async (_label, type, body) => {
      const test = await buildTestApp();
      const recipe = await created(test);
      const response = await uploadPhoto(test, recipe.id, body, type);
      expect(response.statusCode).toBe(415);
      expectError(response.json(), 'invalid_request', NOT_AN_IMAGE);
    });

    it('refuses the photo of an unknown recipe, nothing kept', async () => {
      const test = await buildTestApp();
      const response = await uploadPhoto(test, UNKNOWN_ID, JPEG, 'image/jpeg');
      expect(response.statusCode).toBe(404);
      expectError(response.json(), 'not_found', RECIPE_NOT_FOUND);
      expect(filesIn(test.recipePhotosDir)).toEqual([]);
    });

    it('answers 507 when the disk is full', async () => {
      const test = await buildTestApp();
      const recipe = await created(test);
      vi.spyOn(fs.promises, 'open').mockRejectedValueOnce(
        Object.assign(new Error('/home/x/file'), { code: 'ENOSPC' }),
      );
      const response = await uploadPhoto(test, recipe.id, JPEG, 'image/jpeg');
      expect(response.statusCode).toBe(507);
      expectError(response.json(), 'internal', DISK_FULL);
      expect(test.db.recipes.get(recipe.id)?.hasPhoto).toBe(false);
    });

    it('takes the photo away', async () => {
      const test = await buildTestApp();
      const recipe = await created(test);
      await uploadPhoto(test, recipe.id, JPEG, 'image/jpeg');
      const response = await request(test, 'DELETE', `/recipes/${recipe.id}/photo`);
      expect(response.statusCode).toBe(204);
      expect(filesIn(test.recipePhotosDir)).toEqual([]);
      const got = await request(test, 'GET', `/recipes/${recipe.id}/photo`);
      expect(got.statusCode).toBe(404);
      expectError(got.json(), 'not_found', 'Photo introuvable.');
      // Without a photo, taking it away again changes nothing.
      expect((await request(test, 'DELETE', `/recipes/${recipe.id}/photo`)).statusCode).toBe(204);
    });

    it('answers 404 for an unknown recipe, and 400 for an invalid id', async () => {
      const test = await buildTestApp();
      expect((await request(test, 'DELETE', `/recipes/${UNKNOWN_ID}/photo`)).statusCode).toBe(404);
      expect((await request(test, 'GET', `/recipes/${UNKNOWN_ID}/photo`)).statusCode).toBe(404);
      const invalid = await uploadPhoto(test, 'abc', JPEG, 'image/jpeg');
      expect(invalid.statusCode).toBe(400);
      expectError(invalid.json(), 'invalid_request', INVALID_RECIPE_ID);
    });
  });
});
