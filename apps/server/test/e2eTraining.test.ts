import { addDays, trainingExerciseSchema, trainingProgressResponseSchema } from '@murphy/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { localDateTime, serverTimeZone } from '../src/tools/date.js';
import { E2E_ACCESS_TOKEN, startE2eServer, type E2eServer } from './e2eServer.js';
import { E2E_PRESS_EXERCISE_ID, E2E_TRAINING_PROGRESS_ROUTE } from './e2eTraining.js';

let server: E2eServer | undefined;

afterEach(async () => {
  await server?.stop();
  server = undefined;
});

async function start(): Promise<string> {
  server = await startE2eServer({ port: 0, loggerStream: { write: () => undefined } });
  return `http://127.0.0.1:${String(server.port)}`;
}

function call(url: string, init: { method?: string; token?: string } = {}) {
  return fetch(url, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${init.token ?? E2E_ACCESS_TOKEN}`,
      ...(init.method === 'POST' ? { 'content-type': 'application/json' } : {}),
    },
    ...(init.method === 'POST' ? { body: '{}' } : {}),
  });
}

async function readProgress(url: string) {
  return trainingProgressResponseSchema.parse(
    await (await call(`${url}/training/progress`)).json(),
  );
}

describe('the progress of the end-to-end server (#546)', () => {
  it('has none until the test route notes sessions done, once', async () => {
    const url = await start();
    expect(await readProgress(url)).toEqual({ exercises: [], runs: [] });

    expect((await call(`${url}${E2E_TRAINING_PROGRESS_ROUTE}`, { method: 'POST' })).status).toBe(
      200,
    );
    const progress = await readProgress(url);
    const today = localDateTime(new Date(), serverTimeZone()).day;
    expect(
      progress.exercises.map((exercise) => [
        exercise.name,
        exercise.kind,
        exercise.points.map((point) => point.value),
      ]),
    ).toEqual([
      ['Presse à cuisses', 'load', [25, 30, 35, 40]],
      ['Pompes', 'reps', [10, 10, 12, 14]],
      ['Squat à la barre guidée', 'load', [25, 30, 30]],
      ['Gainage latéral', 'duration', [35, 45]],
      ['Rowing barre buste penché', 'load', [30]],
      ['Développé couché', 'load', [25, 22.5]],
    ]);
    expect(progress.exercises[0]?.points.at(-1)?.day).toBe(addDays(today, 6));
    // The press is an entry of the catalog (#547): its sheet opens; the others are free.
    expect(progress.exercises.map((exercise) => exercise.exerciseId)).toEqual([
      E2E_PRESS_EXERCISE_ID,
      null,
      null,
      null,
      null,
      null,
    ]);
    const sheet = trainingExerciseSchema.parse(
      await (await call(`${url}/exercises/${E2E_PRESS_EXERCISE_ID}`)).json(),
    );
    expect(sheet.name).toBe('Presse à cuisses');
    expect(
      progress.runs.map((run) => [run.day, run.title, run.distanceMeters, run.durationSeconds]),
    ).toEqual([
      [addDays(today, -18), 'Footing', 5_000, 2_075],
      [addDays(today, -11), 'Sortie longue', 8_200, 3_305],
      [addDays(today, -4), 'Footing', null, 1_800],
      [addDays(today, 4), 'Footing', 6_100, 2_385],
    ]);

    // Called again (a flow played twice), nothing more is noted.
    await call(`${url}${E2E_TRAINING_PROGRESS_ROUTE}`, { method: 'POST' });
    expect(await readProgress(url)).toEqual(progress);
  });

  it('needs the access code', async () => {
    const url = await start();
    const response = await call(`${url}${E2E_TRAINING_PROGRESS_ROUTE}`, {
      method: 'POST',
      token: 'faux',
    });
    expect(response.status).toBe(401);
  });
});
