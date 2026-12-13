import {
  MAX_TRAINING_EXERCISE_RESULTS,
  trainingExerciseSearchQuerySchema,
  type TrainingExercise,
  type TrainingExerciseSearchResponse,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import { invalidRequest, notFound } from '../errors.js';
import { readExerciseDrawing } from '../exercises/images.js';
import { parseId } from './params.js';

interface ExerciseRoutesOptions {
  db: Db;
  /** The data folder of the server: the drawings lie in its `exercises/`. */
  dataDir: string;
}

const INVALID_SEARCH = `Recherche invalide : donne un nom, un muscle ou un matériel (60 caractères au plus) et une limite de 1 à ${String(MAX_TRAINING_EXERCISE_RESULTS)}.`;
const INVALID_EXERCISE_ID = "Identifiant d'exercice invalide.";
const INVALID_POSITION = 'Position de dessin invalide : 0 pour le départ, 1 pour la fin.';
const EXERCISE_NOT_FOUND = 'Exercice introuvable.';
const DRAWING_NOT_FOUND = 'Dessin introuvable.';

/**
 * A drawing is an image, never a page: nothing it holds may run nor fetch anything, and it is
 * never read as another type.
 */
const DRAWING_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/** A drawing changes only with a new import: a day in the app's cache, for itself. */
const CACHE_CONTROL = 'private, max-age=86400';

/** `0` for the start, `1` for the end; anything else refused. */
function parsePosition(params: unknown): 0 | 1 {
  const { position } = params as { position?: unknown };
  if (position === '0') return 0;
  if (position === '1') return 1;
  throw invalidRequest(INVALID_POSITION);
}

/** The catalog of exercises: a search, an entry, a drawing of an entry. */
export const exerciseRoutes: FastifyPluginCallback<ExerciseRoutesOptions> = (
  app,
  { db, dataDir },
  done,
) => {
  app.get('/exercises', (request): TrainingExerciseSearchResponse => {
    const query = trainingExerciseSearchQuerySchema.safeParse(request.query);
    if (!query.success) throw invalidRequest(INVALID_SEARCH);
    return { exercises: db.exercises.search(query.data) };
  });

  app.get('/exercises/:id', (request): TrainingExercise => {
    const id = parseId(request.params, INVALID_EXERCISE_ID);
    const exercise = db.exercises.get(id);
    if (exercise === undefined) throw notFound(EXERCISE_NOT_FOUND);
    return exercise;
  });

  app.get('/exercises/:id/images/:position', async (request, reply) => {
    const id = parseId(request.params, INVALID_EXERCISE_ID);
    const position = parsePosition(request.params);
    const drawing = db.exercises.imagePath(id, position);
    const data = drawing === undefined ? undefined : await readExerciseDrawing(dataDir, drawing);
    if (data === undefined) throw notFound(DRAWING_NOT_FOUND);
    return reply
      .type('image/svg+xml')
      .header('cache-control', CACHE_CONTROL)
      .header('content-security-policy', DRAWING_POLICY)
      .header('x-content-type-options', 'nosniff')
      .send(data);
  });

  done();
};
