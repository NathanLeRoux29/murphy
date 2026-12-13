import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import {
  MAX_ARCHIVED_TRAINING_PROGRAMS,
  MAX_TRAINING_PAINS,
  type TrainingPlannedSession,
  type TrainingSessionDetail,
} from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client';
import * as schema from './schema';
import { createTrainingProgramStore } from './training';
import { createTrainingProfileStore } from './trainingPains';
import { TrainingError, type TrainingRefusal } from './trainingError';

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

    it(`follows ${String(MAX_TRAINING_PAINS)} pains at most, resolved ones included`, () => {
      for (let i = 0; i < MAX_TRAINING_PAINS; i++) {
        const pain = db.training.createPain({ zone: `Zone ${String(i)}` });
        if (i === 0) db.training.updatePain(pain.id, { status: 'resolved' });
      }
      expect(refusal(() => db.training.createPain({ zone: 'Une de trop' }))).toBe('full');
      expect(db.training.listPains()).toHaveLength(MAX_TRAINING_PAINS);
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

    it(`keeps ${String(MAX_ARCHIVED_TRAINING_PROGRAMS)} archived programs at most`, () => {
      for (let i = 0; i <= MAX_ARCHIVED_TRAINING_PROGRAMS; i++) {
        db.training.createProgram(programInput({ title: `Programme ${String(i)}` }));
      }
      const active = db.training.activeProgram();
      expect(refusal(() => db.training.createProgram(programInput({ title: 'De trop' })))).toBe(
        'full',
      );
      // Nothing written: the active program stays the same.
      expect(db.training.activeProgram()).toEqual(active);
    });

    it('refuses a first week outside its days, or more than two sessions a day', () => {
      expect(
        refusal(() =>
          db.training.createProgram(programInput({ sessions: [gym({ day: '2026-12-21' })] })),
        ),
      ).toBe('invalid');
      expect(
        refusal(() => db.training.createProgram(programInput({ sessions: [gym(), gym(), gym()] }))),
      ).toBe('invalid');
      expect(refusal(() => db.training.createProgram(programInput({ weeks: 2 })))).toBe('invalid');
      expect(db.training.activeProgram()).toBeUndefined();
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
      expect(refusal(() => db.training.planSessions(UNKNOWN_ID, 1, [gym()]))).toBe('not_found');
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

    it('refuses a move out of its week, or to a day that holds two sessions', () => {
      const { gym: planned, run: other } = seedProgram();
      expect(
        refusal(() =>
          db.training.reschedule(planned.id, { action: 'move', day: '2026-12-21', time: null }),
        ),
      ).toBe('invalid');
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
      expect(history.map((week) => week.weekNumber)).toEqual([2, 1]);
      expect(
        nth(history, 1).sessions.map((done) => [done.session.id, done.feedback?.difficulty]),
      ).toEqual([
        [first.id, 7],
        [second.id, undefined],
      ]);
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

    it('knows no progress of an exercise no session holds', () => {
      expect(db.training.exerciseProgress(UNKNOWN_ID)).toBeUndefined();
    });
  });

  describe('the answer of the next morning', () => {
    it('reads the trend of a pain after a session; answered again, replaced', () => {
      const { gym: planned } = seedProgram();
      const knee = db.training.createPain({ zone: 'Genou droit' });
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
      expect(db.training.painHistory(knee.id)?.logs).toEqual([log]);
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
  let profile: ReturnType<typeof createTrainingProfileStore>;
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
    profile = createTrainingProfileStore(db, now, ids, afterErase);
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
