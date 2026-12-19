import fs from 'node:fs';
import path from 'node:path';
import {
  apiErrorSchema,
  trainingExerciseSchema,
  trainingExerciseSearchResponseSchema,
  type TrainingExercise,
} from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { buildTestApp } from '../../test/helpers.js';
import type { ExerciseEntry } from '../db/exercises.js';
import { exerciseIdFor } from '../exercises/everkinetic.js';
import { jpegOfSize, plainJpeg } from '../../test/jpeg.js';

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';
const DRAWING = '<svg viewBox="0 0 1 1" xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>';

function entry(slug: string, overrides: Partial<TrainingExercise> = {}): ExerciseEntry {
  return {
    exercise: {
      id: exerciseIdFor(slug),
      slug,
      name: slug,
      translated: true,
      primaryMuscles: [],
      secondaryMuscles: [],
      equipment: [],
      level: null,
      source: 'everkinetic',
      steps: ['Une étape.'],
      mistakes: [],
      images: { start: `exercises/${slug}-start.svg`, end: `exercises/${slug}-end.svg` },
      license: 'CC BY-SA 4.0',
      ...overrides,
    },
    english: null,
  };
}

const squat = entry('barbell-squat', {
  name: 'Squat à la barre',
  primaryMuscles: ['quadriceps'],
  equipment: ['barre'],
});
const curl = entry('biceps-curl', {
  name: 'Curl biceps à la barre',
  primaryMuscles: ['biceps'],
  equipment: ['barre'],
});
const plank = entry('plank', { name: 'Gainage', primaryMuscles: ['abdominaux'], images: null });
const catStretch = entry('fedb-cat-stretch', {
  name: 'Étirement du chat',
  source: 'free-exercise-db',
  images: {
    start: 'exercises/fedb-cat-stretch-start.jpg',
    end: 'exercises/fedb-cat-stretch-end.jpg',
  },
  license: 'Unlicense',
});
const PHOTO = plainJpeg(850, 567);

/** The app with three entries of the catalog, and the drawings of the squat on the disk. */
async function catalogApp() {
  const test = await buildTestApp();
  test.db.exercises.save([squat, curl, plank, catStretch]);
  const folder = path.join(test.dataDir, 'exercises');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'barbell-squat-start.svg'), DRAWING);
  fs.writeFileSync(path.join(folder, 'barbell-squat-end.svg'), DRAWING.replace('M0 0', 'M1 1'));
  fs.writeFileSync(path.join(folder, 'fedb-cat-stretch-start.jpg'), PHOTO);
  fs.writeFileSync(path.join(folder, 'fedb-cat-stretch-end.jpg'), jpegOfSize(600 * 1024));
  return test;
}

function expectError(body: unknown, code: string, message: string): void {
  expect(apiErrorSchema.parse(body).error).toEqual({ code, message });
}

const INVALID_SEARCH =
  'Recherche invalide : donne un nom, un muscle ou un matériel (60 caractères au plus) et une limite de 1 à 50.';

