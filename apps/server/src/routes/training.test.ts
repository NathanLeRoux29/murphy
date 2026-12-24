import {
  apiErrorSchema,
  MAX_TRAINING_PAINS,
  trainingActiveProgramResponseSchema,
  trainingExerciseProgressResponseSchema,
  trainingHistoryResponseSchema,
  trainingPainHistoryResponseSchema,
  trainingPainLogSchema,
  trainingPainSchema,
  trainingPainsResponseSchema,
  trainingProfileResponseSchema,
  trainingProfileSchema,
  trainingProgressResponseSchema,
  trainingSessionDetailSchema,
  trainingSetLogSchema,
  trainingWeekResponseSchema,
  type TrainingPlannedSession,
} from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { buildTestApp, type TestApp } from '../../test/helpers.js';
import { localDateTime, serverTimeZone } from '../tools/date.js';

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';
const CATALOG_ID = '00000000-0000-4000-8000-00000000cafe';

/** Wednesday 23 December 2026 at noon UTC: the same day in every zone, in the second week. */
const NOW = Date.parse('2026-12-23T12:00:00.000Z');

function expectError(body: unknown, code: string, message: string): void {
  expect(apiErrorSchema.parse(body).error).toEqual({ code, message });
}

function gym(overrides: Partial<TrainingPlannedSession> = {}): TrainingPlannedSession {
  return {
    type: 'gym',
    title: 'Salle · bas du corps',
    day: '2026-12-14',
    time: '18:30',
    plannedMinutes: 60,
    why: null,
    exercises: [
      {
        exerciseId: CATALOG_ID,
        name: 'Squat avec haltères',
        sets: 3,
        reps: 10,
        durationSeconds: null,
        loadKg: 16,
        restSeconds: 90,
        painTip: null,
      },
    ],
    runBlocks: [],
    ...overrides,
  };
}

function run(overrides: Partial<TrainingPlannedSession> = {}): TrainingPlannedSession {
  return {
    type: 'run',
    title: 'Footing',
    day: '2026-12-17',
    time: null,
    plannedMinutes: 45,
    why: null,
    exercises: [],
    runBlocks: [],
    ...overrides,
  };
}

/** The day and the hour of `NOW` in the server's time zone, as `GET /training/program` gives them. */
function serverNow(): { today: string; time: string } {
  const { day, time } = localDateTime(new Date(NOW), serverTimeZone());
  return { today: day, time };
}

/** The app on the clock `NOW`, a program of four weeks from Monday 14 December 2026. */
async function withProgram(overrides: Record<string, unknown> = {}) {
  let clock = NOW;
  const test = await buildTestApp({ dbOptions: { now: () => (clock += 1_000) } });
  const program = test.db.training.createProgram({
    title: 'Remise en forme',
    goal: 'Courir un trail de 25 km',
    startDay: '2026-12-14',
    weeks: 4,
    phases: [{ name: 'Reprise', startWeek: 1, endWeek: 4 }],
    sessions: [gym(), run()],
    ...overrides,
  });
  const [second] = test.db.training.planSessions(program.id, 2, [gym({ day: '2026-12-23' })]);
  const [first, firstRun] = test.db.training.week(program.id, 1);
  if (first === undefined || firstRun === undefined || second === undefined) {
    throw new Error('No session.');
  }
  return { ...test, program, first, firstRun, second };
}

