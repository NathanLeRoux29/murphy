import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import {
  MAX_EXERCISES_PER_SESSION,
  MAX_SESSIONS_PER_WEEK,
  MAX_SETS_PER_EXERCISE,
  MAX_TRAINING_PAINS,
  type TrainingPlannedSession,
  type TrainingSessionDetail,
} from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client';
import * as schema from './schema';
import { createTrainingProgramStore } from './training';
import { createTrainingPainStore } from './trainingPains';
import { createTrainingProfileStore } from './trainingProfile';
import { moveOutsideWeek, TrainingError, type TrainingRefusal } from './trainingError';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** An entry of the catalog, as a session names it: no row of `exercises` behind it yet (#326). */
const CATALOG_ID = '00000000-0000-4000-8000-00000000cafe';
const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

function makeIds() {
  let counter = 0;
  return () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
}

/** The item at `index`, which the test knows is there. */
function nth<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`No item at ${String(index)}.`);
  return item;
}

/** The training error `fn` throws; any other error is thrown again. */
function refusal(fn: () => unknown): TrainingRefusal {
  try {
    fn();
  } catch (error) {
    if (error instanceof TrainingError) return error.reason;
    throw error;
  }
  throw new Error('Not refused.');
}

/** The reason and the message of the training error `fn` throws. */
function refused(fn: () => unknown): { reason: TrainingRefusal; message: string } {
  try {
    fn();
  } catch (error) {
    if (error instanceof TrainingError) return { reason: error.reason, message: error.message };
    throw error;
  }
  throw new Error('Not refused.');
}

const DAY_FULL = 'Un jour compte 2 séances au plus.';
const WEEK_FULL = 'Une semaine compte 14 séances au plus.';
const EXERCISES_FULL = 'Une séance compte 20 exercices au plus.';
const SAME_EXERCISE_TWICE =
  "Un exercice ne figure qu'une fois par séance : ajoute-lui plutôt des séries.";
const SETS_FULL = 'Un exercice compte 20 séries au plus.';

/** A gym session planned on Monday 14 December 2026, the first day of the program. */
function gym(overrides: Partial<TrainingPlannedSession> = {}): TrainingPlannedSession {
  return {
    type: 'gym',
    title: 'Salle · bas du corps',
    day: '2026-12-14',
    time: '18:30',
    plannedMinutes: 60,
    why: 'Le renfo du genou.',
    exercises: [
      {
        exerciseId: CATALOG_ID,
        name: 'Squat avec haltères',
        sets: 3,
        reps: 10,
        durationSeconds: null,
        loadKg: 16.05,
        restSeconds: 90,
        painTip: null,
      },
      {
        exerciseId: null,
        name: 'Gainage',
        sets: 3,
        reps: null,
        durationSeconds: 45,
        loadKg: null,
        restSeconds: 60,
        painTip: 'Garde le bassin neutre.',
      },
    ],
    runBlocks: [],
    ...overrides,
  };
}

/** A run planned on Thursday 17 December 2026. */
function run(overrides: Partial<TrainingPlannedSession> = {}): TrainingPlannedSession {
  return {
    type: 'run',
    title: 'Footing',
    day: '2026-12-17',
    time: null,
    plannedMinutes: 45,
    why: null,
    exercises: [],
    runBlocks: [
      {
        label: 'Footing',
        durationSeconds: 2_700,
        distanceMeters: null,
        repetitions: null,
        paceMinSecondsPerKm: 390,
        paceMaxSecondsPerKm: 420,
        expectedFeeling: 'Tu peux parler',
      },
    ],
    ...overrides,
  };
}

/** A program of four weeks from Monday 14 December 2026, its first week a gym session and a run. */
function programInput(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Remise en forme',
    goal: 'Courir un trail de 25 km',
    startDay: '2026-12-14',
    weeks: 4,
    phases: [{ name: 'Reprise', startWeek: 1, endWeek: 4 }],
    sessions: [gym(), run()],
    ...overrides,
  };
}

const profileInput = {
  goal: '  Remise en forme,​ puis un trail ',
  level: 'beginner' as const,
  availability: {
    sessionsPerWeek: 4,
    maxWeekdayMinutes: 60,
    maxWeekendMinutes: 120,
    excludedWeekdays: [3],
  },
};

