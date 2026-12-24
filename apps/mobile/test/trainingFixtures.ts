import type {
  TrainingActiveProgramResponse,
  TrainingHistoryResponse,
  TrainingPain,
  TrainingPainHistoryResponse,
  TrainingProfile,
  TrainingProgram,
  TrainingProgressResponse,
  TrainingSessionDetail,
} from '@murphy/shared';

/*
 * The training of the tests: made-up contents, never the owner's (public repo). The program
 * starts on Monday 14 December 2026; the week on show is its third, from Monday 28 December.
 */

const PROGRAM_ID = 'a1b2c3d4-0000-4000-8000-000000000001';
export const KNEE_ID = 'a1b2c3d4-0000-4000-8000-0000000000a1';
export const BACK_ID = 'a1b2c3d4-0000-4000-8000-0000000000a2';
export const SQUAT_ID = 'a1b2c3d4-0000-4000-8000-0000000000e1';
export const BENCH_ID = 'a1b2c3d4-0000-4000-8000-0000000000e2';
export const PRESS_ID = 'a1b2c3d4-0000-4000-8000-0000000000e3';

/** A session id, from its number. */
function sessionId(n: number): string {
  return `a1b2c3d4-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

/** An id of an exercise of a session, from the session's number and its position. */
function exerciseRowId(session: number, position: number): string {
  return `a1b2c3d4-0000-4000-9000-${(session * 100 + position).toString(16).padStart(12, '0')}`;
}

export const program: TrainingProgram = {
  id: PROGRAM_ID,
  title: 'Remise en forme',
  goal: 'Remise en forme, puis trail de 25 km en avril',
  startDay: '2026-12-14',
  weeks: 12,
  phases: [
    { name: 'reprise', startWeek: 1, endWeek: 4, focus: null },
    { name: 'développement', startWeek: 5, endWeek: 10, focus: null },
    { name: 'affûtage', startWeek: 11, endWeek: 12, focus: null },
  ],
  status: 'active',
};

/** A session of the program, planned, with nothing done; `over` changes what it says. */
export function session(
  n: number,
  over: Partial<TrainingSessionDetail> & Pick<TrainingSessionDetail, 'day' | 'title'>,
): TrainingSessionDetail {
  return {
    id: sessionId(n),
    programId: PROGRAM_ID,
    weekNumber: 3,
    time: null,
    type: 'gym',
    plannedMinutes: 50,
    why: null,
    status: 'planned',
    originalDay: null,
    calendarEventId: null,
    runBlocks: [],
    updatedAt: '2026-12-20T10:00:00.000Z',
    exercises: [],
    setLogs: [],
    runLog: null,
    feedback: null,
    painsDuring: [],
    ...over,
  };
}

/** The feeling of a session done. */
function feedback(n: number, difficulty: number): TrainingSessionDetail['feedback'] {
  return {
    sessionId: sessionId(n),
    difficulty,
    form: 'normal',
    note: null,
    at: '2026-12-28T19:00:00.000Z',
  };
}

/**
 * An exercise of the catalog done in the session `n` at `loadKg`, three sets of ten: a squat with
 * dumbbells unless said otherwise.
 */
function lifted(
  n: number,
  loadKg: number,
  exerciseId = SQUAT_ID,
  name = 'Squat avec haltères',
): Pick<TrainingSessionDetail, 'exercises' | 'setLogs'> {
  const rowId = exerciseRowId(n, 0);
  return {
    exercises: [
      {
        id: rowId,
        sessionId: sessionId(n),
        position: 0,
        exerciseId,
        name,
        sets: 3,
        reps: 10,
        durationSeconds: null,
        loadKg,
        restSeconds: 90,
        painTip: null,
      },
    ],
    setLogs: [1, 2, 3].map((setNumber) => ({
      id: `a1b2c3d4-0000-4000-a000-${(n * 10 + setNumber).toString(16).padStart(12, '0')}`,
      sessionExerciseId: rowId,
      setNumber,
      reps: 10,
      loadKg,
      durationSeconds: null,
      at: '2026-12-28T19:00:00.000Z',
    })),
  };
}

/** Monday: home training, done. */
export const mondayHome = session(1, {
  day: '2026-12-28',
  type: 'home',
  title: 'Renfo maison · haut du corps',
  plannedMinutes: 35,
  status: 'done',
  feedback: feedback(1, 6),
  painsDuring: [{ painId: KNEE_ID, value: 2 }],
});

/** Tuesday: a run, done and noted. */
export const tuesdayRun = session(2, {
  day: '2026-12-29',
  type: 'run',
  title: 'Footing',
  plannedMinutes: 40,
  status: 'done',
  runLog: {
    sessionId: sessionId(2),
    distanceMeters: 6100,
    durationSeconds: 2460,
    elevationGainMeters: null,
    intervalsDone: null,
    note: null,
  },
  feedback: feedback(2, 4),
});

/** The rows of the exercises of Wednesday's gym session: the squat, then the wall sit. */
export const SQUAT_ROW_ID = exerciseRowId(3, 0);
export const WALL_SIT_ROW_ID = exerciseRowId(3, 1);

/** The tips Murphy tied to the knee, on Wednesday's exercises. */
export const SQUAT_TIP =
  'Pour ton genou droit : descends seulement jusqu’où ça reste à 5/10 au plus.';
export const WALL_SIT_TIP = 'Pour ton genou droit : remonte un peu si ça dépasse 5/10.';

/**
 * Wednesday: the gym, today, at 18:30. Squats from the catalog, 3 × 10 at 16 kg, then a free wall
 * sit, 4 × 30 s without load; nothing done yet.
 */
export const wednesdayGym = session(3, {
  day: '2026-12-30',
  time: '18:30',
  type: 'gym',
  title: 'Salle · bas du corps et genou',
  plannedMinutes: 50,
  exercises: [
    {
      id: SQUAT_ROW_ID,
      sessionId: sessionId(3),
      position: 0,
      exerciseId: SQUAT_ID,
      name: 'Squat avec haltères',
      sets: 3,
      reps: 10,
      durationSeconds: null,
      loadKg: 16,
      restSeconds: 90,
      painTip: SQUAT_TIP,
    },
    {
      id: WALL_SIT_ROW_ID,
      sessionId: sessionId(3),
      position: 1,
      exerciseId: null,
      name: 'Chaise contre le mur',
      sets: 4,
      reps: null,
      durationSeconds: 30,
      loadKg: null,
      restSeconds: 60,
      painTip: WALL_SIT_TIP,
    },
  ],
});

/** A set of Wednesday's squats, done. */
export function squatSetDone(
  setNumber: number,
  reps: number,
  loadKg: number,
): TrainingSessionDetail['setLogs'][number] {
  return {
    id: `a1b2c3d4-0000-4000-a000-${(300 + setNumber).toString(16).padStart(12, '0')}`,
    sessionExerciseId: SQUAT_ROW_ID,
    setNumber,
    reps,
    loadKg,
    durationSeconds: null,
    at: '2026-12-30T17:40:00.000Z',
  };
}

/** Friday: intervals, moved from Thursday. */
export const fridayIntervals = session(4, {
  day: '2027-01-01',
  type: 'run',
  title: 'Fractionné court',
  plannedMinutes: 45,
  originalDay: '2026-12-31',
});

/** Saturday: a long trail run, skipped. */
export const saturdayTrail = session(5, {
  day: '2027-01-02',
  type: 'trail',
  title: 'Sortie longue en trail',
  plannedMinutes: 70,
  status: 'skipped',
});

/** The third week, as the page opens on it. */
export const activeProgram: TrainingActiveProgramResponse = {
  program,
  currentWeek: 3,
  sessions: [mondayHome, tuesdayRun, wednesdayGym, fridayIntervals, saturdayTrail],
  // Mercredi 30 décembre à midi, sur le serveur : le jour de la salle.
  today: '2026-12-30',
  time: '12:00',
};

/** No program yet: the empty state of the page. */
export const noProgram: TrainingActiveProgramResponse = {
  program: null,
  currentWeek: null,
  sessions: [],
  today: '2026-12-30',
  time: '12:00',
};

export const profile: TrainingProfile = {
  goal: 'Remise en forme, puis trail de 25 km en avril',
  goalDay: null,
  level: 'beginner',
  equipment: ['salle', 'haltères 4–12 kg à la maison'],
  availability: {
    sessionsPerWeek: 4,
    maxWeekdayMinutes: 60,
    maxWeekendMinutes: 120,
    excludedWeekdays: [],
  },
  reviewWeekday: 0,
  reviewTime: '19:00',
  updatedAt: '2026-12-14T10:00:00.000Z',
};

export const knee: TrainingPain = {
  id: KNEE_ID,
  zone: 'Genou droit, sous la rotule',
  description: null,
  since: 'Depuis 6 mois',
  trigger: 'Les escaliers et la descente',
  status: 'active',
  createdAt: '2026-12-14T10:00:00.000Z',
};

export const back: TrainingPain = {
  id: BACK_ID,
  zone: 'Bas du dos',
  description: null,
  since: null,
  trigger: null,
  status: 'active',
  createdAt: '2026-12-14T10:00:00.000Z',
};

export const resolvedPain: TrainingPain = {
  id: 'a1b2c3d4-0000-4000-8000-0000000000a3',
  zone: 'Épaule gauche',
  description: null,
  since: null,
  trigger: null,
  status: 'resolved',
  createdAt: '2026-12-01T10:00:00.000Z',
};

/** The knee's readings: from 5 to 2, a next-morning answer between them. */
export const kneeHistory: TrainingPainHistoryResponse = {
  pain: knee,
  logs: [
    {
      id: 'a1b2c3d4-0000-4000-b000-000000000001',
      painId: KNEE_ID,
      at: '2026-12-14T19:00:00.000Z',
      moment: 'check',
      value: 5,
      sessionId: null,
    },
    {
      id: 'a1b2c3d4-0000-4000-b000-000000000002',
      painId: KNEE_ID,
      at: '2026-12-21T19:00:00.000Z',
      moment: 'during',
      value: 3,
      sessionId: sessionId(11),
    },
    {
      id: 'a1b2c3d4-0000-4000-b000-000000000003',
      painId: KNEE_ID,
      at: '2026-12-22T07:00:00.000Z',
      moment: 'next_morning',
      value: 'better',
      sessionId: sessionId(11),
    },
    {
      id: 'a1b2c3d4-0000-4000-b000-000000000004',
      painId: KNEE_ID,
      at: '2026-12-28T19:00:00.000Z',
      moment: 'during',
      value: 2,
      sessionId: sessionId(1),
    },
  ],
};

/** The back: no reading yet. */
export const backHistory: TrainingPainHistoryResponse = { pain: back, logs: [] };

/** A gym session of the second week, done: squats at 14 kg. */
export const lastWeekGym = session(12, {
  day: '2026-12-23',
  weekNumber: 2,
  type: 'gym',
  title: 'Salle',
  plannedMinutes: 50,
  status: 'done',
  feedback: feedback(12, 7),
  ...lifted(12, 14),
});

/** A long trail run of the second week, done. */
export const lastWeekTrail = session(13, {
  day: '2026-12-26',
  weekNumber: 2,
  type: 'trail',
  title: 'Sortie longue',
  plannedMinutes: 65,
  status: 'done',
  runLog: {
    sessionId: sessionId(13),
    distanceMeters: 9400,
    durationSeconds: 3900,
    elevationGainMeters: 180,
    intervalsDone: null,
    note: null,
  },
  feedback: null,
});

/** A gym session at the start of the second week, done: the bench press at 20 kg. */
const earlyWeekGym = session(14, {
  day: '2026-12-21',
  weekNumber: 2,
  type: 'gym',
  title: 'Salle · haut du corps',
  plannedMinutes: 50,
  status: 'done',
  feedback: feedback(14, 6),
  ...lifted(14, 20, BENCH_ID, 'Développé couché'),
});

/**
 * The history, as the server gives it: the most recent week first, the sessions of a week from
 * the oldest to the most recent. This week's two sessions done, then the second week's three.
 */
export const history: TrainingHistoryResponse = {
  weeks: [
    { weekNumber: 3, plannedSessions: 5, sessions: [mondayHome, tuesdayRun] },
    { weekNumber: 2, plannedSessions: 4, sessions: [earlyWeekGym, lastWeekGym, lastWeekTrail] },
  ],
};

/** Sets of `reps` repetitions at `loadKg`, one per entry of `reps`. */
function liftedSets(reps: readonly number[], loadKg: number | null) {
  return reps.map((count) => ({ reps: count, loadKg, durationSeconds: null }));
}

/** Sets held `seconds`, one per entry. */
function heldSets(seconds: readonly number[]) {
  return seconds.map((durationSeconds) => ({ reps: null, loadKg: null, durationSeconds }));
}

/** A point of a curve: session `n`, on `day`, its measure and its sets. */
function point(
  n: number,
  day: string,
  value: number,
  sets: { reps: number | null; loadKg: number | null; durationSeconds: number | null }[],
) {
  return { sessionId: sessionId(n), day, value, sets };
}

/**
 * The progress of every exercise and of the runs (#529), as the mockup shows it, the server's
 * order: the leg press of the catalog (25 to 40 kg), the push-ups at body weight (noted at 0 kg,
 * or without a load), a squat steady at 30 kg, a timed plank, a bench press going down, a row done
 * once; four runs, one without a distance.
 */
export const progress: TrainingProgressResponse = {
  exercises: [
    {
      key: `exercise:${PRESS_ID}`,
      exerciseId: PRESS_ID,
      name: 'Presse à cuisses',
      kind: 'load',
      points: [
        point(30, '2026-12-09', 25, liftedSets([10, 10, 10], 25)),
        point(32, '2026-12-15', 30, liftedSets([10, 10, 8], 30)),
        point(34, '2026-12-18', 35, liftedSets([10, 10, 10], 35)),
        point(36, '2026-12-23', 40, liftedSets([10, 10, 10], 40)),
      ],
    },
    {
      key: 'name:pompes',
      exerciseId: null,
      name: 'Pompes',
      kind: 'reps',
      points: [
        point(30, '2026-12-09', 10, liftedSets([10, 10, 8], 0)),
        point(32, '2026-12-15', 10, liftedSets([10, 10, 10], null)),
        point(34, '2026-12-18', 12, liftedSets([12, 10, 10], 0)),
        point(35, '2026-12-22', 14, liftedSets([14, 12, 12], 0)),
      ],
    },
    {
      key: 'name:squat a la barre guidee',
      exerciseId: null,
      name: 'Squat à la barre guidée',
      kind: 'load',
      points: [
        point(31, '2026-12-11', 25, liftedSets([10, 10, 10], 25)),
        point(33, '2026-12-16', 30, liftedSets([10, 10, 10], 30)),
        point(37, '2026-12-21', 30, liftedSets([10, 10, 10], 30)),
      ],
    },
    {
      key: 'name:gainage lateral planche laterale',
      exerciseId: null,
      name: 'Gainage latéral (planche latérale)',
      kind: 'duration',
      points: [
        point(33, '2026-12-16', 35, heldSets([35, 35])),
        point(37, '2026-12-21', 45, heldSets([45, 40, 40])),
      ],
    },
    {
      key: `exercise:${BENCH_ID}`,
      exerciseId: BENCH_ID,
      name: 'Développé couché à la barre guidée',
      kind: 'load',
      points: [
        point(38, '2026-12-14', 25, liftedSets([10, 10, 10], 25)),
        point(39, '2026-12-19', 22.5, liftedSets([10, 10, 10], 22.5)),
      ],
    },
    {
      key: 'name:rowing barre buste penche',
      exerciseId: null,
      name: 'Rowing barre buste penché',
      kind: 'load',
      points: [point(34, '2026-12-18', 30, liftedSets([10, 10, 10], 30))],
    },
  ],
  runs: [
    {
      sessionId: sessionId(40),
      day: '2026-12-11',
      type: 'run',
      title: 'Footing',
      distanceMeters: 5_000,
      durationSeconds: 2_075,
      elevationGainMeters: null,
    },
    {
      sessionId: sessionId(41),
      day: '2026-12-20',
      type: 'trail',
      title: 'Sortie longue',
      distanceMeters: 8_200,
      durationSeconds: 3_305,
      elevationGainMeters: 120,
    },
    {
      sessionId: sessionId(42),
      day: '2026-12-21',
      type: 'run',
      title: 'Footing',
      distanceMeters: null,
      durationSeconds: 1_800,
      elevationGainMeters: null,
    },
    {
      sessionId: sessionId(43),
      day: '2026-12-22',
      type: 'run',
      title: 'Footing',
      distanceMeters: 6_100,
      durationSeconds: 2_385,
      elevationGainMeters: null,
    },
  ],
};