function inject(
  test: TestApp,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  payload?: unknown,
) {
  return test.app.inject({
    method,
    url,
    headers: test.authHeaders,
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
}

const profile = {
  goal: 'Remise en forme',
  level: 'beginner',
  availability: {
    sessionsPerWeek: 4,
    maxWeekdayMinutes: 60,
    maxWeekendMinutes: 120,
    excludedWeekdays: [],
  },
};

describe('training routes', () => {
  it('rejects every route without the access code', async () => {
    const { app } = await buildTestApp();
    const routes = [
      ['GET', '/training/profile'],
      ['PUT', '/training/profile'],
      ['PATCH', '/training/profile'],
      ['GET', '/training/pains'],
      ['POST', '/training/pains'],
      ['PATCH', `/training/pains/${UNKNOWN_ID}`],
      ['GET', `/training/pains/${UNKNOWN_ID}/history`],
      ['GET', '/training/program'],
      ['GET', '/training/weeks/1'],
      ['GET', `/training/sessions/${UNKNOWN_ID}`],
      ['POST', `/training/sessions/${UNKNOWN_ID}/sets`],
      ['POST', `/training/sessions/${UNKNOWN_ID}/run`],
      ['POST', `/training/sessions/${UNKNOWN_ID}/feedback`],
      ['POST', `/training/sessions/${UNKNOWN_ID}/reschedule`],
      ['GET', '/training/history'],
      ['GET', '/training/progress'],
      ['GET', `/training/progress/${UNKNOWN_ID}`],
      ['POST', '/training/next-morning'],
    ] as const;
    for (const [method, url] of routes) {
      const response = await app.inject({ method, url });
      expect(response.statusCode).toBe(401);
      expectError(response.json(), 'unauthorized', "Code d'accès incorrect.");
    }
  });

  describe('the profile', () => {
    it('has none at first, is created, read, then changed', async () => {
      const test = await buildTestApp();
      const empty = await inject(test, 'GET', '/training/profile');
      expect(trainingProfileResponseSchema.parse(empty.json())).toEqual({ profile: null });

      const put = await inject(test, 'PUT', '/training/profile', profile);
      expect(put.statusCode).toBe(200);
      expect(trainingProfileSchema.parse(put.json())).toMatchObject({ reviewTime: '19:00' });

      const patched = await inject(test, 'PATCH', '/training/profile', { level: 'intermediate' });
      expect(patched.statusCode).toBe(200);
      expect(trainingProfileSchema.parse(patched.json()).level).toBe('intermediate');

      const read = await inject(test, 'GET', '/training/profile');
      expect(trainingProfileResponseSchema.parse(read.json()).profile?.level).toBe('intermediate');
    });

    it('refuses an invalid profile (400) and a change without a profile (404)', async () => {
      const test = await buildTestApp();
      const invalid = await inject(test, 'PUT', '/training/profile', { ...profile, goal: '' });
      expect(invalid.statusCode).toBe(400);
      const change = await inject(test, 'PATCH', '/training/profile', { level: 'advanced' });
      expect(change.statusCode).toBe(404);
      expectError(change.json(), 'not_found', "Aucun profil d'entraînement : crée-le d'abord.");
      const empty = await inject(test, 'PATCH', '/training/profile', {});
      expect(empty.statusCode).toBe(400);
    });
  });

  describe('the pains', () => {
    it('creates a pain (201), lists it, changes it, closes it and reads its history', async () => {
      const test = await buildTestApp();
      const created = await inject(test, 'POST', '/training/pains', {
        zone: 'Genou droit',
        description: '',
      });
      expect(created.statusCode).toBe(201);
      const pain = trainingPainSchema.parse(created.json());
      expect(pain).toMatchObject({ zone: 'Genou droit', description: null, status: 'active' });

      const list = await inject(test, 'GET', '/training/pains');
      expect(trainingPainsResponseSchema.parse(list.json()).pains).toEqual([pain]);

      const closed = await inject(test, 'PATCH', `/training/pains/${pain.id}`, {
        status: 'resolved',
      });
      expect(trainingPainSchema.parse(closed.json()).status).toBe('resolved');

      const history = await inject(test, 'GET', `/training/pains/${pain.id}/history`);
      expect(trainingPainHistoryResponseSchema.parse(history.json())).toMatchObject({ logs: [] });
    });

    it('refuses a pain past the cap (409), an unknown one (404), an invalid id (400)', async () => {
      const test = await buildTestApp();
      for (let i = 0; i < MAX_TRAINING_PAINS; i++) {
        test.db.training.createPain({ zone: `Zone ${String(i)}` });
      }
      const full = await inject(test, 'POST', '/training/pains', { zone: 'De trop' });
      expect(full.statusCode).toBe(409);
      expectError(full.json(), 'conflict', "Tu suis déjà 30 douleurs : ferme-en une d'abord.");
      const unknown = await inject(test, 'PATCH', `/training/pains/${UNKNOWN_ID}`, {
        zone: 'Dos',
      });
      expect(unknown.statusCode).toBe(404);
      expectError(unknown.json(), 'not_found', 'Douleur introuvable.');
      const history = await inject(test, 'GET', `/training/pains/${UNKNOWN_ID}/history`);
      expect(history.statusCode).toBe(404);
      const badId = await inject(test, 'GET', '/training/pains/nope/history');
      expect(badId.statusCode).toBe(400);
      const empty = await inject(test, 'POST', '/training/pains', { zone: ' ' });
      expect(empty.statusCode).toBe(400);
    });
  });

  describe('the program and its weeks', () => {
    it('shows the empty state without a program', async () => {
      const test = await buildTestApp({ dbOptions: { now: () => NOW } });
      const active = await inject(test, 'GET', '/training/program');
      expect(trainingActiveProgramResponseSchema.parse(active.json())).toEqual({
        program: null,
        currentWeek: null,
        sessions: [],
        ...serverNow(),
      });
      const week = await inject(test, 'GET', '/training/weeks/2');
      expect(trainingWeekResponseSchema.parse(week.json())).toEqual({
        program: null,
        weekNumber: 2,
        sessions: [],
      });
    });

    it('reads the active program on its current week, and the week n', async () => {
      const test = await withProgram();
      const active = await inject(test, 'GET', '/training/program');
      const read = trainingActiveProgramResponseSchema.parse(active.json());
      expect(read.program?.id).toBe(test.program.id);
      expect(read.currentWeek).toBe(2);
      expect(read.sessions.map((session) => session.id)).toEqual([test.second.id]);
      // Le jour et l'heure du serveur, dans son fuseau, celui qui a choisi la semaine.
      expect({ today: read.today, time: read.time }).toEqual(serverNow());

      const week = await inject(test, 'GET', '/training/weeks/1');
      const first = trainingWeekResponseSchema.parse(week.json());
      expect(first.sessions.map((session) => session.id)).toEqual([
        test.first.id,
        test.firstRun.id,
      ]);
    });

    it('gives each phase what it works on, null when not described (#470)', async () => {
      const test = await withProgram({
        phases: [
          { name: 'Reprise', startWeek: 1, endWeek: 2, focus: 'Courir sans douleur.' },
          { name: 'Développement', startWeek: 3, endWeek: 4 },
        ],
      });
      const active = await inject(test, 'GET', '/training/program');
      expect(trainingActiveProgramResponseSchema.parse(active.json()).program?.phases).toEqual([
        { name: 'Reprise', startWeek: 1, endWeek: 2, focus: 'Courir sans douleur.' },
        { name: 'Développement', startWeek: 3, endWeek: 4, focus: null },
      ]);
      // As sent, not only once parsed by the app.
      expect(active.json<{ program: { phases: unknown[] } }>().program.phases[1]).toEqual({
        name: 'Développement',
        startWeek: 3,
        endWeek: 4,
        focus: null,
      });
    });

    it('refuses a week past the program (404) or not a week at all (400)', async () => {
      const test = await withProgram();
      const past = await inject(test, 'GET', '/training/weeks/5');
      expect(past.statusCode).toBe(404);
      expectError(past.json(), 'not_found', 'Semaine introuvable dans ce programme.');
      for (const bad of ['0', 'deux', '1.5', '53', '01', '+1', '1e0', '0x1', '%201']) {
        const response = await inject(test, 'GET', `/training/weeks/${bad}`);
        expect(response.statusCode).toBe(400);
      }
    });

    it('reads a session in detail, and refuses an unknown one', async () => {
      const test = await withProgram();
      const read = await inject(test, 'GET', `/training/sessions/${test.first.id}`);
      expect(trainingSessionDetailSchema.parse(read.json())).toEqual(test.first);
      const unknown = await inject(test, 'GET', `/training/sessions/${UNKNOWN_ID}`);
      expect(unknown.statusCode).toBe(404);
      expectError(unknown.json(), 'not_found', 'Séance introuvable.');
    });
  });

  describe('a session done', () => {
    it('takes a set, then the feeling with the pains during, which ends the session', async () => {
      const test = await withProgram();
      const pain = test.db.training.createPain({ zone: 'Genou droit' });
      const exercise = test.first.exercises[0];
      const set = await inject(test, 'POST', `/training/sessions/${test.first.id}/sets`, {
        sessionExerciseId: exercise?.id,
        setNumber: 1,
        reps: 10,
        loadKg: 16,
      });
      expect(set.statusCode).toBe(200);
      expect(trainingSetLogSchema.parse(set.json())).toMatchObject({ reps: 10, loadKg: 16 });

      const feedback = await inject(test, 'POST', `/training/sessions/${test.first.id}/feedback`, {
        difficulty: 7,
        form: 'normal',
        note: '',
        pains: [{ painId: pain.id, value: 2 }],
      });
      expect(feedback.statusCode).toBe(200);
      const done = trainingSessionDetailSchema.parse(feedback.json());
      expect(done).toMatchObject({ status: 'done', feedback: { difficulty: 7, note: null } });
      expect(done.setLogs).toHaveLength(1);
    });

    it('notes a run, and refuses one on a session that is not a run', async () => {
      const test = await withProgram();
      const noted = await inject(test, 'POST', `/training/sessions/${test.firstRun.id}/run`, {
        durationSeconds: 2_700,
        distanceMeters: 7_000,
      });
      expect(noted.statusCode).toBe(200);
      expect(trainingSessionDetailSchema.parse(noted.json())).toMatchObject({
        status: 'done',
        runLog: { durationSeconds: 2_700, distanceMeters: 7_000 },
      });
      const notARun = await inject(test, 'POST', `/training/sessions/${test.first.id}/run`, {
        durationSeconds: 60,
      });
      expect(notARun.statusCode).toBe(409);
      expectError(notARun.json(), 'conflict', "Cette séance n'est pas une sortie de course.");
    });

    it('refuses an invalid body (400), an exercise of another session or an unknown pain (404)', async () => {
      const test = await withProgram();
      const invalid = await inject(test, 'POST', `/training/sessions/${test.first.id}/sets`, {
        sessionExerciseId: test.first.exercises[0]?.id,
        setNumber: 1,
      });
      expect(invalid.statusCode).toBe(400);
      const other = await inject(test, 'POST', `/training/sessions/${test.second.id}/sets`, {
        sessionExerciseId: test.first.exercises[0]?.id,
        setNumber: 1,
        reps: 10,
      });
      expect(other.statusCode).toBe(404);
      expectError(other.json(), 'not_found', 'Exercice introuvable dans cette séance.');
      const pain = await inject(test, 'POST', `/training/sessions/${test.first.id}/feedback`, {
        difficulty: 5,
        form: 'tired',
        pains: [{ painId: UNKNOWN_ID, value: 2 }],
      });
      expect(pain.statusCode).toBe(404);
      const badFeedback = await inject(
        test,
        'POST',
        `/training/sessions/${test.first.id}/feedback`,
        {
          difficulty: 11,
          form: 'tired',
        },
      );
      expect(badFeedback.statusCode).toBe(400);
    });
  });

  describe('moving, postponing and skipping', () => {
    it('moves a session, keeping the day it was first planned on', async () => {
      const test = await withProgram();
      const moved = await inject(test, 'POST', `/training/sessions/${test.first.id}/reschedule`, {
        action: 'move',
        day: '2026-12-16',
      });
      expect(moved.statusCode).toBe(200);
      expect(trainingSessionDetailSchema.parse(moved.json())).toMatchObject({
        day: '2026-12-16',
        time: '18:30',
        originalDay: '2026-12-14',
      });
      const noHour = await inject(test, 'POST', `/training/sessions/${test.first.id}/reschedule`, {
        action: 'move',
        day: '2026-12-15',
        time: null,
      });
      expect(trainingSessionDetailSchema.parse(noHour.json()).time).toBeNull();
    });

    it('postpones to the same day of the week after, and skips', async () => {
      const test = await withProgram();
      const postponed = await inject(
        test,
        'POST',
        `/training/sessions/${test.firstRun.id}/reschedule`,
        { action: 'postpone' },
      );
      expect(trainingSessionDetailSchema.parse(postponed.json())).toMatchObject({
        weekNumber: 2,
        day: '2026-12-24',
      });
      const skipped = await inject(test, 'POST', `/training/sessions/${test.first.id}/reschedule`, {
        action: 'skip',
      });
      expect(trainingSessionDetailSchema.parse(skipped.json()).status).toBe('skipped');
    });

    it('refuses to move a session done, past the last week, or out of its week', async () => {
      const test = await withProgram({
        weeks: 2,
        phases: [{ name: 'A', startWeek: 1, endWeek: 2 }],
      });
      test.db.training.giveFeedback(test.first.id, { difficulty: 5, form: 'normal' });
      const done = await inject(test, 'POST', `/training/sessions/${test.first.id}/reschedule`, {
        action: 'skip',
      });
      expect(done.statusCode).toBe(409);
      expectError(
        done.json(),
        'conflict',
        'Cette séance est déjà faite : elle ne se déplace pas, ne se reporte pas et ne se saute pas.',
      );
      const last = await inject(test, 'POST', `/training/sessions/${test.second.id}/reschedule`, {
        action: 'postpone',
      });
      expect(last.statusCode).toBe(409);
      expectError(
        last.json(),
        'conflict',
        'Cette séance est dans la dernière semaine du programme : elle ne se reporte pas plus loin.',
      );
      const outside = await inject(
        test,
        'POST',
        `/training/sessions/${test.firstRun.id}/reschedule`,
        { action: 'move', day: '2026-12-21' },
      );
      expect(outside.statusCode).toBe(400);
      expectError(
        outside.json(),
        'invalid_request',
        'Une séance se déplace dans sa semaine, du lundi 14 au dimanche 20 décembre.',
      );
      const unknownAction = await inject(
        test,
        'POST',
        `/training/sessions/${test.firstRun.id}/reschedule`,
        { action: 'cancel' },
      );
      expect(unknownAction.statusCode).toBe(400);
    });

    it('refuses a postponement onto a full day (409)', async () => {
      const test = await withProgram();
      test.db.training.planSessions(test.program.id, 2, [
        gym({ day: '2026-12-21' }),
        gym({ day: '2026-12-21' }),
      ]);
      const full = await inject(test, 'POST', `/training/sessions/${test.first.id}/reschedule`, {
        action: 'postpone',
      });
      expect(full.statusCode).toBe(409);
      expectError(full.json(), 'conflict', 'Un jour compte 2 séances au plus.');
    });
  });

  describe('a session skipped', () => {
    it('takes neither a run nor a feeling (409)', async () => {
      const test = await withProgram();
      test.db.training.reschedule(test.first.id, { action: 'skip' });
      test.db.training.reschedule(test.firstRun.id, { action: 'skip' });
      const run = await inject(test, 'POST', `/training/sessions/${test.firstRun.id}/run`, {
        durationSeconds: 60,
      });
      expect(run.statusCode).toBe(409);
      expectError(run.json(), 'conflict', 'Cette séance est sautée : elle ne se note pas.');
      const feedback = await inject(test, 'POST', `/training/sessions/${test.first.id}/feedback`, {
        difficulty: 5,
        form: 'normal',
      });
      expect(feedback.statusCode).toBe(409);
      const answer = await inject(test, 'POST', '/training/next-morning', {
        painId: test.db.training.createPain({ zone: 'Genou droit' }).id,
        sessionId: test.first.id,
        value: 'same',
      });
      expect(answer.statusCode).toBe(409);
    });
  });

  describe('the history, the progress and the next morning', () => {
    it('lists the sessions done by week', async () => {
      const test = await withProgram();
      test.db.training.giveFeedback(test.first.id, { difficulty: 6, form: 'fresh' });
      const response = await inject(test, 'GET', '/training/history');
      const history = trainingHistoryResponseSchema.parse(response.json());
      expect(history.weeks.map((week) => [week.weekNumber, week.plannedSessions])).toEqual([
        [1, 2],
      ]);
      expect(
        history.weeks[0]?.sessions.map((done) => [done.id, done.feedback?.difficulty]),
      ).toEqual([[test.first.id, 6]]);
    });

    it('reads the progress of an exercise, and refuses one no session holds', async () => {
      const test = await withProgram();
      test.db.training.logSet(test.first.id, {
        sessionExerciseId: test.first.exercises[0]?.id ?? '',
        setNumber: 1,
        reps: 10,
        loadKg: 16,
      });
      const response = await inject(test, 'GET', `/training/progress/${CATALOG_ID}`);
      expect(trainingExerciseProgressResponseSchema.parse(response.json()).points).toEqual([
        {
          sessionId: test.first.id,
          day: '2026-12-14',
          sets: 1,
          reps: 10,
          workloadKg: 160,
          maxLoadKg: 16,
        },
      ]);
      const unknown = await inject(test, 'GET', `/training/progress/${UNKNOWN_ID}`);
      expect(unknown.statusCode).toBe(404);
    });

    it('reads the progress of every exercise and of the runs, the sessions done alone', async () => {
      const test = await withProgram();
      const empty = await inject(test, 'GET', '/training/progress');
      expect(empty.statusCode).toBe(200);
      expect(trainingProgressResponseSchema.parse(empty.json())).toEqual({
        exercises: [],
        runs: [],
      });
      test.db.training.logSet(test.first.id, {
        sessionExerciseId: test.first.exercises[0]?.id ?? '',
        setNumber: 1,
        reps: 10,
        loadKg: 16,
      });
      test.db.training.giveFeedback(test.first.id, { difficulty: 6, form: 'fresh' });
      test.db.training.logRun(test.firstRun.id, { durationSeconds: 1_800, distanceMeters: 5_000 });
      const response = await inject(test, 'GET', '/training/progress');
      const progress = trainingProgressResponseSchema.parse(response.json());
      expect(progress.exercises).toEqual([
        {
          key: `exercise:${CATALOG_ID}`,
          exerciseId: CATALOG_ID,
          name: 'Squat avec haltères',
          kind: 'load',
          points: [
            {
              sessionId: test.first.id,
              day: '2026-12-14',
              value: 16,
              sets: [{ reps: 10, loadKg: 16, durationSeconds: null }],
            },
          ],
        },
      ]);
      expect(progress.runs.map((done) => [done.sessionId, done.distanceMeters])).toEqual([
        [test.firstRun.id, 5_000],
      ]);
    });

    it('takes the answer of the next morning', async () => {
      const test = await withProgram();
      const pain = test.db.training.createPain({ zone: 'Genou droit' });
      test.db.training.giveFeedback(test.first.id, {
        difficulty: 5,
        form: 'normal',
        pains: [{ painId: pain.id, value: 2 }],
      });
      const response = await inject(test, 'POST', '/training/next-morning', {
        painId: pain.id,
        sessionId: test.first.id,
        value: 'better',
      });
      expect(response.statusCode).toBe(200);
      expect(trainingPainLogSchema.parse(response.json())).toMatchObject({
        moment: 'next_morning',
        value: 'better',
      });
      const invalid = await inject(test, 'POST', '/training/next-morning', {
        painId: pain.id,
        sessionId: test.first.id,
        value: 3,
      });
      expect(invalid.statusCode).toBe(400);
      expectError(
        invalid.json(),
        'invalid_request',
        'Réponse invalide : « mieux », « pareil » ou « moins bien » est attendu.',
      );
      const unknown = await inject(test, 'POST', '/training/next-morning', {
        painId: UNKNOWN_ID,
        sessionId: test.first.id,
        value: 'same',
      });
      expect(unknown.statusCode).toBe(404);
    });
  });

  it('keeps the health data out of the logs, refusals and failures included', async () => {
    const lines: string[] = [];
    let clock = NOW;
    const test = await buildTestApp({
      logLevel: 'info',
      loggerStream: { write: (line) => void lines.push(line) },
      dbOptions: { now: () => (clock += 1_000) },
    });
    const program = test.db.training.createProgram({
      title: 'Remise en forme',
      goal: 'Courir',
      startDay: '2026-12-14',
      weeks: 4,
      phases: [{ name: 'Reprise', startWeek: 1, endWeek: 4 }],
      sessions: [gym()],
    });
    const session = test.db.training.week(program.id, 1)[0];
    const created = await inject(test, 'POST', '/training/pains', {
      zone: 'Genou zqxjkv',
      description: 'Douleur zqxjkv sous la rotule',
    });
    const pain = trainingPainSchema.parse(created.json());
    await inject(test, 'POST', `/training/sessions/${session?.id ?? ''}/feedback`, {
      difficulty: 7,
      form: 'tired',
      note: 'Mal zqxjkv',
      pains: [{ painId: pain.id, value: 6 }],
    });
    // A refusal: its message stays out too.
    const refused = await inject(test, 'POST', '/training/pains', {
      zone: 'zqxjkv'.repeat(20),
    });
    expect(refused.statusCode).toBe(400);
    // A failure of the base, whose message would hold what the owner wrote.
    test.db.training.createPain = () => {
      throw new Error('SQLITE_ERROR: insert values (Genou zqxjkv)');
    };
    const failed = await inject(test, 'POST', '/training/pains', { zone: 'Genou zqxjkv' });
    expect(failed.statusCode).toBe(500);
    expect(failed.body).not.toContain('zqxjkv');
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).not.toContain('zqxjkv');
  });
});
