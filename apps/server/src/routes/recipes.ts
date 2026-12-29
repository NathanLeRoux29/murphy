import {
  MAX_RECIPE_PHOTO_BYTES,
  MAX_RECIPE_TITLE_LENGTH,
  RECIPE_PHOTO_TYPES,
  recipeContentSchema,
  recipeListQuerySchema,
  recipeMarksSchema,
  type Recipe,
  type RecipeCountResponse,
  type RecipeListResponse,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import { RECIPE_NOT_FOUND, RecipeError, recipeIssueMessage } from '../db/recipes.js';
import { AppError, conflict, invalidRequest, notFound } from '../errors.js';
import { RecipePhotoFileError, sniffRecipePhoto, type RecipePhotos } from '../recipes/photos.js';
import { parseId } from './params.js';

interface RecipeRoutesOptions {
  db: Db;
  photos: RecipePhotos;
}

const INVALID_RECIPE_ID = 'Identifiant de recette invalide.';
const INVALID_FILTERS = `Filtres invalides : une recherche de ${String(MAX_RECIPE_TITLE_LENGTH)} caractères au plus, un type de plat connu, true ou false pour les favoris et « à refaire », et un temps en minutes entières.`;
const INVALID_PHOTO = 'La photo doit être une image JPEG, PNG ou WebP.';
const PHOTO_TOO_LARGE = `La photo dépasse ${String(MAX_RECIPE_PHOTO_BYTES / (1024 * 1024))} Mo.`;
const NOT_AN_IMAGE = `La photo doit être envoyée en ${RECIPE_PHOTO_TYPES.join(', ').replace(/, (?=[^,]*$)/u, ' ou ')}.`;
const PHOTO_NOT_FOUND = 'Photo introuvable.';
const DISK_FULL = "Le disque du serveur est plein : la photo n'a pas pu être enregistrée.";

/** Photos a minute and per address, as the photos of the discussions: each one is stored. */
const PHOTO_RATE_LIMIT_MAX = 30;

/**
 * The photo changes under the same address when the owner replaces it: the app keeps it for
 * itself, but asks again each time with the tag of what it holds, and gets a `304` when it did
 * not change.
 */
const CACHE_CONTROL = 'private, no-cache';

/** A photo is an image, never a page: nothing it holds may run nor fetch anything. */
const PHOTO_POLICY = "default-src 'none'; sandbox";

/** The keys of a recipe written whole: one of them in the body of `PUT`, and it is the whole. */
const CONTENT_KEYS = Object.keys(recipeContentSchema.shape);

/** A refusal of the notebook as the HTTP error the app shows. */
function httpError(error: RecipeError): AppError {
  switch (error.reason) {
    case 'invalid':
      return invalidRequest(error.message);
    case 'recipes_full':
      return conflict(error.message);
    case 'recipe_not_found':
      return notFound(error.message);
  }
}

/** Runs a write of the notebook, its refusal turned into the HTTP error. */
async function write<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof RecipeError) throw httpError(error);
    throw error;
  }
}