describe('TrainingStore', () => {
  let db: Db;
  let clock: number;

  beforeEach(() => {
    clock = Date.parse('2026-12-14T08:00:00.000Z');
    db = createDb(':memory:', {
      migrationsFolder,
      // Every write moves the clock: the writes never share an instant.
      now: () => (clock += 1_000),
      newId: makeIds(),
    });
  });
  afterEach(() => {
    db.close();
  });

  /** The active program created from `programInput`, and its sessions of the first week. */
  function seedProgram(overrides: Record<string, unknown> = {}) {
    const program = db.training.createProgram(programInput(overrides));
    const sessions = db.training.week(program.id, 1);
    return { program, gym: nth(sessions, 0), run: nth(sessions, 1) };
  }

  function session(id: string): TrainingSessionDetail {
    const read = db.training.getSession(id);
    if (read === undefined) throw new Error('No session.');
    return read;
  }

  describe('the profile', () => {
    it('has none at first', () => {
      expect(db.training.getProfile()).toBeUndefined();
    });

    it('is created with its defaults, its texts cleaned, then replaced whole', () => {
      const created = db.training.putProfile(profileInput);
      expect(created).toMatchObject({
        goal: 'Remise en forme, puis un trail',
        goalDay: null,
        equipment: [],
        reviewWeekday: 0,
        reviewTime: '19:00',
      });
      expect(db.training.getProfile()).toEqual(created);
      const replaced = db.training.putProfile({
        ...profileInput,
        equipment: ['salle', ' haltères 4–12 kg '],
      });
      expect(replaced.equipment).toEqual(['salle', 'haltères 4–12 kg']);
      expect(replaced.goal).toBe('Remise en forme, puis un trail');
      expect(replaced.updatedAt > created.updatedAt).toBe(true);
    });

    it('changes one field, the others kept', () => {
      db.training.putProfile(profileInput);
      const changed = db.training.updateProfile({ reviewWeekday: 6, reviewTime: '09:00' });
      expect(changed).toMatchObject({ reviewWeekday: 6, reviewTime: '09:00', level: 'beginner' });
    });

    it('refuses a change without a profile, and a profile the schema refuses', () => {
      expect(refusal(() => db.training.updateProfile({ level: 'advanced' }))).toBe('not_found');
      expect(refusal(() => db.training.putProfile({ ...profileInput, goal: ' ' }))).toBe('invalid');
      db.training.putProfile(profileInput);
      // Six days excluded leave room for two sessions only.
      expect(
        refusal(() =>
          db.training.updateProfile({
            availability: { ...profileInput.availability, excludedWeekdays: [0, 1, 2, 3, 4, 5] },
          }),
        ),
      ).toBe('invalid');
    });
  });

  describe('the pains', () => {
    it('creates a pain, its empty fields read as none', () => {
      const pain = db.training.createPain({
        zone: ' Genou droit ',
        description: '',
        since: 'Depuis 6 mois',
        trigger: null,
      });
      expect(pain).toMatchObject({
        zone: 'Genou droit',
        description: null,
        since: 'Depuis 6 mois',
        trigger: null,
        status: 'active',
      });
      expect(db.training.getPain(pain.id)).toEqual(pain);
    });

    it('lists the active pains first, then the resolved ones, each the oldest first', () => {
      const knee = db.training.createPain({ zone: 'Genou droit' });
      const back = db.training.createPain({ zone: 'Bas du dos' });
      const ankle = db.training.createPain({ zone: 'Cheville' });
      db.training.updatePain(knee.id, { status: 'resolved' });
      expect(db.training.listPains().map((pain) => pain.id)).toEqual([back.id, ankle.id, knee.id]);
    });

    it(`follows ${String(MAX_TRAINING_PAINS)} active pains at most, the resolved ones aside`, () => {
      const first = db.training.createPain({ zone: 'Zone 0' });
      db.training.updatePain(first.id, { status: 'resolved' });
      for (let i = 1; i <= MAX_TRAINING_PAINS; i++) {
        db.training.createPain({ zone: `Zone ${String(i)}` });
      }
      expect(db.training.listPains()).toHaveLength(MAX_TRAINING_PAINS + 1);
      expect(refusal(() => db.training.createPain({ zone: 'Une de trop' }))).toBe('full');
      // Opened again, a resolved pain counts again: refused too.
      expect(refusal(() => db.training.updatePain(first.id, { status: 'active' }))).toBe('full');
      expect(db.training.getPain(first.id)?.status).toBe('resolved');
    });

    it('changes a pain, closes it, and refuses an unknown one or an empty zone', () => {
      const pain = db.training.createPain({ zone: 'Genou droit', since: 'Depuis 6 mois' });
      expect(
        db.training.updatePain(pain.id, { since: '', trigger: 'Les escaliers' }),
      ).toMatchObject({ since: null, trigger: 'Les escaliers', status: 'active' });
      expect(db.training.updatePain(pain.id, { status: 'resolved' }).status).toBe('resolved');
      expect(refusal(() => db.training.updatePain(UNKNOWN_ID, { zone: 'Dos' }))).toBe('not_found');
      expect(refusal(() => db.training.updatePain(pain.id, { zone: ' ' }))).toBe('invalid');
    });

    it('reads the history of a pain, the oldest reading first; none for an unknown pain', () => {
      const pain = db.training.createPain({ zone: 'Genou droit' });
      expect(db.training.painHistory(pain.id)).toEqual({ pain, logs: [] });
      expect(db.training.painHistory(UNKNOWN_ID)).toBeUndefined();
    });
  });

  describe('the programs', () => {
    it('creates the active program with its first week, the exercises in order', () => {
      const { program, gym: first, run: second } = seedProgram();
      expect(program).toMatchObject({ title: 'Remise en forme', status: 'active', weeks: 4 });
      expect(first).toMatchObject({
        programId: program.id,
        weekNumber: 1,
        day: '2026-12-14',
        status: 'planned',
        originalDay: null,
        setLogs: [],
        runLog: null,
        feedback: null,
      });
      expect(first.exercises.map((exercise) => [exercise.position, exercise.name])).toEqual([
        [0, 'Squat avec haltères'],
        [1, 'Gainage'],
      ]);
      // The load keeps its 50 grams; the entry of the catalog is kept without a row behind it.
      expect(nth(first.exercises, 0)).toMatchObject({ exerciseId: CATALOG_ID, loadKg: 16.05 });
      expect(second.runBlocks).toHaveLength(1);
    });

    it('keeps one active program: a new one archives the one before', () => {
      const { program: first } = seedProgram();
      const second = db.training.createProgram(programInput({ title: 'Trail' }));
      expect(db.training.activeProgram()?.id).toBe(second.id);
      expect(db.training.getProgram(first.id)?.status).toBe('archived');
    });

    it('never refuses a new program for the archived ones', () => {
      for (let i = 0; i < 25; i++) {
        db.training.createProgram(programInput({ title: `Programme ${String(i)}` }));
      }
      expect(db.training.activeProgram()?.title).toBe('Programme 24');
    });

    it('refuses a first week outside its days', () => {
      expect(
        refusal(() =>
          db.training.createProgram(programInput({ sessions: [gym({ day: '2026-12-21' })] })),
        ),
      ).toBe('invalid');
      expect(refusal(() => db.training.createProgram(programInput({ weeks: 2 })))).toBe('invalid');
      expect(db.training.activeProgram()).toBeUndefined();
    });

    it('refuses a first week past its caps, with the message of the cap', () => {
      expect(
        refused(() => db.training.createProgram(programInput({ sessions: [gym(), gym(), gym()] }))),
      ).toEqual({ reason: 'full', message: DAY_FULL });
      const fifteen = Array.from({ length: MAX_SESSIONS_PER_WEEK + 1 }, (_, i) =>
        gym({ day: `2026-12-${String(14 + (i % 7))}` }),
      );
      expect(refused(() => db.training.createProgram(programInput({ sessions: fifteen })))).toEqual(
        { reason: 'full', message: WEEK_FULL },
      );
      const exercise = nth(gym().exercises, 1);
      const many = Array.from({ length: MAX_EXERCISES_PER_SESSION + 1 }, () => exercise);
      expect(
        refused(() =>
          db.training.createProgram(programInput({ sessions: [gym({ exercises: many })] })),
        ),
      ).toEqual({ reason: 'full', message: EXERCISES_FULL });
      const squat = nth(gym().exercises, 0);
      const tooManySets = gym({ exercises: [{ ...squat, sets: MAX_SETS_PER_EXERCISE + 1 }] });
      expect(
        refused(() => db.training.createProgram(programInput({ sessions: [tooManySets] }))),
      ).toEqual({ reason: 'full', message: SETS_FULL });
      expect(db.training.activeProgram()).toBeUndefined();
    });

    it('refuses the same exercise of the catalog twice in a session', () => {
      const squat = nth(gym().exercises, 0);
      const twice = gym({ exercises: [squat, { ...squat, loadKg: 20 }] });
      expect(refused(() => db.training.createProgram(programInput({ sessions: [twice] })))).toEqual(
        { reason: 'invalid', message: SAME_EXERCISE_TWICE },
      );
      const { program } = seedProgram();
      expect(
        refused(() => db.training.planSessions(program.id, 2, [{ ...twice, day: '2026-12-21' }])),
      ).toEqual({ reason: 'invalid', message: SAME_EXERCISE_TWICE });
      // Two free exercises may share their lack of an entry.
      const gainage = nth(gym().exercises, 1);
      db.training.planSessions(program.id, 2, [
        gym({ day: '2026-12-21', exercises: [gainage, gainage] }),
      ]);
    });

    it('plans the sessions of another week, within its days and its caps', () => {
      const { program } = seedProgram();
      db.training.planSessions(program.id, 2, [gym({ day: '2026-12-21' })]);
      expect(db.training.week(program.id, 2).map((planned) => planned.day)).toEqual(['2026-12-21']);
      expect(
        refusal(() => db.training.planSessions(program.id, 2, [gym({ day: '2026-12-14' })])),
      ).toBe('invalid');
      expect(
        refusal(() =>
          db.training.planSessions(program.id, 2, [
            gym({ day: '2026-12-21' }),
            gym({ day: '2026-12-21' }),
          ]),
        ),
      ).toBe('full');
      expect(refusal(() => db.training.planSessions(program.id, 5, [gym()]))).toBe('not_found');
      expect(refusal(() => db.training.planSessions(program.id, 0, [gym()]))).toBe('not_found');
      expect(refusal(() => db.training.planSessions(program.id, 1.5, [gym()]))).toBe('not_found');
      expect(refusal(() => db.training.planSessions(UNKNOWN_ID, 1, [gym()]))).toBe('not_found');
    });

    it('caps a week at 14 sessions, those already planned counted', () => {
      const { program } = seedProgram();
      const days = (count: number) =>
        Array.from({ length: count }, (_, i) => gym({ day: `2026-12-${String(21 + (i % 7))}` }));
      db.training.planSessions(program.id, 2, days(MAX_SESSIONS_PER_WEEK - 1));
      expect(
        refused(() =>
          db.training.planSessions(program.id, 2, [
            gym({ day: '2026-12-27' }),
            gym({ day: '2026-12-27' }),
          ]),
        ),
      ).toEqual({ reason: 'full', message: WEEK_FULL });
      db.training.planSessions(program.id, 2, [gym({ day: '2026-12-27' })]);
      expect(db.training.week(program.id, 2)).toHaveLength(MAX_SESSIONS_PER_WEEK);
    });

    it('leaves a skipped session out of the two of its day', () => {
      const { program, gym: planned } = seedProgram();
      const [other] = db.training.planSessions(program.id, 1, [gym()]);
      db.training.reschedule(planned.id, { action: 'skip' });
      db.training.planSessions(program.id, 1, [gym()]);
      expect(
        db.training.week(program.id, 1).filter((read) => read.day === '2026-12-14'),
      ).toHaveLength(3);
      // Moved onto a day whose two sessions are planned: refused; one skipped there: taken.
      expect(
        refusal(() => db.training.reschedule(planned.id, { action: 'move', day: '2026-12-14' })),
      ).toBe('full');
      db.training.reschedule(other?.id ?? '', { action: 'skip' });
      expect(db.training.reschedule(planned.id, { action: 'move', day: '2026-12-14' }).status).toBe(
        'planned',
      );
    });

    it('refuses to plan a week of an archived program', () => {
      const { program } = seedProgram();
      db.training.createProgram(programInput());
      expect(
        refusal(() => db.training.planSessions(program.id, 2, [gym({ day: '2026-12-21' })])),
      ).toBe('conflict');
    });

    it('reads the current week from the day: the first before the start, the last after the end', () => {
      seedProgram();
      expect(db.training.currentWeek('2026-12-01')).toBe(1);
      expect(db.training.currentWeek('2026-12-20')).toBe(1);
      expect(db.training.currentWeek('2026-12-21')).toBe(2);
      expect(db.training.currentWeek('2027-01-10')).toBe(4);
      expect(db.training.currentWeek('2027-06-01')).toBe(4);
    });

    it('reads no current week without a program', () => {
      expect(db.training.currentWeek('2026-12-14')).toBeUndefined();
    });
  });

  describe('a session done', () => {
    it('logs a set, and replaces it when the same set comes again', () => {
      const { gym: planned } = seedProgram();
      const squat = nth(planned.exercises, 0);
      db.training.logSet(planned.id, {
        sessionExerciseId: squat.id,
        setNumber: 1,
        reps: 10,
        loadKg: 16,
        durationSeconds: null,
      });
      const again = db.training.logSet(planned.id, {
        sessionExerciseId: squat.id,
        setNumber: 1,
        reps: 8,
        loadKg: 16.05,
        durationSeconds: null,
        at: '2026-12-14T18:40:00.000Z',
      });
      expect(again).toMatchObject({ reps: 8, loadKg: 16.05, at: '2026-12-14T18:40:00.000Z' });
      const read = session(planned.id);
      expect(read.setLogs).toEqual([again]);
      // A set does not end the session.
      expect(read.status).toBe('planned');
    });

    it('refuses a set of an exercise of another session, or of a session unknown or skipped', () => {
      const { gym: planned, run: other } = seedProgram();
      const set = {
        sessionExerciseId: nth(planned.exercises, 0).id,
        setNumber: 1,
        reps: 10,
        loadKg: null,
        durationSeconds: null,
      };
      expect(refusal(() => db.training.logSet(other.id, set))).toBe('not_found');
      expect(refusal(() => db.training.logSet(UNKNOWN_ID, set))).toBe('not_found');
      // The squat plans three sets: a fourth is refused.
      expect(refused(() => db.training.logSet(planned.id, { ...set, setNumber: 4 }))).toEqual({
        reason: 'invalid',
        message: 'Cet exercice prévoit 3 séries : la série 4 ne se note pas.',
      });
      db.training.reschedule(planned.id, { action: 'skip' });
      expect(refusal(() => db.training.logSet(planned.id, set))).toBe('conflict');
    });

    it('notes a run, which ends the session; noted again, it is replaced', () => {
      const { run: planned } = seedProgram();
      db.training.logRun(planned.id, {
        distanceMeters: 7_400,
        durationSeconds: 2_780,
        elevationGainMeters: 40,
        intervalsDone: null,
        note: 'Genou ok',
      });
      const read = db.training.logRun(planned.id, {
        distanceMeters: 7_500,
        durationSeconds: 2_800,
        elevationGainMeters: null,
        intervalsDone: null,
        note: '',
      });
      expect(read.status).toBe('done');
      expect(read.runLog).toEqual({
        sessionId: planned.id,
        distanceMeters: 7_500,
        durationSeconds: 2_800,
        elevationGainMeters: null,
        intervalsDone: null,
        note: null,
      });
    });

    it('refuses a run on a session that is not a run', () => {
      const { gym: planned } = seedProgram();
      expect(
        refusal(() =>
          db.training.logRun(planned.id, {
            distanceMeters: null,
            durationSeconds: 60,
            elevationGainMeters: null,
            intervalsDone: null,
            note: null,
          }),
        ),
      ).toBe('conflict');
    });

    it('takes the feeling and the pains during, which ends the session; given again, replaced', () => {
      const { gym: planned } = seedProgram();
      const knee = db.training.createPain({ zone: 'Genou droit' });
      const back = db.training.createPain({ zone: 'Bas du dos' });
      db.training.giveFeedback(planned.id, {
        difficulty: 7,
        form: 'normal',
        note: 'Dur',
        pains: [
          { painId: knee.id, value: 2 },
          { painId: back.id, value: 4 },
        ],
      });
      const read = db.training.giveFeedback(planned.id, {
        difficulty: 6,
        form: 'fresh',
        note: null,
        pains: [{ painId: knee.id, value: 3 }],
      });
      expect(read.status).toBe('done');
      expect(read.feedback).toMatchObject({ sessionId: planned.id, difficulty: 6, form: 'fresh' });
      expect(db.training.painHistory(knee.id)?.logs).toEqual([
        expect.objectContaining({ moment: 'during', value: 3, sessionId: planned.id }),
      ]);
      expect(db.training.painHistory(back.id)?.logs).toEqual([]);
    });

    it('notes neither a run nor a feeling on a skipped session', () => {
      const { gym: planned, run: running } = seedProgram();
      db.training.reschedule(planned.id, { action: 'skip' });
      db.training.reschedule(running.id, { action: 'skip' });
      expect(refusal(() => db.training.logRun(running.id, { durationSeconds: 60 }))).toBe(
        'conflict',
      );
      expect(
        refusal(() => db.training.giveFeedback(planned.id, { difficulty: 5, form: 'normal' })),
      ).toBe('conflict');
    });

    it('takes a set, a run and a feeling sent late on a session of an archived program', () => {
      const { gym: planned, run: running } = seedProgram();
      db.training.createProgram(programInput({ title: 'Trail' }));
      db.training.logSet(planned.id, {
        sessionExerciseId: nth(planned.exercises, 0).id,
        setNumber: 1,
        reps: 10,
      });
      expect(db.training.logRun(running.id, { durationSeconds: 60 }).status).toBe('done');
      expect(
        db.training.giveFeedback(planned.id, { difficulty: 5, form: 'normal' }).setLogs,
      ).toHaveLength(1);
    });

    it('drops the answer of the next morning of a pain the feeling given again leaves out', () => {
      const { gym: planned } = seedProgram();
      const knee = db.training.createPain({ zone: 'Genou droit' });
      const back = db.training.createPain({ zone: 'Bas du dos' });
      db.training.giveFeedback(planned.id, {
        difficulty: 5,
        form: 'normal',
        pains: [
          { painId: knee.id, value: 2 },
          { painId: back.id, value: 3 },
        ],
      });
      for (const pain of [knee, back]) {
        db.training.answerNextMorning({ painId: pain.id, sessionId: planned.id, value: 'same' });
      }
      db.training.giveFeedback(planned.id, {
        difficulty: 5,
        form: 'normal',
        pains: [{ painId: back.id, value: 3 }],
      });
      expect(db.training.painHistory(knee.id)?.logs).toEqual([]);
      // The pain kept keeps its answer; its reading during, given again, comes after it.
      expect(db.training.painHistory(back.id)?.logs.map((log) => log.moment)).toEqual([
        'next_morning',
        'during',
      ]);
    });

    it('shows the pains during the session in its detail', () => {
      const { gym: planned } = seedProgram();
      const knee = db.training.createPain({ zone: 'Genou droit' });
      const read = db.training.giveFeedback(planned.id, {
        difficulty: 5,
        form: 'normal',
        pains: [{ painId: knee.id, value: 3 }],
      });
      expect(read.painsDuring).toEqual([{ painId: knee.id, value: 3 }]);
      expect(seedProgram().gym.painsDuring).toEqual([]);
    });

    it('refuses a feeling with an unknown pain, writing nothing', () => {
      const { gym: planned } = seedProgram();
      expect(
        refusal(() =>
          db.training.giveFeedback(planned.id, {
            difficulty: 6,
            form: 'fresh',
            note: null,
            pains: [{ painId: UNKNOWN_ID, value: 3 }],
          }),
        ),
      ).toBe('not_found');
      expect(session(planned.id)).toMatchObject({ status: 'planned', feedback: null });
    });
  });

  describe('moving, postponing and skipping a session', () => {
    it('moves a session within its week, keeping the day it was first planned on', () => {
      const { gym: planned } = seedProgram();
      const moved = db.training.reschedule(planned.id, {
        action: 'move',
        day: '2026-12-15',
        time: '07:00',
      });
      expect(moved).toMatchObject({ day: '2026-12-15', time: '07:00', originalDay: '2026-12-14' });
      const again = db.training.reschedule(planned.id, {
        action: 'move',
        day: '2026-12-16',
        time: null,
      });
      expect(again.originalDay).toBe('2026-12-14');
      // Back on its own day, it is moved no more.
      const back = db.training.reschedule(planned.id, {
        action: 'move',
        day: '2026-12-14',
        time: '18:30',
      });
      expect(back.originalDay).toBeNull();
    });

    it('keeps the hour of a session moved without one; `null` takes it away', () => {
      const { gym: planned } = seedProgram();
      expect(db.training.reschedule(planned.id, { action: 'move', day: '2026-12-15' }).time).toBe(
        '18:30',
      );
      expect(
        db.training.reschedule(planned.id, { action: 'move', day: '2026-12-16', time: null }).time,
      ).toBeNull();
    });

    it('refuses a move out of its week, or to a day that holds two sessions', () => {
      const { gym: planned, run: other } = seedProgram();
      expect(
        refused(() =>
          db.training.reschedule(planned.id, { action: 'move', day: '2026-12-21', time: null }),
        ),
      ).toEqual({
        reason: 'invalid',
        message: 'Une séance se déplace dans sa semaine, du lundi 14 au dimanche 20 décembre.',
      });
      db.training.reschedule(other.id, { action: 'move', day: '2026-12-15', time: null });
      db.training.planSessions(other.programId, 1, [gym({ day: '2026-12-15' })]);
      expect(
        refusal(() =>
          db.training.reschedule(planned.id, { action: 'move', day: '2026-12-15', time: null }),
        ),
      ).toBe('full');
    });

    it('never moves, postpones nor skips a session done', () => {
      const { run: planned } = seedProgram();
      db.training.giveFeedback(planned.id, {
        difficulty: 5,
        form: 'normal',
        note: null,
        pains: [],
      });
      for (const change of [
        { action: 'move', day: '2026-12-18', time: null },
        { action: 'postpone' },
        { action: 'skip' },
      ] as const) {
        expect(refusal(() => db.training.reschedule(planned.id, change))).toBe('conflict');
      }
      expect(session(planned.id)).toMatchObject({ day: '2026-12-17', status: 'done' });
    });

    it('postpones a session to the same day of the week after, at the same hour', () => {
      const { gym: planned } = seedProgram();
      const postponed = db.training.reschedule(planned.id, { action: 'postpone' });
      expect(postponed).toMatchObject({
        weekNumber: 2,
        day: '2026-12-21',
        time: '18:30',
        originalDay: '2026-12-14',
        status: 'planned',
      });
      expect(db.training.week(planned.programId, 1).map((read) => read.id)).not.toContain(
        planned.id,
      );
    });

    it('keeps the day first planned on after two postponements', () => {
      const { gym: planned } = seedProgram();
      db.training.reschedule(planned.id, { action: 'postpone' });
      expect(db.training.reschedule(planned.id, { action: 'postpone' })).toMatchObject({
        weekNumber: 3,
        day: '2026-12-28',
        originalDay: '2026-12-14',
      });
    });

    it('refuses to postpone onto a day or a week already full', () => {
      const { program, gym: planned } = seedProgram();
      db.training.planSessions(program.id, 2, [
        gym({ day: '2026-12-21' }),
        gym({ day: '2026-12-21' }),
      ]);
      expect(refused(() => db.training.reschedule(planned.id, { action: 'postpone' }))).toEqual({
        reason: 'full',
        message: DAY_FULL,
      });
      const rest = Array.from({ length: MAX_SESSIONS_PER_WEEK - 2 }, (_, i) =>
        gym({ day: `2026-12-${String(22 + (i % 6))}` }),
      );
      db.training.planSessions(program.id, 2, rest);
      const [, running] = db.training.week(program.id, 1);
      expect(
        refused(() => db.training.reschedule(running?.id ?? '', { action: 'postpone' })),
      ).toEqual({
        reason: 'full',
        message: WEEK_FULL,
      });
    });

    it('refuses to postpone past the last week of the program', () => {
      const { program } = seedProgram({
        weeks: 1,
        phases: [{ name: 'Reprise', startWeek: 1, endWeek: 1 }],
      });
      const planned = nth(db.training.week(program.id, 1), 0);
      expect(refusal(() => db.training.reschedule(planned.id, { action: 'postpone' }))).toBe(
        'conflict',
      );
    });

    it('skips a session; moved again, a skipped one is planned again', () => {
      const { gym: planned } = seedProgram();
      expect(db.training.reschedule(planned.id, { action: 'skip' }).status).toBe('skipped');
      expect(
        db.training.reschedule(planned.id, { action: 'move', day: '2026-12-19', time: null })
          .status,
      ).toBe('planned');
    });

    it('refuses to change a session of an archived program, or an unknown one', () => {
      const { gym: planned } = seedProgram();
      db.training.createProgram(programInput());
      expect(refusal(() => db.training.reschedule(planned.id, { action: 'skip' }))).toBe(
        'conflict',
      );
      expect(refusal(() => db.training.reschedule(UNKNOWN_ID, { action: 'skip' }))).toBe(
        'not_found',
      );
    });
  });

  describe('the history and the progress', () => {
    it('lists the sessions done of the active program by week, the latest week first', () => {
      const { program, gym: first, run: second } = seedProgram();
      const [later] = db.training.planSessions(program.id, 2, [gym({ day: '2026-12-22' })]);
      db.training.giveFeedback(first.id, { difficulty: 7, form: 'normal', note: null, pains: [] });
      db.training.logRun(second.id, {
        distanceMeters: null,
        durationSeconds: 1_800,
        elevationGainMeters: null,
        intervalsDone: null,
        note: null,
      });
      db.training.giveFeedback(later?.id ?? '', {
        difficulty: 5,
        form: 'fresh',
        note: null,
        pains: [],
      });
      const history = db.training.history();
      expect(history.map((week) => [week.weekNumber, week.plannedSessions])).toEqual([
        [2, 1],
        [1, 2],
      ]);
      expect(nth(history, 1).sessions.map((done) => [done.id, done.feedback?.difficulty])).toEqual([
        [first.id, 7],
        [second.id, undefined],
      ]);
    });

    it('gives each session done in detail: sets, run, feeling and pains during', () => {
      const { program, gym: first, run: second } = seedProgram();
      db.training.planSessions(program.id, 1, [gym({ day: '2026-12-15' })]);
      const knee = db.training.createPain({ zone: 'Genou droit' });
      db.training.logSet(first.id, {
        sessionExerciseId: nth(first.exercises, 0).id,
        setNumber: 1,
        reps: 10,
        loadKg: 16,
      });
      db.training.giveFeedback(first.id, {
        difficulty: 7,
        form: 'normal',
        pains: [{ painId: knee.id, value: 2 }],
      });
      db.training.logRun(second.id, { durationSeconds: 1_800 });
      const [week] = db.training.history();
      // Three sessions planned that week, two done.
      expect(week?.plannedSessions).toBe(3);
      expect(week?.sessions.map((done) => done.id)).toEqual([first.id, second.id]);
      expect(week?.sessions[0]).toEqual(session(first.id));
      expect(week?.sessions[0]?.painsDuring).toEqual([{ painId: knee.id, value: 2 }]);
      expect(week?.sessions[0]?.setLogs).toHaveLength(1);
      expect(week?.sessions[1]?.runLog?.durationSeconds).toBe(1_800);
    });

    it('keeps the sets of two sessions done apart, and counts a skipped one as planned', () => {
      const { program, gym: first, run: second } = seedProgram();
      const [third] = db.training.planSessions(program.id, 1, [gym({ day: '2026-12-16' })]);
      const [skipped] = db.training.planSessions(program.id, 1, [gym({ day: '2026-12-18' })]);
      db.training.reschedule(skipped?.id ?? '', { action: 'skip' });
      for (const [done, reps] of [
        [first, 8],
        [third, 12],
      ] as const) {
        for (const setNumber of [1, 2]) {
          db.training.logSet(done?.id ?? '', {
            sessionExerciseId: done?.exercises[0]?.id ?? '',
            setNumber,
            reps,
          });
        }
        db.training.giveFeedback(done?.id ?? '', { difficulty: 5, form: 'normal' });
      }
      const [week] = db.training.history();
      // Four sessions planned, the skipped one included; two done.
      expect(week?.plannedSessions).toBe(4);
      expect(week?.sessions.map((done) => [done.id, done.setLogs.map((set) => set.reps)])).toEqual([
        [first.id, [8, 8]],
        [third?.id, [12, 12]],
      ]);
      for (const done of week?.sessions ?? []) {
        const ids = new Set(done.exercises.map((exercise) => exercise.id));
        expect(done.setLogs.every((set) => ids.has(set.sessionExerciseId))).toBe(true);
      }
      expect(second.status).toBe('planned');
    });

    it('holds the sessions of the active program alone', () => {
      const { gym: first } = seedProgram();
      db.training.giveFeedback(first.id, { difficulty: 7, form: 'normal' });
      db.training.createProgram(programInput({ title: 'Trail' }));
      expect(db.training.history()).toEqual([]);
    });

    it('has no history without a program, and leaves out the sessions not done', () => {
      expect(db.training.history()).toEqual([]);
      seedProgram();
      expect(db.training.history()).toEqual([]);
    });

    it('reads the workload of an exercise session by session, the oldest first', () => {
      const { program, gym: first } = seedProgram();
      const [later] = db.training.planSessions(program.id, 2, [gym({ day: '2026-12-21' })]);
      const log = (sessionId: string, exerciseId: string, setNumber: number, loadKg: number) =>
        db.training.logSet(sessionId, {
          sessionExerciseId: exerciseId,
          setNumber,
          reps: 10,
          loadKg,
          durationSeconds: null,
        });
      log(first.id, nth(first.exercises, 0).id, 1, 16);
      log(first.id, nth(first.exercises, 0).id, 2, 18);
      const second = session(later?.id ?? '');
      log(second.id, nth(second.exercises, 0).id, 1, 20);
      expect(db.training.exerciseProgress(CATALOG_ID)).toEqual({
        exerciseId: CATALOG_ID,
        name: 'Squat avec haltères',
        points: [
          {
            sessionId: first.id,
            day: '2026-12-14',
            sets: 2,
            reps: 20,
            workloadKg: 340,
            maxLoadKg: 18,
          },
          {
            sessionId: second.id,
            day: '2026-12-21',
            sets: 1,
            reps: 10,
            workloadKg: 200,
            maxLoadKg: 20,
          },
        ],
      });
    });

    it('leaves the skipped sessions out of the progress', () => {
      const { program, gym: first } = seedProgram();
      const [later] = db.training.planSessions(program.id, 2, [gym({ day: '2026-12-21' })]);
      const laterSession = session(later?.id ?? '');
      for (const [sessionId, exerciseId] of [
        [first.id, nth(first.exercises, 0).id],
        [laterSession.id, nth(laterSession.exercises, 0).id],
      ] as const) {
        db.training.logSet(sessionId, { sessionExerciseId: exerciseId, setNumber: 1, reps: 10 });
      }
      db.training.reschedule(laterSession.id, { action: 'skip' });
      expect(
        db.training.exerciseProgress(CATALOG_ID)?.points.map((point) => point.sessionId),
      ).toEqual([first.id]);
    });

    it('follows an exercise across programs, named as the latest session names it', () => {
      const { gym: first } = seedProgram();
      db.training.logSet(first.id, {
        sessionExerciseId: nth(first.exercises, 0).id,
        setNumber: 1,
        reps: 10,
      });
      const renamed = gym({ day: '2027-01-04' });
      renamed.exercises = [{ ...nth(renamed.exercises, 0), name: 'Squat gobelet' }];
      const next = db.training.createProgram(
        programInput({ startDay: '2027-01-04', sessions: [renamed] }),
      );
      const [later] = db.training.week(next.id, 1);
      db.training.logSet(later?.id ?? '', {
        sessionExerciseId: later?.exercises[0]?.id ?? '',
        setNumber: 1,
        reps: 12,
      });
      const progress = db.training.exerciseProgress(CATALOG_ID);
      expect(progress?.name).toBe('Squat gobelet');
      expect(progress?.points.map((point) => point.day)).toEqual(['2026-12-14', '2027-01-04']);
    });

    it('keeps the point of a session whose exercise had all its sets done', () => {
      const { program } = seedProgram();
      const full = gym({ day: '2026-12-21' });
      full.exercises = [{ ...nth(full.exercises, 0), sets: MAX_SETS_PER_EXERCISE }];
      const [planned] = db.training.planSessions(program.id, 2, [full]);
      for (let setNumber = 1; setNumber <= MAX_SETS_PER_EXERCISE; setNumber++) {
        db.training.logSet(planned?.id ?? '', {
          sessionExerciseId: planned?.exercises[0]?.id ?? '',
          setNumber,
          reps: 10,
        });
      }
      expect(db.training.exerciseProgress(CATALOG_ID)?.points).toEqual([
        expect.objectContaining({ sets: MAX_SETS_PER_EXERCISE }),
      ]);
    });

    it('knows no progress of an exercise no session holds', () => {
      expect(db.training.exerciseProgress(UNKNOWN_ID)).toBeUndefined();
    });
  });

  describe('the answer of the next morning', () => {
    it('reads the trend of a pain after a session; answered again, replaced', () => {
      const { gym: planned } = seedProgram();
      const knee = db.training.createPain({ zone: 'Genou droit' });
      db.training.giveFeedback(planned.id, {
        difficulty: 5,
        form: 'normal',
        pains: [{ painId: knee.id, value: 2 }],
      });
      db.training.answerNextMorning({ painId: knee.id, sessionId: planned.id, value: 'same' });
      const log = db.training.answerNextMorning({
        painId: knee.id,
        sessionId: planned.id,
        value: 'better',
        at: '2026-12-15T07:15:00.000Z',
      });
      expect(log).toMatchObject({
        moment: 'next_morning',
        value: 'better',
        at: '2026-12-15T07:15:00.000Z',
      });
      expect(db.training.painHistory(knee.id)?.logs).toEqual([
        expect.objectContaining({ moment: 'during', value: 2 }),
        log,
      ]);
    });

    it('lists several readings of a pain in the order of their instants', () => {
      const { gym: first, run: second } = seedProgram();
      const knee = db.training.createPain({ zone: 'Genou droit' });
      db.training.giveFeedback(second.id, {
        difficulty: 5,
        form: 'normal',
        pains: [{ painId: knee.id, value: 4 }],
      });
      db.training.giveFeedback(first.id, {
        difficulty: 5,
        form: 'normal',
        pains: [{ painId: knee.id, value: 2 }],
      });
      // Answered offline, before the second feeling reached the server.
      db.training.answerNextMorning({
        painId: knee.id,
        sessionId: second.id,
        value: 'worse',
        at: '2026-12-14T07:00:00.000Z',
      });
      expect(db.training.painHistory(knee.id)?.logs.map((log) => [log.moment, log.value])).toEqual([
        ['next_morning', 'worse'],
        ['during', 4],
        ['during', 2],
      ]);
    });

    it('refuses an answer for a session not done, or without that pain during it', () => {
      const { gym: planned, run: running } = seedProgram();
      const knee = db.training.createPain({ zone: 'Genou droit' });
      const answer = { painId: knee.id, sessionId: planned.id, value: 'same' } as const;
      expect(refusal(() => db.training.answerNextMorning(answer))).toBe('conflict');
      db.training.reschedule(planned.id, { action: 'skip' });
      expect(refusal(() => db.training.answerNextMorning(answer))).toBe('conflict');
      db.training.giveFeedback(running.id, { difficulty: 5, form: 'normal' });
      expect(
        refusal(() => db.training.answerNextMorning({ ...answer, sessionId: running.id })),
      ).toBe('conflict');
    });

    it('refuses an unknown pain or session', () => {
      const { gym: planned } = seedProgram();
      const knee = db.training.createPain({ zone: 'Genou droit' });
      expect(
        refusal(() =>
          db.training.answerNextMorning({
            painId: UNKNOWN_ID,
            sessionId: planned.id,
            value: 'same',
          }),
        ),
      ).toBe('not_found');
      expect(
        refusal(() =>
          db.training.answerNextMorning({ painId: knee.id, sessionId: UNKNOWN_ID, value: 'same' }),
        ),
      ).toBe('not_found');
    });
  });
});