describe('exercises routes', () => {
  it('rejects every route without the access code', async () => {
    const { app } = await buildTestApp();
    for (const url of [
      '/exercises?q=squat',
      `/exercises/${UNKNOWN_ID}`,
      `/exercises/${UNKNOWN_ID}/images/0`,
    ]) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(401);
      expectError(response.json(), 'unauthorized', "Code d'accès incorrect.");
    }
  });

  describe('GET /exercises', () => {
    it('finds by name, without case nor accents', async () => {
      const { app, authHeaders } = await catalogApp();
      const response = await app.inject({
        method: 'GET',
        url: `/exercises?q=${encodeURIComponent('SQUAT a la')}`,
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(200);
      const { exercises } = trainingExerciseSearchResponseSchema.parse(response.json());
      expect(exercises.map((found) => found.slug)).toEqual(['barbell-squat']);
      expect(exercises[0]?.hasImages).toBe(true);
    });

    it('finds by muscle and by equipment, within the limit', async () => {
      const { app, authHeaders } = await catalogApp();
      const byMuscle = await app.inject({
        method: 'GET',
        url: '/exercises?muscle=abdominaux',
        headers: authHeaders,
      });
      expect(byMuscle.json()).toMatchObject({ exercises: [{ slug: 'plank', hasImages: false }] });
      const byEquipment = await app.inject({
        method: 'GET',
        url: '/exercises?equipment=barre&limit=1',
        headers: authHeaders,
      });
      expect(trainingExerciseSearchResponseSchema.parse(byEquipment.json()).exercises).toHaveLength(
        1,
      );
    });

    it('refuses a search without a criterion, or with a limit out of bounds', async () => {
      const { app, authHeaders } = await catalogApp();
      for (const url of [
        '/exercises',
        '/exercises?q=',
        '/exercises?q=squat&limit=0',
        '/exercises?q=squat&limit=51',
        `/exercises?q=${'a'.repeat(61)}`,
      ]) {
        const response = await app.inject({ method: 'GET', url, headers: authHeaders });
        expect(response.statusCode, url).toBe(400);
        expectError(response.json(), 'invalid_request', INVALID_SEARCH);
      }
    });
  });

  describe('GET /exercises/:id', () => {
    it('returns an entry whole', async () => {
      const { app, authHeaders } = await catalogApp();
      const response = await app.inject({
        method: 'GET',
        url: `/exercises/${squat.exercise.id}`,
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(200);
      expect(trainingExerciseSchema.parse(response.json())).toEqual(squat.exercise);
    });

    it('answers 404 for an unknown entry, 400 for an invalid id', async () => {
      const { app, authHeaders } = await catalogApp();
      const unknown = await app.inject({
        method: 'GET',
        url: `/exercises/${UNKNOWN_ID}`,
        headers: authHeaders,
      });
      expect(unknown.statusCode).toBe(404);
      expectError(unknown.json(), 'not_found', 'Exercice introuvable.');
      const invalid = await app.inject({
        method: 'GET',
        url: '/exercises/squat',
        headers: authHeaders,
      });
      expect(invalid.statusCode).toBe(400);
      expectError(invalid.json(), 'invalid_request', "Identifiant d'exercice invalide.");
    });
  });

  describe('GET /exercises/:id/images/:position', () => {
    it('serves the start (0) and the end (1) as SVG, with safe headers', async () => {
      const { app, authHeaders } = await catalogApp();
      const start = await app.inject({
        method: 'GET',
        url: `/exercises/${squat.exercise.id}/images/0`,
        headers: authHeaders,
      });
      expect(start.statusCode).toBe(200);
      expect(start.headers['content-type']).toBe('image/svg+xml; charset=utf-8');
      expect(start.headers['x-content-type-options']).toBe('nosniff');
      expect(start.headers['content-security-policy']).toBe(
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      );
      expect(start.body).toBe(DRAWING);
      // Changed by a new import under the same address: the app asks again each time.
      expect(start.headers['cache-control']).toBe('private, no-cache');
      expect(start.headers.etag).toMatch(/^"[0-9a-f]{32}"$/);
      const end = await app.inject({
        method: 'GET',
        url: `/exercises/${squat.exercise.id}/images/1`,
        headers: authHeaders,
      });
      expect(end.body).toContain('M1 1');
    });

    it('serves a photo of a stretch as a JPEG, with the same safe headers', async () => {
      const { app, authHeaders } = await catalogApp();
      const start = await app.inject({
        method: 'GET',
        url: `/exercises/${catStretch.exercise.id}/images/0`,
        headers: authHeaders,
      });
      expect(start.statusCode).toBe(200);
      expect(start.headers['content-type']).toBe('image/jpeg');
      expect(start.headers['x-content-type-options']).toBe('nosniff');
      expect(start.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
      expect(start.headers.etag).toMatch(/^"[0-9a-f]{32}"$/);
      expect(start.rawPayload).toEqual(PHOTO);
    });

    it('never serves a photo larger than the import allows', async () => {
      const { app, authHeaders } = await catalogApp();
      const end = await app.inject({
        method: 'GET',
        url: `/exercises/${catStretch.exercise.id}/images/1`,
        headers: authHeaders,
      });
      expect(end.statusCode).toBe(404);
    });

    it('answers 304 to an app holding the same drawing, 200 once it changed', async () => {
      const { app, authHeaders, dataDir } = await catalogApp();
      const url = `/exercises/${squat.exercise.id}/images/0`;
      const first = await app.inject({ method: 'GET', url, headers: authHeaders });
      const etag = String(first.headers.etag);
      const same = await app.inject({
        method: 'GET',
        url,
        headers: { ...authHeaders, 'if-none-match': etag },
      });
      expect(same.statusCode).toBe(304);
      expect(same.body).toBe('');
      expect(same.headers.etag).toBe(etag);
      fs.writeFileSync(
        path.join(dataDir, 'exercises', 'barbell-squat-start.svg'),
        DRAWING.replace('M0 0', 'M2 2'),
      );
      const changed = await app.inject({
        method: 'GET',
        url,
        headers: { ...authHeaders, 'if-none-match': etag },
      });
      expect(changed.statusCode).toBe(200);
      expect(changed.body).toContain('M2 2');
      expect(changed.headers.etag).not.toBe(etag);
    });

    it('reads If-None-Match as a weak tag, a list of tags or a star', async () => {
      const { app, authHeaders } = await catalogApp();
      const url = `/exercises/${squat.exercise.id}/images/0`;
      const etag = String(
        (await app.inject({ method: 'GET', url, headers: authHeaders })).headers.etag,
      );
      const other = '"00000000000000000000000000000000"';
      for (const [header, status] of [
        [`W/${etag}`, 304],
        [`${other}, ${etag}`, 304],
        [`${other},W/${etag}`, 304],
        ['*', 304],
        [other, 200],
        [`${other}, W/${other}`, 200],
      ] as const) {
        const response = await app.inject({
          method: 'GET',
          url,
          headers: { ...authHeaders, 'if-none-match': header },
        });
        expect(response.statusCode, header).toBe(status);
      }
    });

    it('refuses a position other than 0 or 1', async () => {
      const { app, authHeaders } = await catalogApp();
      for (const position of ['2', '-1', 'start', '00', '..%2F..%2Fmurphy.sqlite']) {
        const response = await app.inject({
          method: 'GET',
          url: `/exercises/${squat.exercise.id}/images/${position}`,
          headers: authHeaders,
        });
        expect(response.statusCode, position).toBe(400);
        expectError(
          response.json(),
          'invalid_request',
          'Position de dessin invalide : 0 pour le départ, 1 pour la fin.',
        );
      }
    });

    it('answers 404 for an entry without drawings, unknown, or whose file is missing', async () => {
      const { app, authHeaders } = await catalogApp();
      for (const id of [plank.exercise.id, UNKNOWN_ID, curl.exercise.id]) {
        const response = await app.inject({
          method: 'GET',
          url: `/exercises/${id}/images/0`,
          headers: authHeaders,
        });
        expect(response.statusCode).toBe(404);
        expectError(response.json(), 'not_found', 'Dessin introuvable.');
      }
    });

    it('never follows a link put in the place of a drawing', async () => {
      const { app, authHeaders, dataDir } = await catalogApp();
      const secret = path.join(dataDir, 'secret.svg');
      fs.writeFileSync(secret, DRAWING);
      fs.symlinkSync(secret, path.join(dataDir, 'exercises', 'biceps-curl-start.svg'));
      const response = await app.inject({
        method: 'GET',
        url: `/exercises/${curl.exercise.id}/images/0`,
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(404);
    });

    it('never reads through a link put in the place of the folder of the drawings', async () => {
      const { app, authHeaders, dataDir } = await catalogApp();
      const folder = path.join(dataDir, 'exercises');
      fs.renameSync(folder, path.join(dataDir, 'elsewhere'));
      fs.symlinkSync(path.join(dataDir, 'elsewhere'), folder);
      const response = await app.inject({
        method: 'GET',
        url: `/exercises/${squat.exercise.id}/images/0`,
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(404);
    });
  });
});
