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
const POSTPONED_NOT_PLANNED =
  "Une séance à reporter n'est pas une séance prévue de cette semaine, à partir d'aujourd'hui.";
const LAST_WEEK =
  'Cette séance est dans la dernière semaine du programme : elle ne se reporte pas plus loin.';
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

    it('reads the weeks from Monday to Sunday: a first week from a Saturday runs nine days', () => {
      db.training.createProgram(
        programInput({ startDay: '2026-12-19', weeks: 6, sessions: [gym({ day: '2026-12-19' })] }),
      );
      expect(db.training.currentWeek('2026-12-19')).toBe(1);
      expect(db.training.currentWeek('2026-12-27')).toBe(1);
      expect(db.training.currentWeek('2026-12-28')).toBe(2);
      expect(db.training.currentWeek('2027-01-04')).toBe(3);
      expect(db.training.currentWeek('2027-01-31')).toBe(6);
      expect(db.training.currentWeek('2027-02-01')).toBe(6);
    });

    it('plans each week within its days, from Monday to Sunday after a long first week', () => {
      // From a Saturday, week 1 runs to the Sunday after: the 27th is in it, the 28th is not.
      expect(
        refusal(() =>
          db.training.createProgram(
            programInput({ startDay: '2026-12-19', sessions: [gym({ day: '2026-12-28' })] }),
          ),
        ),
      ).toBe('invalid');
      const { program } = seedProgram({
        startDay: '2026-12-19',
        weeks: 6,
        sessions: [gym({ day: '2026-12-19' }), gym({ day: '2026-12-27' })],
      });
      // Week 2: Monday 28th to Sunday 3rd.
      expect(
        refusal(() => db.training.planSessions(program.id, 2, [gym({ day: '2026-12-27' })])),
      ).toBe('invalid');
      expect(
        refusal(() => db.training.planSessions(program.id, 2, [gym({ day: '2027-01-04' })])),
      ).toBe('invalid');
      expect(
        db.training.planSessions(program.id, 2, [
          gym({ day: '2026-12-28' }),
          gym({ day: '2027-01-03' }),
        ]),
      ).toHaveLength(2);
      expect(
        refusal(() =>
          db.training.replaceWeek(program.id, 3, [gym({ day: '2027-01-03' })], '2026-12-20'),
        ),
      ).toBe('invalid');
      expect(
        db.training
          .replaceWeek(program.id, 3, [gym({ day: '2027-01-10' })], '2026-12-20')
          .map((read) => read.day),
      ).toEqual(['2027-01-10']);
    });

    it('reads no current week without a program', () => {
      expect(db.training.currentWeek('2026-12-14')).toBeUndefined();
    });
  });

  describe('the sentences of the phases of a program (#471)', () => {
    const phases = [
      { name: 'Reprise', startWeek: 1, endWeek: 2 },
      { name: 'Développement', startWeek: 3, endWeek: 4, focus: 'Monter le volume.' },
    ];

    it('writes what each phase works on, cleaned, and nothing else', () => {
      const { program, gym: first } = seedProgram({ phases });
      const described = db.training.describePhases(program.id, [
        { startWeek: 3, focus: ' On monte le volume d’environ 10 %. ' },
        { startWeek: 1, focus: 'On réhabitue le corps.' },
      ]);
      // A phase already described is written again: the owner changes a sentence this way.
      expect(described.phases).toEqual([
        { name: 'Reprise', startWeek: 1, endWeek: 2, focus: 'On réhabitue le corps.' },
        {
          name: 'Développement',
          startWeek: 3,
          endWeek: 4,
          focus: 'On monte le volume d’environ 10 %.',
        },
      ]);
      expect(db.training.activeProgram()).toEqual(described);
      expect(described).toMatchObject({ title: program.title, weeks: 4, status: 'active' });
      expect(db.training.week(program.id, 1)[0]).toEqual(first);
    });

    it('refuses a phase the program does not have, one described twice, or one left out', () => {
      const { program } = seedProgram({ phases });
      const refusedWith = (described: { startWeek: number; focus: string }[]) =>
        refused(() => db.training.describePhases(program.id, described));
      expect(
        refusedWith([
          { startWeek: 1, focus: 'Reprise.' },
          { startWeek: 2, focus: 'Inconnue.' },
          { startWeek: 3, focus: 'Développement.' },
        ]),
      ).toEqual({
        reason: 'invalid',
        message: "Une phase décrite n'est pas une phase du programme.",
      });
      expect(
        refusedWith([
          { startWeek: 1, focus: 'Reprise.' },
          { startWeek: 1, focus: 'Reprise encore.' },
          { startWeek: 3, focus: 'Développement.' },
        ]),
      ).toEqual({ reason: 'invalid', message: 'Une phase du programme est décrite deux fois.' });
      expect(refusedWith([{ startWeek: 1, focus: 'Reprise.' }])).toEqual({
        reason: 'invalid',
        message: "Une phase du programme n'est pas décrite : chacune a sa phrase.",
      });
      const blank = refusedWith([
        { startWeek: 1, focus: ' ' },
        { startWeek: 3, focus: 'Développement.' },
      ]);
      expect(blank.reason).toBe('invalid');
      expect(db.training.activeProgram()?.phases.map((phase) => phase.focus)).toEqual([
        null,
        'Monter le volume.',
      ]);
    });

    it('refuses a program archived or unknown', () => {
      const { program } = seedProgram({ phases });
      db.training.createProgram(programInput({ title: 'Trail' }));
      const described = [
        { startWeek: 1, focus: 'Reprise.' },
        { startWeek: 3, focus: 'Développement.' },
      ];
      expect(refusal(() => db.training.describePhases(program.id, described))).toBe('conflict');
      expect(refusal(() => db.training.describePhases(UNKNOWN_ID, described))).toBe('not_found');
    });

    it('offers to describe them once, only while a phase has no sentence', () => {
      const { program } = seedProgram({ phases });
      expect(db.training.offerPhasesOnce(program.id)).toBe(true);
      expect(db.training.offerPhasesOnce(program.id)).toBe(false);
      // Another program, all its phases described: nothing to offer.
      const described = db.training.createProgram(
        programInput({ phases: [{ name: 'Reprise', startWeek: 1, endWeek: 4, focus: 'Courir.' }] }),
      );
      expect(db.training.offerPhasesOnce(described.id)).toBe(false);
      expect(db.training.offerPhasesOnce(UNKNOWN_ID)).toBe(false);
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

    it('changes the version of the session with each set noted', () => {
      const { gym: planned } = seedProgram();
      const before = session(planned.id).updatedAt;
      db.training.logSet(planned.id, {
        sessionExerciseId: nth(planned.exercises, 0).id,
        setNumber: 1,
        reps: 10,
        loadKg: 16,
        durationSeconds: null,
      });
      expect(session(planned.id).updatedAt).not.toBe(before);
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

    it('keeps the hour sent with a feeling queued offline (#463), for it and its pains', () => {
      const { gym: planned } = seedProgram();
      const knee = db.training.createPain({ zone: 'Genou droit' });

      const read = db.training.giveFeedback(planned.id, {
        difficulty: 6,
        form: 'normal',
        pains: [{ painId: knee.id, value: 3 }],
        at: '2026-12-14T18:40:00.000Z',
      });

      expect(read.feedback?.at).toBe('2026-12-14T18:40:00.000Z');
      expect(db.training.painHistory(knee.id)?.logs).toEqual([
        expect.objectContaining({ moment: 'during', at: '2026-12-14T18:40:00.000Z' }),
      ]);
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

    it('moves a session of a long first week onto its ninth day', () => {
      const { gym: planned } = seedProgram({
        startDay: '2026-12-19',
        weeks: 6,
        sessions: [gym({ day: '2026-12-19' }), run({ day: '2026-12-23' })],
      });
      expect(
        db.training.reschedule(planned.id, { action: 'move', day: '2026-12-27', time: null }),
      ).toMatchObject({ weekNumber: 1, day: '2026-12-27', originalDay: '2026-12-19' });
      expect(
        refused(() =>
          db.training.reschedule(planned.id, { action: 'move', day: '2026-12-28', time: null }),
        ),
      ).toEqual({
        reason: 'invalid',
        message: 'Une séance se déplace dans sa semaine, du samedi 19 au dimanche 27 décembre.',
      });
    });

    it('postpones a session of a long first week to the same day of the week 2, 7 or 14 days later', () => {
      const { gym: saturday, run: monday } = seedProgram({
        startDay: '2026-12-19',
        weeks: 6,
        sessions: [gym({ day: '2026-12-19' }), run({ day: '2026-12-21' })],
      });
      expect(db.training.reschedule(saturday.id, { action: 'postpone' })).toMatchObject({
        weekNumber: 2,
        day: '2027-01-02',
        originalDay: '2026-12-19',
      });
      expect(db.training.reschedule(monday.id, { action: 'postpone' })).toMatchObject({
        weekNumber: 2,
        day: '2026-12-28',
      });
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

  describe('the progress of every exercise and of the runs (#529)', () => {
    interface SetNoted {
      reps?: number | null;
      loadKg?: number | null;
      durationSeconds?: number;
    }

    /** Notes the sets of the exercise at `position` of a session, in order. */
    function logSets(sessionId: string, position: number, sets: readonly SetNoted[]) {
      const exercise = nth(session(sessionId).exercises, position);
      sets.forEach((set, index) => {
        db.training.logSet(sessionId, {
          sessionExerciseId: exercise.id,
          setNumber: index + 1,
          ...set,
        });
      });
    }

    function finish(sessionId: string) {
      db.training.giveFeedback(sessionId, { difficulty: 6, form: 'normal' });
    }

    /** A gym session of the week `week` of `programId` on `day`, with these exercises. */
    function plan(
      programId: string,
      week: number,
      day: string,
      exercises: TrainingPlannedSession['exercises'],
    ): string {
      const [planned] = db.training.planSessions(programId, week, [gym({ day, exercises })]);
      if (planned === undefined) throw new Error('Not planned.');
      return planned.id;
    }

    const pushUps = {
      exerciseId: UNKNOWN_ID,
      name: 'Pompes',
      sets: 3,
      reps: 12,
      durationSeconds: null,
      loadKg: null,
      restSeconds: 60,
      painTip: null,
    };

    it('has nothing to show before a session done', () => {
      const { gym: first } = seedProgram();
      logSets(first.id, 0, [{ reps: 10, loadKg: 16 }]);
      expect(db.training.progress()).toEqual({ exercises: [], runs: [] });
    });

    it('measures a load by the heaviest set, with the sets as noted', () => {
      const { program, gym: first } = seedProgram();
      logSets(first.id, 0, [
        { reps: 10, loadKg: 30 },
        { reps: 8, loadKg: 32.5 },
      ]);
      finish(first.id);
      const later = plan(program.id, 2, '2026-12-21', [nth(gym().exercises, 0)]);
      logSets(later, 0, [{ reps: 10, loadKg: 35 }]);
      finish(later);
      const [squat] = db.training.progress().exercises;
      expect(squat).toEqual({
        key: `exercise:${CATALOG_ID}`,
        exerciseId: CATALOG_ID,
        name: 'Squat avec haltères',
        kind: 'load',
        points: [
          {
            sessionId: first.id,
            day: '2026-12-14',
            value: 32.5,
            sets: [
              { reps: 10, loadKg: 30, durationSeconds: null },
              { reps: 8, loadKg: 32.5, durationSeconds: null },
            ],
          },
          {
            sessionId: later,
            day: '2026-12-21',
            value: 35,
            sets: [{ reps: 10, loadKg: 35, durationSeconds: null }],
          },
        ],
      });
    });

    it('counts sets at 0 kg, or without a load, at body weight: the most repetitions in a set', () => {
      const { program } = seedProgram();
      const first = plan(program.id, 1, '2026-12-15', [pushUps]);
      logSets(first, 0, [
        { reps: 12, loadKg: 0 },
        { reps: 14, loadKg: 0 },
        { reps: 10, loadKg: 0 },
      ]);
      finish(first);
      const later = plan(program.id, 2, '2026-12-22', [pushUps]);
      logSets(later, 0, [{ reps: 15 }, { reps: 13 }]);
      finish(later);
      const [push] = db.training.progress().exercises;
      expect(push?.kind).toBe('reps');
      expect(push?.points.map((point) => point.value)).toEqual([14, 15]);
      expect(push?.points[0]?.sets[0]).toEqual({ reps: 12, loadKg: 0, durationSeconds: null });
    });

    it('takes an exercise with one set heavier than 0 kg for one with a load, all its sessions', () => {
      const { program } = seedProgram();
      const bodyWeight = plan(program.id, 1, '2026-12-15', [pushUps]);
      logSets(bodyWeight, 0, [{ reps: 15, loadKg: 0 }]);
      finish(bodyWeight);
      const weighted = plan(program.id, 2, '2026-12-22', [pushUps]);
      logSets(weighted, 0, [{ reps: 8, loadKg: 10 }]);
      finish(weighted);
      const [push] = db.training.progress().exercises;
      expect(push?.kind).toBe('load');
      expect(push?.points.map((point) => point.value)).toEqual([0, 10]);
    });

    it('measures a timed exercise by its longest set', () => {
      const { gym: first } = seedProgram();
      logSets(first.id, 1, [{ durationSeconds: 40 }, { durationSeconds: 45 }]);
      finish(first.id);
      expect(db.training.progress().exercises).toEqual([
        {
          key: 'name:gainage',
          exerciseId: null,
          name: 'Gainage',
          kind: 'duration',
          points: [
            {
              sessionId: first.id,
              day: '2026-12-14',
              value: 45,
              sets: [
                { reps: null, loadKg: null, durationSeconds: 40 },
                { reps: null, loadKg: null, durationSeconds: 45 },
              ],
            },
          ],
        },
      ]);
    });

    it('makes one curve of an exercise outside the catalog by its name, named as lately', () => {
      const { program, gym: first } = seedProgram();
      logSets(first.id, 1, [{ durationSeconds: 40 }]);
      finish(first.id);
      const plank = { ...nth(gym().exercises, 1), name: 'GAINAGE' };
      const later = plan(program.id, 2, '2026-12-21', [plank]);
      logSets(later, 0, [{ durationSeconds: 50 }]);
      finish(later);
      const exercises = db.training.progress().exercises;
      expect(exercises.map((exercise) => [exercise.key, exercise.name])).toEqual([
        ['name:gainage', 'GAINAGE'],
      ]);
      expect(exercises[0]?.points.map((point) => point.sessionId)).toEqual([first.id, later]);
    });

    it('leaves out the sessions not done, and the exercises without a set noted', () => {
      const { program, gym: first } = seedProgram();
      logSets(first.id, 0, [{ reps: 10, loadKg: 16 }]);
      finish(first.id);
      const planned = plan(program.id, 2, '2026-12-21', [nth(gym().exercises, 0)]);
      logSets(planned, 0, [{ reps: 10, loadKg: 18 }]);
      const skipped = plan(program.id, 2, '2026-12-22', [nth(gym().exercises, 0)]);
      logSets(skipped, 0, [{ reps: 10, loadKg: 20 }]);
      db.training.reschedule(skipped, { action: 'skip' });
      const exercises = db.training.progress().exercises;
      // The plank of the first session has no set noted.
      expect(exercises.map((exercise) => exercise.key)).toEqual([`exercise:${CATALOG_ID}`]);
      expect(exercises[0]?.points.map((point) => point.sessionId)).toEqual([first.id]);
    });

    it('orders the points by session, the oldest first, every program together', () => {
      const { program } = seedProgram();
      const evening = plan(program.id, 2, '2026-12-21', [nth(gym().exercises, 0)]);
      const morning = db.training.planSessions(program.id, 2, [
        gym({ day: '2026-12-21', time: '07:00', exercises: [nth(gym().exercises, 0)] }),
      ])[0]?.id;
      const earlier = plan(program.id, 1, '2026-12-16', [nth(gym().exercises, 0)]);
      for (const id of [evening, morning ?? '', earlier]) {
        logSets(id, 0, [{ reps: 10, loadKg: 20 }]);
        finish(id);
      }
      const next = db.training.createProgram(
        programInput({ startDay: '2027-01-04', sessions: [gym({ day: '2027-01-04' })] }),
      );
      const [newer] = db.training.week(next.id, 1);
      logSets(newer?.id ?? '', 0, [{ reps: 10, loadKg: 22 }]);
      finish(newer?.id ?? '');
      expect(db.training.progress().exercises[0]?.points.map((point) => point.sessionId)).toEqual([
        earlier,
        morning,
        evening,
        newer?.id,
      ]);
    });

    it('lists the exercise done the latest first, then the one with the most sessions', () => {
      const { program, gym: first } = seedProgram();
      logSets(first.id, 0, [{ reps: 10, loadKg: 16 }]);
      logSets(first.id, 1, [{ durationSeconds: 40 }]);
      finish(first.id);
      const second = plan(program.id, 2, '2026-12-21', gym().exercises);
      logSets(second, 1, [{ durationSeconds: 45 }]);
      finish(second);
      const third = plan(program.id, 2, '2026-12-23', [pushUps, nth(gym().exercises, 0)]);
      logSets(third, 0, [{ reps: 12 }]);
      logSets(third, 1, [{ reps: 10, loadKg: 18 }]);
      finish(third);
      // The squat and the push-ups were done last; the squat in two sessions, the push-ups in one.
      expect(db.training.progress().exercises.map((exercise) => exercise.name)).toEqual([
        'Squat avec haltères',
        'Pompes',
        'Gainage',
      ]);
    });

    it('lists the runs noted of the sessions done, the oldest first, one without a distance too', () => {
      const { program, run: first } = seedProgram();
      const [trail] = db.training.planSessions(program.id, 1, [
        run({ type: 'trail', title: 'Trail court', day: '2026-12-20' }),
      ]);
      db.training.logRun(trail?.id ?? '', {
        distanceMeters: 8_200,
        durationSeconds: 3_300,
        elevationGainMeters: 120,
      });
      db.training.logRun(first.id, { durationSeconds: 1_800 });
      expect(db.training.progress().runs).toEqual([
        {
          sessionId: first.id,
          day: '2026-12-17',
          type: 'run',
          title: 'Footing',
          distanceMeters: null,
          durationSeconds: 1_800,
          elevationGainMeters: null,
        },
        {
          sessionId: trail?.id,
          day: '2026-12-20',
          type: 'trail',
          title: 'Trail court',
          distanceMeters: 8_200,
          durationSeconds: 3_300,
          elevationGainMeters: 120,
        },
      ]);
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

  describe('a reading of a pain asked any time', () => {
    it('notes a check from 0 to 10, without session, among the readings of the pain', () => {
      const pain = db.training.createPain({ zone: 'Genou droit' });
      const log = db.training.checkPain(pain.id, { value: 4 });
      expect(log).toMatchObject({ painId: pain.id, moment: 'check', value: 4, sessionId: null });
      expect(db.training.painHistory(pain.id)?.logs).toEqual([log]);
      const later = db.training.checkPain(pain.id, { value: 0, at: '2026-12-15T07:30:00.000Z' });
      expect(later.at).toBe('2026-12-15T07:30:00.000Z');
    });

    it('refuses a value out of range, an unknown pain, and a pain closed', () => {
      const pain = db.training.createPain({ zone: 'Genou droit' });
      for (const value of [-1, 11, 2.5]) {
        expect(refused(() => db.training.checkPain(pain.id, { value }))).toEqual({
          reason: 'invalid',
          message: 'Relevé invalide : une douleur de 0 à 10 est attendue.',
        });
      }
      expect(refusal(() => db.training.checkPain(UNKNOWN_ID, { value: 2 }))).toBe('not_found');
      db.training.updatePain(pain.id, { status: 'resolved' });
      expect(refused(() => db.training.checkPain(pain.id, { value: 2 }))).toEqual({
        reason: 'conflict',
        message: 'Cette douleur est close : rouvre-la avant de noter un relevé.',
      });
      expect(db.training.painHistory(pain.id)?.logs).toEqual([]);
    });
  });

  describe('adjusting a session to come', () => {
    it('changes the load, the volume and the rest of an exercise, the others kept', () => {
      const { gym: planned } = seedProgram();
      const [squat, plank] = [nth(planned.exercises, 0), nth(planned.exercises, 1)];
      const adjusted = db.training.adjustSession(planned.id, {
        plannedMinutes: 70,
        exercises: [{ id: squat.id, loadKg: 18, sets: 4, restSeconds: 120 }],
      });
      expect(adjusted.plannedMinutes).toBe(70);
      expect(nth(adjusted.exercises, 0)).toEqual({
        ...squat,
        loadKg: 18,
        sets: 4,
        restSeconds: 120,
      });
      expect(nth(adjusted.exercises, 1)).toEqual(plank);
      expect(Date.parse(adjusted.updatedAt)).toBeGreaterThan(Date.parse(planned.updatedAt));
    });

    it('replaces an exercise by another, at its place', () => {
      const { gym: planned } = seedProgram();
      const squat = nth(planned.exercises, 0);
      const other = '00000000-0000-4000-8000-00000000beef';
      const adjusted = db.training.adjustSession(planned.id, {
        exercises: [{ id: squat.id, exerciseId: other, name: 'Fente avant', loadKg: 8 }],
      });
      expect(nth(adjusted.exercises, 0)).toMatchObject({
        id: squat.id,
        position: 0,
        exerciseId: other,
        name: 'Fente avant',
        loadKg: 8,
      });
    });

    it('turns repetitions into a duration, one of the two at the end', () => {
      const { gym: planned } = seedProgram();
      const squat = nth(planned.exercises, 0);
      const adjusted = db.training.adjustSession(planned.id, {
        exercises: [{ id: squat.id, reps: null, durationSeconds: 40 }],
      });
      expect(nth(adjusted.exercises, 0)).toMatchObject({ reps: null, durationSeconds: 40 });
      expect(
        refused(() =>
          db.training.adjustSession(planned.id, {
            exercises: [{ id: squat.id, reps: 10 }],
          }),
        ),
      ).toEqual({
        reason: 'invalid',
        message:
          'Ajustement invalide : des valeurs plausibles et un changement au moins sont attendus.',
      });
    });

    it('changes the blocks of a run, never of a session that is not one', () => {
      const { gym: planned, run: running } = seedProgram();
      const blocks = [{ ...nth(running.runBlocks, 0), durationSeconds: 3_000 }];
      expect(db.training.adjustSession(running.id, { runBlocks: blocks }).runBlocks).toEqual(
        blocks,
      );
      expect(refusal(() => db.training.adjustSession(planned.id, { runBlocks: blocks }))).toBe(
        'invalid',
      );
    });

    it('refuses an empty change, an exercise of another session, and one named twice', () => {
      const { gym: planned, run: running } = seedProgram();
      const squat = nth(planned.exercises, 0);
      expect(refusal(() => db.training.adjustSession(planned.id, {}))).toBe('invalid');
      expect(
        refusal(() =>
          db.training.adjustSession(running.id, { exercises: [{ id: squat.id, sets: 2 }] }),
        ),
      ).toBe('not_found');
      expect(
        refusal(() =>
          db.training.adjustSession(planned.id, {
            exercises: [
              { id: squat.id, sets: 2 },
              { id: squat.id, sets: 4 },
            ],
          }),
        ),
      ).toBe('invalid');
    });

    it('refuses the same exercise of the catalog twice once replaced', () => {
      const { gym: planned } = seedProgram();
      const plank = nth(planned.exercises, 1);
      expect(
        refused(() =>
          db.training.adjustSession(planned.id, {
            exercises: [{ id: plank.id, exerciseId: CATALOG_ID }],
          }),
        ),
      ).toEqual({ reason: 'invalid', message: SAME_EXERCISE_TWICE });
    });

    it('keeps the sets already noted: no replacement, no fewer sets than noted', () => {
      const { gym: planned } = seedProgram();
      const squat = nth(planned.exercises, 0);
      for (const setNumber of [1, 2]) {
        db.training.logSet(planned.id, {
          sessionExerciseId: squat.id,
          setNumber,
          reps: 10,
          loadKg: 16,
          durationSeconds: null,
        });
      }
      expect(
        refused(() =>
          db.training.adjustSession(planned.id, {
            exercises: [{ id: squat.id, name: 'Fente avant' }],
          }),
        ),
      ).toEqual({
        reason: 'conflict',
        message: 'Cet exercice a déjà des séries notées : il ne se remplace plus.',
      });
      expect(
        refused(() =>
          db.training.adjustSession(planned.id, { exercises: [{ id: squat.id, sets: 1 }] }),
        ),
      ).toEqual({
        reason: 'invalid',
        message: 'Cet exercice a déjà 2 séries notées : il en garde au moins 2.',
      });
      expect(
        nth(
          db.training.adjustSession(planned.id, { exercises: [{ id: squat.id, sets: 2 }] })
            .exercises,
          0,
        ).sets,
      ).toBe(2);
    });

    it('never adjusts a session done or skipped, of an archived program, or unknown', () => {
      const { gym: planned, run: running } = seedProgram();
      const message = "Cette séance est faite ou sautée : elle ne s'ajuste plus.";
      db.training.giveFeedback(planned.id, { difficulty: 5, form: 'normal' });
      expect(refused(() => db.training.adjustSession(planned.id, { plannedMinutes: 30 }))).toEqual({
        reason: 'conflict',
        message,
      });
      db.training.reschedule(running.id, { action: 'skip' });
      expect(refused(() => db.training.adjustSession(running.id, { plannedMinutes: 30 }))).toEqual({
        reason: 'conflict',
        message,
      });
      expect(refusal(() => db.training.adjustSession(UNKNOWN_ID, { plannedMinutes: 30 }))).toBe(
        'not_found',
      );
      const next = seedProgram();
      db.training.createProgram(programInput());
      expect(refusal(() => db.training.adjustSession(next.gym.id, { plannedMinutes: 30 }))).toBe(
        'conflict',
      );
    });
  });

  describe('the event of a session in the agenda', () => {
    const EVENT = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

    it('ties a session to its event, without moving its version', () => {
      const { gym: monday } = seedProgram();
      db.training.linkCalendarEvent(monday.id, EVENT);
      expect(session(monday.id)).toMatchObject({
        calendarEventId: EVENT,
        updatedAt: monday.updatedAt,
      });
    });

    it('unties every session from an event gone, and leaves the others', () => {
      const { gym: monday, run: thursday } = seedProgram();
      db.training.linkCalendarEvent(monday.id, EVENT);
      db.training.linkCalendarEvent(thursday.id, 'autre');
      db.training.unlinkCalendarEvent(EVENT);
      expect(session(monday.id)).toMatchObject({ calendarEventId: null });
      expect(session(monday.id).updatedAt).toBe(monday.updatedAt);
      expect(session(thursday.id).calendarEventId).toBe('autre');
    });

    it('keeps its event with a session a week planned again keeps (same day, same title)', () => {
      const { program, gym: monday, run: thursday } = seedProgram();
      db.training.linkCalendarEvent(monday.id, EVENT);
      db.training.linkCalendarEvent(thursday.id, 'autre');
      const replaced = db.training.replaceWeek(
        program.id,
        1,
        [gym({ time: '19:00' }), run({ title: 'Sortie longue' })],
        '2026-12-14',
      );
      expect(replaced.map((kept) => [kept.title, kept.calendarEventId])).toEqual([
        ['Salle · bas du corps', EVENT],
        ['Sortie longue', null],
      ]);
    });
  });

  describe('replacing the sessions of a week', () => {
    it('replaces the sessions planned from a day on, keeping those done, skipped or before', () => {
      const { program, gym: monday } = seedProgram({
        sessions: [gym(), gym({ day: '2026-12-15', title: 'Renfo' }), run()],
      });
      const [, tuesday, thursday] = db.training.week(program.id, 1);
      db.training.giveFeedback(monday.id, { difficulty: 5, form: 'normal' });
      const replaced = db.training.replaceWeek(
        program.id,
        1,
        [run({ day: '2026-12-19', title: 'Sortie longue' })],
        '2026-12-15',
      );
      expect(replaced.map((session) => [session.day, session.title, session.status])).toEqual([
        ['2026-12-14', 'Salle · bas du corps', 'done'],
        ['2026-12-19', 'Sortie longue', 'planned'],
      ]);
      expect(db.training.getSession(tuesday?.id ?? '')).toBeUndefined();
      expect(db.training.getSession(thursday?.id ?? '')).toBeUndefined();
      expect(tuesday?.title).toBe('Renfo');
      expect(thursday?.title).toBe('Footing');
    });

    it('postpones the sessions named to the same day of the week after, in the same write', () => {
      const { program, gym: monday, run: thursday } = seedProgram();
      // Postponed, a session with a set noted is no session replaced: no refusal.
      db.training.logSet(monday.id, {
        sessionExerciseId: nth(monday.exercises, 0).id,
        setNumber: 1,
        reps: 10,
        loadKg: 16,
        durationSeconds: null,
      });
      const replaced = db.training.replaceWeek(
        program.id,
        1,
        [run({ day: '2026-12-19', title: 'Sortie longue' })],
        '2026-12-14',
        [monday.id],
      );
      expect(replaced.map((session) => session.title)).toEqual(['Sortie longue']);
      expect(session(monday.id)).toMatchObject({
        weekNumber: 2,
        day: '2026-12-21',
        status: 'planned',
        originalDay: '2026-12-14',
      });
      expect(db.training.getSession(thursday.id)).toBeUndefined();
    });

    it('refuses to postpone a session not planned in the week from the day on, or past the last week', () => {
      const { program, gym: monday, run: thursday } = seedProgram();
      const [nextWeek] = db.training.replaceWeek(
        program.id,
        2,
        [gym({ day: '2026-12-21' })],
        '2026-12-14',
      );
      db.training.giveFeedback(thursday.id, { difficulty: 5, form: 'normal' });
      for (const [id, fromDay] of [
        [nextWeek?.id ?? '', '2026-12-14'],
        [thursday.id, '2026-12-14'],
        [monday.id, '2026-12-15'],
      ] as const) {
        expect(refused(() => db.training.replaceWeek(program.id, 1, [], fromDay, [id]))).toEqual({
          reason: 'invalid',
          message: POSTPONED_NOT_PLANNED,
        });
      }
      const last = db.training.createProgram(
        programInput({ weeks: 1, phases: [{ name: 'Reprise', startWeek: 1, endWeek: 1 }] }),
      );
      const [lastGym] = db.training.week(last.id, 1);
      expect(
        refused(() => db.training.replaceWeek(last.id, 1, [], '2026-12-14', [lastGym?.id ?? ''])),
      ).toEqual({ reason: 'conflict', message: LAST_WEEK });
      expect(db.training.week(last.id, 1)).toHaveLength(2);
    });

    it('keeps a session planned before the day, which is past', () => {
      const { program, gym: monday } = seedProgram();
      const replaced = db.training.replaceWeek(program.id, 1, [], '2026-12-15');
      expect(replaced.map((session) => session.id)).toEqual([monday.id]);
    });

    it('fills a week not planned yet', () => {
      const { program } = seedProgram();
      const replaced = db.training.replaceWeek(
        program.id,
        2,
        [gym({ day: '2026-12-21' }), run({ day: '2026-12-24' })],
        '2026-12-14',
      );
      expect(replaced.map((session) => [session.weekNumber, session.day])).toEqual([
        [2, '2026-12-21'],
        [2, '2026-12-24'],
      ]);
    });

    it('refuses a session before the day, or outside the week', () => {
      const { program } = seedProgram();
      expect(refused(() => db.training.replaceWeek(program.id, 1, [gym()], '2026-12-15'))).toEqual({
        reason: 'invalid',
        message: "Une séance proposée tombe avant aujourd'hui.",
      });
      expect(
        refusal(() =>
          db.training.replaceWeek(program.id, 1, [gym({ day: '2026-12-21' })], '2026-12-14'),
        ),
      ).toBe('invalid');
    });

    it('counts the sessions kept in the caps of the day and of the week', () => {
      const { program, gym: monday } = seedProgram({
        sessions: [gym(), gym({ title: 'Deux' })],
      });
      db.training.giveFeedback(monday.id, { difficulty: 5, form: 'normal' });
      // Monday keeps its session done: one more fits, two do not.
      expect(
        refused(() =>
          db.training.replaceWeek(program.id, 1, [gym(), gym({ title: 'Trois' })], '2026-12-14'),
        ),
      ).toEqual({ reason: 'full', message: DAY_FULL });
      expect(db.training.replaceWeek(program.id, 1, [gym()], '2026-12-14')).toHaveLength(2);
    });

    it('refuses a week whose session to replace has sets noted', () => {
      const { program, gym: planned } = seedProgram();
      db.training.logSet(planned.id, {
        sessionExerciseId: nth(planned.exercises, 0).id,
        setNumber: 1,
        reps: 10,
        loadKg: 16,
        durationSeconds: null,
      });
      expect(refused(() => db.training.replaceWeek(program.id, 1, [], '2026-12-14'))).toEqual({
        reason: 'conflict',
        message: 'Une séance de cette semaine a déjà des séries notées : elle ne se remplace pas.',
      });
      expect(db.training.week(program.id, 1)).toHaveLength(2);
    });

    it('refuses the same exercise twice, a week past the program, an archived program', () => {
      const { program } = seedProgram();
      const squat = nth(gym().exercises, 0);
      expect(
        refused(() =>
          db.training.replaceWeek(
            program.id,
            1,
            [gym({ exercises: [squat, squat] })],
            '2026-12-14',
          ),
        ),
      ).toEqual({ reason: 'invalid', message: SAME_EXERCISE_TWICE });
      expect(refusal(() => db.training.replaceWeek(program.id, 5, [], '2026-12-14'))).toBe(
        'not_found',
      );
      db.training.createProgram(programInput());
      expect(refusal(() => db.training.replaceWeek(program.id, 1, [], '2026-12-14'))).toBe(
        'conflict',
      );
      expect(refusal(() => db.training.replaceWeek(UNKNOWN_ID, 1, [], '2026-12-14'))).toBe(
        'not_found',
      );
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

  it('runs after the blocks of a run are replaced, their texts gone', () => {
    const program = programs.createProgram(programInput());
    const [, second] = programs.week(program.id, 1);
    const blocks = second?.runBlocks ?? [];
    expect(blocks.length).toBeGreaterThan(0);
    programs.adjustSession(second?.id ?? '', { plannedMinutes: 50 });
    expect(erased).toBe(0);
    programs.adjustSession(second?.id ?? '', {
      runBlocks: blocks.map((block) => ({ ...block, label: 'Autre' })),
    });
    expect(erased).toBe(1);
  });

  it('runs after a session adjusted rewrote a text, or a week replaced removed sessions', () => {
    const program = programs.createProgram(programInput());
    const [first] = programs.week(program.id, 1);
    const squat = first?.exercises[0]?.id ?? '';
    const plank = first?.exercises[1]?.id ?? '';
    programs.adjustSession(first?.id ?? '', { exercises: [{ id: squat, loadKg: 18 }] });
    // A tip where there was none: nothing left the base.
    programs.adjustSession(first?.id ?? '', { exercises: [{ id: squat, painTip: 'Doucement.' }] });
    expect(erased).toBe(0);
    programs.adjustSession(first?.id ?? '', { exercises: [{ id: plank, painTip: 'Doucement.' }] });
    expect(erased).toBe(1);
    programs.replaceWeek(program.id, 2, [gym({ day: '2026-12-21' })], '2026-12-14');
    expect(erased).toBe(1);
    programs.replaceWeek(program.id, 2, [], '2026-12-14');
    expect(erased).toBe(2);
  });

  it('finds the readings of a session by an index', () => {
    const plan = sqlite
      .prepare('EXPLAIN QUERY PLAN SELECT id FROM training_pain_logs WHERE session_id = ?')
      .all('x') as { detail: string }[];
    expect(plan.map((step) => step.detail).join(' ')).toContain('training_pain_logs_session_idx');
  });

  it('reads a program before #470, its phases JSON without focus, with focus null (no migration)', () => {
    const program = programs.createProgram(
      programInput({
        phases: [
          { name: 'Reprise', startWeek: 1, endWeek: 2, focus: 'Courir sans douleur.' },
          { name: 'Développement', startWeek: 3, endWeek: 4 },
        ],
      }),
    );
    expect(programs.activeProgram()?.phases.map((phase) => phase.focus)).toEqual([
      'Courir sans douleur.',
      null,
    ]);
    sqlite
      .prepare('UPDATE training_programs SET phases = ? WHERE id = ?')
      .run('[{"name":"Reprise","startWeek":1,"endWeek":4}]', program.id);
    expect(programs.activeProgram()?.phases).toEqual([
      { name: 'Reprise', startWeek: 1, endWeek: 4, focus: null },
    ]);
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