describe('the training stores, once text has left the base', () => {
  let sqlite: Database.Database;
  let erased: number;
  let profile: ReturnType<typeof createTrainingProfileStore> &
    ReturnType<typeof createTrainingPainStore>;
  let programs: ReturnType<typeof createTrainingProgramStore>;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    const db = drizzle(sqlite, { schema });
    migrate(db, { migrationsFolder });
    erased = 0;
    const afterErase = () => {
      erased += 1;
    };
    let clock = 1_000;
    const now = () => (clock += 1_000);
    const ids = makeIds();
    profile = {
      ...createTrainingProfileStore(db, now, afterErase),
      ...createTrainingPainStore(db, now, ids, afterErase),
    };
    programs = createTrainingProgramStore(db, now, ids, afterErase);
  });
  afterEach(() => {
    sqlite.close();
  });

  it('runs after a profile replaced, a pain rewritten, a feeling or a run given again', () => {
    profile.putProfile(profileInput);
    expect(erased).toBe(0);
    profile.putProfile(profileInput);
    expect(erased).toBe(1);

    const pain = profile.createPain({ zone: 'Genou droit' });
    profile.updatePain(pain.id, { status: 'resolved' });
    expect(erased).toBe(1);
    profile.updatePain(pain.id, { description: 'Sous la rotule' });
    expect(erased).toBe(2);

    const program = programs.createProgram(programInput());
    const [first, second] = programs.week(program.id, 1);
    const feeling = { difficulty: 5, form: 'normal' as const };
    programs.giveFeedback(first?.id ?? '', feeling);
    expect(erased).toBe(2);
    programs.giveFeedback(first?.id ?? '', feeling);
    expect(erased).toBe(3);
    programs.logRun(second?.id ?? '', { durationSeconds: 60 });
    programs.logRun(second?.id ?? '', { durationSeconds: 60 });
    expect(erased).toBe(4);

    programs.giveFeedback(first?.id ?? '', { ...feeling, pains: [{ painId: pain.id, value: 2 }] });
    expect(erased).toBe(5);
    const answer = { painId: pain.id, sessionId: first?.id ?? '', value: 'same' } as const;
    programs.answerNextMorning(answer);
    expect(erased).toBe(5);
    programs.answerNextMorning({ ...answer, value: 'better' });
    expect(erased).toBe(6);
    // Given again without the pain, the feeling takes its answer of the next morning away.
    programs.giveFeedback(first?.id ?? '', feeling);
    expect(erased).toBe(7);
    expect(profile.painHistory(pain.id)?.logs).toEqual([]);
  });

  it('finds the readings of a session by an index', () => {
    const plan = sqlite
      .prepare('EXPLAIN QUERY PLAN SELECT id FROM training_pain_logs WHERE session_id = ?')
      .all('x') as { detail: string }[];
    expect(plan.map((step) => step.detail).join(' ')).toContain('training_pain_logs_session_idx');
  });

  it('keeps one active program in the base itself', () => {
    programs.createProgram(programInput());
    expect(() =>
      sqlite
        .prepare(
          "INSERT INTO training_programs (id, title, goal, start_day, weeks, phases, status, created_at, updated_at) VALUES ('x', 't', 'g', '2026-12-14', 1, '[]', 'active', 0, 0)",
        )
        .run(),
    ).toThrow(/UNIQUE/);
  });
});

describe('moveOutsideWeek', () => {
  it('says the days of the week as one reads them', () => {
    expect(moveOutsideWeek('2026-12-14', '2026-12-20')).toBe(
      'Une séance se déplace dans sa semaine, du lundi 14 au dimanche 20 décembre.',
    );
    expect(moveOutsideWeek('2027-03-29', '2027-04-04')).toBe(
      'Une séance se déplace dans sa semaine, du lundi 29 mars au dimanche 4 avril.',
    );
    expect(moveOutsideWeek('2026-12-28', '2027-01-03')).toBe(
      'Une séance se déplace dans sa semaine, du lundi 28 décembre 2026 au dimanche 3 janvier 2027.',
    );
    expect(moveOutsideWeek('2026-02-23', '2026-03-01')).toBe(
      'Une séance se déplace dans sa semaine, du lundi 23 février au dimanche 1er mars.',
    );
  });
});
