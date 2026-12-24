import {
  addDays,
  programWeekOf,
  type TrainingExercise,
  type TrainingPlannedSession,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import { createDb, type Db } from '../src/db/client.js';
import { MIGRATIONS_FOLDER } from '../src/migrations.js';
import { localDateTime, serverTimeZone } from '../src/tools/date.js';

/**
 * The address of the test route that notes a month of training done (`POST`), for the flows of
 * the progress (#546, #547): a program started three weeks ago, with its gym
 * sessions done and its runs noted, as the mockup of the progress shows them. Once per server:
 * called again, it notes nothing more.
 */
export const E2E_TRAINING_PROGRESS_ROUTE = '/e2e/training/progress';

type PlannedExercise = TrainingPlannedSession['exercises'][number];

/** A set as noted: its repetitions, its load (0 kg for body weight, as the app notes it), or held. */
interface SetNoted {
  reps?: number;
  loadKg?: number | null;
  durationSeconds?: number;
}

/** An exercise outside the catalog, and its sets. */
interface Done {
  name: string;
  sets: readonly SetNoted[];
}

const lifted = (reps: readonly number[], loadKg: number | null): SetNoted[] =>
  reps.map((count) => ({ reps: count, loadKg }));
const held = (seconds: readonly number[]): SetNoted[] =>
  seconds.map((durationSeconds) => ({ durationSeconds }));

const PRESS = 'Presse à cuisses';

/**
 * The press is an entry of the catalog, added by Murphy (no drawing), saved with the month: the
 * screen of its progress leads to its sheet (#547). The other exercises are free.
 */
export const E2E_PRESS_EXERCISE_ID = '3f6c1d2e-8b4a-4c5d-9e7f-1a2b3c4d5e6f';
const E2E_PRESS_EXERCISE: TrainingExercise = {
  id: E2E_PRESS_EXERCISE_ID,
  slug: 'presse-a-cuisses',
  name: PRESS,
  translated: true,
  primaryMuscles: ['quadriceps'],
  secondaryMuscles: ['fessiers'],
  equipment: ['machine'],
  level: 'beginner',
  source: 'murphy',
  steps: ['Pousse la plateforme avec les talons, sans verrouiller les genoux.'],
  mistakes: ['Décoller le bas du dos du dossier.'],
  images: null,
  license: null,
};
const PUSH_UPS = 'Pompes';
const SQUAT = 'Squat à la barre guidée';
const PLANK = 'Gainage latéral';
const ROW = 'Rowing barre buste penché';
const BENCH = 'Développé couché';

/**
 * The gym sessions, by their day from today: the press climbs from 25 to 40 kg, the push-ups
 * (body weight, noted at 0 kg or without a load) from 10 to 14, the squat stays at 30 kg, the plank
 * goes from 35 to 45 s, the bench press goes down, the row is done once. The latest days come
 * after those the other flows plan (the day after and three days after): the press, the push-ups
 * and the runs stay at the top of the list.
 */
const GYM: readonly { offset: number; done: readonly Done[] }[] = [
  {
    offset: -20,
    done: [
      { name: PRESS, sets: lifted([10, 10, 10], 25) },
      { name: PUSH_UPS, sets: lifted([10, 10, 8], 0) },
      { name: BENCH, sets: lifted([10, 10, 10], 25) },
    ],
  },
  {
    offset: -13,
    done: [
      { name: PRESS, sets: lifted([10, 10, 8], 30) },
      { name: PUSH_UPS, sets: lifted([10, 10, 10], null) },
      { name: SQUAT, sets: lifted([10, 10, 10], 25) },
      { name: PLANK, sets: held([35, 35]) },
    ],
  },
  {
    offset: -6,
    done: [
      { name: PRESS, sets: lifted([10, 10, 10], 35) },
      { name: PUSH_UPS, sets: lifted([12, 10, 10], 0) },
      { name: SQUAT, sets: lifted([10, 10, 10], 30) },
      { name: BENCH, sets: lifted([10, 10, 10], 22.5) },
    ],
  },
  {
    offset: 3,
    done: [
      { name: SQUAT, sets: lifted([10, 10, 10], 30) },
      { name: PLANK, sets: held([45, 40, 40]) },
      { name: ROW, sets: lifted([10, 10, 10], 30) },
    ],
  },
  { offset: 5, done: [{ name: PUSH_UPS, sets: lifted([14, 12, 12], 0) }] },
  { offset: 6, done: [{ name: PRESS, sets: lifted([10, 10, 10], 40) }] },
];

/** The runs, by their day from today: the pace goes from 6:55 to 6:31 /km; one without distance. */
const RUNS: readonly {
  offset: number;
  title: string;
  distanceMeters: number | null;
  durationSeconds: number;
  elevationGainMeters: number | null;
}[] = [
  {
    offset: -18,
    title: 'Footing',
    distanceMeters: 5_000,
    durationSeconds: 2_075,
    elevationGainMeters: null,
  },
  {
    offset: -11,
    title: 'Sortie longue',
    distanceMeters: 8_200,
    durationSeconds: 3_305,
    elevationGainMeters: 120,
  },
  {
    offset: -4,
    title: 'Footing',
    distanceMeters: null,
    durationSeconds: 1_800,
    elevationGainMeters: null,
  },
  {
    offset: 4,
    title: 'Footing',
    distanceMeters: 6_100,
    durationSeconds: 2_385,
    elevationGainMeters: null,
  },
];

function exercise({ name, sets }: Done): PlannedExercise {
  const [first] = sets;
  return {
    exerciseId: name === PRESS ? E2E_PRESS_EXERCISE_ID : null,
    name,
    sets: sets.length,
    reps: first?.reps ?? null,
    durationSeconds: first?.durationSeconds ?? null,
    loadKg: first?.loadKg ?? null,
    restSeconds: 60,
    painTip: null,
  };
}

function gym(day: string, done: readonly Done[]): TrainingPlannedSession {
  return {
    type: 'gym',
    title: 'Salle',
    day,
    time: '18:30',
    plannedMinutes: 45,
    why: null,
    exercises: done.map(exercise),
    runBlocks: [],
  };
}

function run(day: string, title: string): TrainingPlannedSession {
  return {
    type: 'run',
    title,
    day,
    time: null,
    plannedMinutes: 45,
    why: null,
    exercises: [],
    runBlocks: [
      {
        label: title,
        durationSeconds: 2_400,
        distanceMeters: null,
        repetitions: null,
        paceMinSecondsPerKm: 390,
        paceMaxSecondsPerKm: 420,
        expectedFeeling: 'Tu peux parler',
      },
    ],
  };
}

/** How many weeks the program has: the one three weeks ago to the one of six days from now. */
const WEEKS = 5;

/** Notes the month of training in `db`, from `today`. */
function seed(db: Db, today: string): void {
  db.exercises.save([{ exercise: E2E_PRESS_EXERCISE, english: null }]);
  const startDay = addDays(today, -21);
  const weekOf = (offset: number) => programWeekOf(startDay, WEEKS, addDays(today, offset));
  const sessionsOf = (week: number): TrainingPlannedSession[] => [
    ...GYM.filter((one) => weekOf(one.offset) === week).map((one) =>
      gym(addDays(today, one.offset), one.done),
    ),
    ...RUNS.filter((one) => weekOf(one.offset) === week).map((one) =>
      run(addDays(today, one.offset), one.title),
    ),
  ];
  const weeks = Array.from({ length: WEEKS }, (_, index) => index + 1);
  const program = db.training.createProgram({
    title: 'Mois de test des progrès',
    goal: 'Voir ses progrès',
    startDay,
    weeks: WEEKS,
    phases: [{ name: 'Reprise', startWeek: 1, endWeek: WEEKS }],
    sessions: sessionsOf(1),
  });
  for (const week of weeks.slice(1)) {
    const planned = sessionsOf(week);
    if (planned.length > 0) db.training.planSessions(program.id, week, planned);
  }
  const sessions = weeks.flatMap((week) => db.training.week(program.id, week));
  const sessionOn = (day: string, type: 'gym' | 'run') => {
    const found = sessions.find((one) => one.day === day && one.type === type);
    if (found === undefined) throw new Error(`No session on ${day}.`);
    return found;
  };
  for (const { offset, done } of GYM) {
    const session = sessionOn(addDays(today, offset), 'gym');
    done.forEach(({ sets }, position) => {
      const sessionExerciseId = session.exercises[position]?.id ?? '';
      sets.forEach((set, index) => {
        db.training.logSet(session.id, { sessionExerciseId, setNumber: index + 1, ...set });
      });
    });
    db.training.giveFeedback(session.id, { difficulty: 6, form: 'normal' });
  }
  for (const { offset, distanceMeters, durationSeconds, elevationGainMeters } of RUNS) {
    db.training.logRun(sessionOn(addDays(today, offset), 'run').id, {
      distanceMeters,
      durationSeconds,
      elevationGainMeters,
    });
  }
}

/** The test route of the progress, on the base at `dbPath`, behind the access code. */
export function e2eTrainingRoutes(dbPath: string): FastifyPluginCallback {
  let seeded = false;
  return (app, _options, done) => {
    app.post(E2E_TRAINING_PROGRESS_ROUTE, () => {
      if (!seeded) {
        const db = createDb(dbPath, {
          migrationsFolder: MIGRATIONS_FOLDER,
          recoverInterrupted: false,
        });
        try {
          seed(db, localDateTime(new Date(), serverTimeZone()).day);
        } finally {
          db.close();
        }
        seeded = true;
      }
      return { ok: true };
    });
    done();
  };
}