/** Whether `If-None-Match` names the tag: one tag, a list of them, or `*`. */
function matchesTag(header: string | undefined, tag: string): boolean {
  if (header === undefined) return false;
  return header
    .split(',')
    .map((value) => value.trim().replace(/^W\//u, ''))
    .some((value) => value === '*' || value === tag);
}

/** The body of `PUT /recipes/:id`: the whole recipe, or marks only. */
function updateOf(body: unknown) {
  const whole =
    typeof body === 'object' && body !== null && CONTENT_KEYS.some((key) => key in body);
  if (whole) {
    const parsed = recipeContentSchema.strict().safeParse(body);
    if (!parsed.success) throw invalidRequest(recipeIssueMessage(parsed.error));
    return { kind: 'content' as const, content: parsed.data };
  }
  const parsed = recipeMarksSchema.safeParse(body);
  if (!parsed.success) throw invalidRequest(recipeIssueMessage(parsed.error));
  return { kind: 'marks' as const, marks: parsed.data };
}

/** The notebook of recipes, and the photo of each dish. */
export const recipeRoutes: FastifyPluginCallback<RecipeRoutesOptions> = (
  app,
  { db, photos },
  done,
) => {
  // The raw image bodies are read by this plugin's routes alone: the others still refuse them.
  for (const type of RECIPE_PHOTO_TYPES) {
    app.addContentTypeParser(
      type,
      { parseAs: 'buffer', bodyLimit: MAX_RECIPE_PHOTO_BYTES },
      (_request, body, parsed) => {
        parsed(null, body);
      },
    );
  }

  // A photo too heavy, or not sent as an image, is told in French; the rest goes to the server's
  // handler.
  app.setErrorHandler((error, _request, reply) => {
    const { code } = error as { code?: unknown };
    if (code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      return reply.code(413).send({ error: { code: 'invalid_request', message: PHOTO_TOO_LARGE } });
    }
    if (code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
      return reply.code(415).send({ error: { code: 'invalid_request', message: NOT_AN_IMAGE } });
    }
    throw error;
  });

  app.get('/recipes', (request): RecipeListResponse => {
    const filters = recipeListQuerySchema.safeParse(request.query);
    if (!filters.success) throw invalidRequest(INVALID_FILTERS);
    return { recipes: db.recipes.list(filters.data) };
  });

  app.get('/recipes/count', (): RecipeCountResponse => ({ count: db.recipes.count() }));

  app.post('/recipes', async (request, reply): Promise<Recipe> => {
    const parsed = recipeContentSchema.safeParse(request.body);
    if (!parsed.success) throw invalidRequest(recipeIssueMessage(parsed.error));
    // From the form of the app: written by hand, whatever the body says.
    const recipe = await write(() => db.recipes.create(parsed.data, { kind: 'manual' }));
    void reply.code(201);
    return recipe;
  });

  app.get('/recipes/:id', (request): Recipe => {
    const id = parseId(request.params, INVALID_RECIPE_ID);
    const recipe = db.recipes.get(id);
    if (recipe === undefined) throw notFound(RECIPE_NOT_FOUND);
    return recipe;
  });

  app.put('/recipes/:id', (request): Promise<Recipe> => {
    const id = parseId(request.params, INVALID_RECIPE_ID);
    const update = updateOf(request.body);
    return write(() =>
      update.kind === 'content'
        ? db.recipes.update(id, update.content)
        : db.recipes.mark(id, update.marks),
    );
  });

  app.delete('/recipes/:id', async (request, reply) => {
    const id = parseId(request.params, INVALID_RECIPE_ID);
    if (!(await photos.removeRecipe(id))) throw notFound(RECIPE_NOT_FOUND);
    return reply.code(204).send();
  });

  app.post('/recipes/:id/cooked', (request): Promise<Recipe> => {
    const id = parseId(request.params, INVALID_RECIPE_ID);
    return write(() => db.recipes.cooked(id));
  });

  const uploadOptions = {
    // Fastify's default is 1 MiB, below the heaviest photo.
    bodyLimit: MAX_RECIPE_PHOTO_BYTES,
    config: { rateLimit: { max: PHOTO_RATE_LIMIT_MAX, timeWindow: '1 minute' } },
  };

  app.put('/recipes/:id/photo', uploadOptions, async (request): Promise<Recipe> => {
    const id = parseId(request.params, INVALID_RECIPE_ID);
    const body = request.body;
    // No body, or one read by another parser (JSON): not sent as an image.
    if (!Buffer.isBuffer(body)) throw new AppError(415, 'invalid_request', NOT_AN_IMAGE);
    // What the bytes say, never what the client says.
    const type = sniffRecipePhoto(body);
    if (type === undefined) throw invalidRequest(INVALID_PHOTO);
    try {
      return await write(() => photos.save(id, body, type));
    } catch (error) {
      if (!(error instanceof RecipePhotoFileError) || error.code !== 'ENOSPC') throw error;
      request.log.error({ code: error.code }, 'recipe photo not stored');
      throw new AppError(507, 'internal', DISK_FULL);
    }
  });

  app.delete('/recipes/:id/photo', async (request, reply) => {
    const id = parseId(request.params, INVALID_RECIPE_ID);
    await write(() => photos.clear(id));
    return reply.code(204).send();
  });

  app.get('/recipes/:id/photo', async (request, reply) => {
    const id = parseId(request.params, INVALID_RECIPE_ID);
    if (db.recipes.photo(id) === undefined) throw notFound(RECIPE_NOT_FOUND);
    const photo = await photos.read(id);
    if (photo === undefined) throw notFound(PHOTO_NOT_FOUND);
    void reply.header('etag', photo.tag).header('cache-control', CACHE_CONTROL);
    if (matchesTag(request.headers['if-none-match'], photo.tag)) return reply.code(304).send();
    return reply
      .type(photo.type)
      .header('content-security-policy', PHOTO_POLICY)
      .header('x-content-type-options', 'nosniff')
      .send(photo.data);
  });

  done();
};
