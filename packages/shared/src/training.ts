import { z } from 'zod';
import { calendarDaySchema, MAX_PROGRAM_WEEK_DAYS } from './days';
import { readEach } from './readEach';
import { timeOfDaySchema, weekdaySchema } from './reminders';
import { cleanLine, cleanLineSchema } from './text';

/*
 * The training: the owner's profile, the pains followed, the program and its sessions, what was
 * done of them, the catalog of exercises. Every text is one cleaned line (`cleanLineSchema`): the
 * hidden characters removed, capped in code points once cleaned. The days are `YYYY-MM-DD`, days
 * the calendar holds (`calendarDaySchema`); the hours `HH:mm`, local to the server's time zone.
 */

/**
 * The active program: one at a time. The archived ones have no cap: creating a program is never
 * blocked.
 */
export const MAX_ACTIVE_TRAINING_PROGRAMS = 1;

/** The pains followed at once: the active ones, the resolved ones not counted. */
export const MAX_TRAINING_PAINS = 30;

/** The sessions of one week: two a day at most. */
export const MAX_SESSIONS_PER_WEEK = 14;

/** The sessions of one day: the cap of a week rests on it. */
export const MAX_SESSIONS_PER_DAY = 2;

/**
 * The sessions of one week as they are read: two a day on the ten days of a long first week. A
 * week takes 14 sessions at most when written; the weeks from Monday to Sunday (#469) may have
 * lengthened a first week planned before them, which then holds more and is still read.
 */
export const MAX_SESSIONS_READ_PER_WEEK = MAX_SESSIONS_PER_DAY * MAX_PROGRAM_WEEK_DAYS;

/** The exercises of one session. */
export const MAX_EXERCISES_PER_SESSION = 20;

/** The sets of one exercise. */
export const MAX_SETS_PER_EXERCISE = 20;

/** The longest program: one year. */
export const MAX_TRAINING_PROGRAM_WEEKS = 52;

/** The phases of one program. */
export const MAX_TRAINING_PHASES = 12;

/** The longest sentence of what a phase works on, in code points once cleaned. */
export const MAX_TRAINING_PHASE_FOCUS_LENGTH = 160;

/** The blocks of one run: warm-up, intervals, cool-down and a few more. */
export const MAX_RUN_BLOCKS_PER_SESSION = 20;

/** The things of the equipment the profile lists. */
export const MAX_TRAINING_EQUIPMENT = 30;

/** The longest goal, in code points once cleaned. */
export const MAX_TRAINING_GOAL_LENGTH = 200;

/** The longest zone of a pain, in code points once cleaned. */
export const MAX_TRAINING_PAIN_ZONE_LENGTH = 60;

/**
 * The longest title (program, session, exercise, block), in code points once cleaned. The
 * longest title of Everkinetic holds 69 characters, in English: room for its translation.
 */
export const MAX_TRAINING_TITLE_LENGTH = 120;

/** The longest short text (a thing of the equipment, a muscle, a phase name, a license). */
export const MAX_TRAINING_SHORT_TEXT_LENGTH = 60;

/** The longest free text (a note, a description, a why, a tip), in code points. */
export const MAX_TRAINING_NOTE_LENGTH = 300;

/**
 * The longest step or mistake of an entry of the catalog, in code points. The longest step of
 * Everkinetic holds 389 characters, in English: about twice as much leaves room for its
 * translation.
 */
export const MAX_TRAINING_EXERCISE_STEP_LENGTH = 800;

/** The fastest pace a block may target, 2:00 /km: faster is a mistake. */
export const MIN_RUN_PACE_SECONDS_PER_KM = 120;

/** The slowest pace a block may target, 20:00 /km: a brisk walk uphill. */
export const MAX_RUN_PACE_SECONDS_PER_KM = 1_200;

/** The longest planned session, and the longest available time, in minutes: ten hours. */
export const MAX_TRAINING_SESSION_MINUTES = 600;

/** The heaviest load, in kilograms. */
export const MAX_TRAINING_LOAD_KG = 500;

/** The finest step of a load, in kilograms: the smallest plates weigh 25 g a side. */
export const TRAINING_LOAD_STEP_KG = 0.05;

/** The longest rest between two sets, in seconds. */
export const MAX_TRAINING_REST_SECONDS = 900;

/** The most repetitions of one set. */
export const MAX_TRAINING_REPS = 200;

/** The most results of a search in the catalog, and how many by default. */
export const MAX_TRAINING_EXERCISE_RESULTS = 50;
const DEFAULT_TRAINING_EXERCISE_RESULTS = 20;

/** The longest set held (a plank), or block of a run, in seconds: six hours for a block. */
const MAX_SET_DURATION_SECONDS = 3_600;
const MAX_BLOCK_DURATION_SECONDS = 6 * 3_600;

/** The longest block by distance, and the longest run, in metres. */
const MAX_BLOCK_DISTANCE_METERS = 100_000;
export const MAX_RUN_DISTANCE_METERS = 300_000;

/** The longest run, in seconds: two days, an ultra-trail. */
export const MAX_RUN_DURATION_SECONDS = 48 * 3_600;

/** The most positive elevation of a run, in metres. */
export const MAX_RUN_ELEVATION_METERS = 20_000;

/** The most repetitions of a block, and intervals held of a run. */
const MAX_BLOCK_REPETITIONS = 50;
export const MAX_RUN_INTERVALS = 100;

/** The longest identifier of an event of the agenda, as Google gives it. */
const MAX_CALENDAR_EVENT_ID_LENGTH = 1_024;

/** The longest slug of the catalog, and the longest path of one of its images. */
const MAX_EXERCISE_SLUG_LENGTH = 80;
const MAX_EXERCISE_IMAGE_PATH_LENGTH = 200;

/** The steps, the mistakes and the muscles or equipment of an entry of the catalog. */
const MAX_EXERCISE_STEPS = 20;
const MAX_EXERCISE_MISTAKES = 10;
const MAX_EXERCISE_TAGS = 10;

/** A goal, of the profile or of a program. */
export const trainingGoalSchema = cleanLineSchema(MAX_TRAINING_GOAL_LENGTH);

/** A title: of a program, a session, an exercise, a block. */
export const trainingTitleSchema = cleanLineSchema(MAX_TRAINING_TITLE_LENGTH);

/** A free text: a note, a description, a why, a tip. */
export const trainingNoteSchema = cleanLineSchema(MAX_TRAINING_NOTE_LENGTH);

const shortTextSchema = cleanLineSchema(MAX_TRAINING_SHORT_TEXT_LENGTH);
const stepSchema = cleanLineSchema(MAX_TRAINING_EXERCISE_STEP_LENGTH);

/** The zone of a pain, as the owner says it: « Genou droit, sous la rotule ». */
export const trainingPainZoneSchema = cleanLineSchema(MAX_TRAINING_PAIN_ZONE_LENGTH);

/** A text that is empty or blank once cleaned reads as none: a field of a form left empty. */
const blankAsNull = (value: unknown) =>
  typeof value === 'string' && cleanLine(value) === '' ? null : value;

/** A facultative free text: `null` when none, an empty one read as none. */
const optionalNoteSchema = z.preprocess(blankAsNull, trainingNoteSchema.nullable());

/** A week of a program, from 1. */
export const trainingWeekNumberSchema = z.int().min(1).max(MAX_TRAINING_PROGRAM_WEEKS);

/** A length of time planned or available, in minutes. */
export const trainingMinutesSchema = z.int().min(1).max(MAX_TRAINING_SESSION_MINUTES);

/** A load, in kilograms, by steps of 0.05 kg (`TRAINING_LOAD_STEP_KG`). */
export const trainingLoadKgSchema = z
  .number()
  .min(0)
  .max(MAX_TRAINING_LOAD_KG)
  .refine(
    (load) =>
      Math.abs(load / TRAINING_LOAD_STEP_KG - Math.round(load / TRAINING_LOAD_STEP_KG)) < 1e-6,
    {
      error: 'A load finer than 0.05 kg.',
    },
  );

const setNumberSchema = z.int().min(1).max(MAX_SETS_PER_EXERCISE);
const repsSchema = z.int().min(0).max(MAX_TRAINING_REPS);
const setDurationSchema = z.int().min(1).max(MAX_SET_DURATION_SECONDS);

/** The level of the owner, or of an exercise of the catalog. */
export const trainingLevelSchema = z.enum(['beginner', 'intermediate', 'advanced']);

/** The days of the week the owner never trains on, each one at most once (`0` is Sunday). */
const excludedWeekdaysSchema = z
  .array(weekdaySchema)
  .max(6)
  .refine((weekdays) => new Set(weekdays).size === weekdays.length, {
    error: 'The same day twice in the week.',
  });

/**
 * When the owner can train: how many sessions a week, how long at most on a weekday and on the
 * weekend, and the days never available — six at most, one day staying free. The sessions fit in
 * the days left, two a day at most.
 */
export const trainingAvailabilitySchema = z
  .object({
    sessionsPerWeek: z.int().min(1).max(MAX_SESSIONS_PER_WEEK),
    maxWeekdayMinutes: trainingMinutesSchema,
    maxWeekendMinutes: trainingMinutesSchema,
    excludedWeekdays: excludedWeekdaysSchema,
  })
  .refine(
    (availability) =>
      availability.sessionsPerWeek <=
      MAX_SESSIONS_PER_DAY * (7 - availability.excludedWeekdays.length),
    { error: 'More sessions than the days left can hold.' },
  );

/** Whether no day holds more than two sessions (`MAX_SESSIONS_PER_DAY`). */
export function trainingSessionsFitDays(sessions: readonly { day: string }[]): boolean {
  const perDay = new Map<string, number>();
  for (const { day } of sessions) {
    const count = (perDay.get(day) ?? 0) + 1;
    if (count > MAX_SESSIONS_PER_DAY) return false;
    perDay.set(day, count);
  }
  return true;
}

/** The error of a day holding too many sessions (`trainingSessionsFitDays`). */
export const TRAINING_SESSIONS_PER_DAY_RULE = {
  error: 'More than two sessions on one day.',
} as const;

/**
 * Whether each session holds an exercise of the catalog once at most, as the server keeps it: the
 * same entry twice would split its sets in two. Free exercises (`exerciseId: null`) never meet.
 */
export function trainingSessionsDistinctExercises(
  sessions: readonly { exercises: readonly { exerciseId: string | null }[] }[],
): boolean {
  return sessions.every((session) => {
    const ids = session.exercises.flatMap(({ exerciseId }) =>
      exerciseId === null ? [] : [exerciseId],
    );
    return new Set(ids).size === ids.length;
  });
}

/** The error of a session holding an exercise of the catalog twice. */
export const TRAINING_SAME_EXERCISE_RULE = {
  error: 'The same exercise of the catalog twice in a session.',
} as const;

const profileFields = {
  goal: trainingGoalSchema,
  /** The day the goal aims at (a race), `null` when none. */
  goalDay: calendarDaySchema.nullable(),
  level: trainingLevelSchema,
  /** What the owner trains with: « salle », « haltères 4–12 kg ». */
  equipment: z.array(shortTextSchema).max(MAX_TRAINING_EQUIPMENT),
  availability: trainingAvailabilitySchema,
  /** The day of the week of the weekly review (`0` is Sunday), and its hour. */
  reviewWeekday: weekdaySchema,
  reviewTime: timeOfDaySchema,
};

/** The profile of the owner: one only (`training_profile`). */
export const trainingProfileSchema = z.object({
  ...profileFields,
  updatedAt: z.iso.datetime(),
});

/** The review by default: Sunday at 19:00. */
export const DEFAULT_TRAINING_REVIEW_WEEKDAY = 0;
export const DEFAULT_TRAINING_REVIEW_TIME = '19:00';

/**
 * The profile created or replaced: no goal day, no equipment and the review on Sunday at 19:00
 * when not said. The card « Créer le programme » carries one too, written when it is validated.
 */
export const trainingProfileRequestSchema = z.object({
  ...profileFields,
  goalDay: profileFields.goalDay.default(null),
  equipment: profileFields.equipment.default([]),
  reviewWeekday: profileFields.reviewWeekday.default(DEFAULT_TRAINING_REVIEW_WEEKDAY),
  reviewTime: profileFields.reviewTime.default(DEFAULT_TRAINING_REVIEW_TIME),
});

/** A pain is followed (`active`) until it is closed (`resolved`). */
export const trainingPainStatusSchema = z.enum(['active', 'resolved']);

const painFields = {
  zone: trainingPainZoneSchema,
  description: optionalNoteSchema,
  /** Since when, as the owner says it: « Depuis 6 mois ». */
  since: optionalNoteSchema,
  /** What wakes it up: « Les escaliers et la descente ». */
  trigger: optionalNoteSchema,
};

/** What the owner says of a pain: its zone, and the rest when known (an empty text is none). */
export const trainingPainFieldsSchema = z.object(painFields);

/** A pain the training follows (`training_pains`). */
export const trainingPainSchema = z.object({
  id: z.uuid(),
  ...painFields,
  status: trainingPainStatusSchema,
  createdAt: z.iso.datetime(),
});

/** A pain from 0 (none) to 10, during a session or on a check. */
export const trainingPainIntensitySchema = z.int().min(0).max(10);

/** The answer of the next morning: the pain better, the same as usual, or worse. */
export const trainingPainTrendSchema = z.enum(['better', 'same', 'worse']);

const painLogFields = {
  id: z.uuid(),
  painId: z.uuid(),
  at: z.iso.datetime(),
};

/**
 * A reading of a pain (`training_pain_logs`): `during` a session, from 0 to 10; the
 * `next_morning` after one, `better`, `same` or `worse`; a `check` asked any time, from 0 to 10.
 * The first two belong to a session; a check may.
 */
export const trainingPainLogSchema = z.discriminatedUnion('moment', [
  z.object({
    ...painLogFields,
    moment: z.literal('during'),
    value: trainingPainIntensitySchema,
    sessionId: z.uuid(),
  }),
  z.object({
    ...painLogFields,
    moment: z.literal('next_morning'),
    value: trainingPainTrendSchema,
    sessionId: z.uuid(),
  }),
  z.object({
    ...painLogFields,
    moment: z.literal('check'),
    value: trainingPainIntensitySchema,
    sessionId: z.uuid().nullable().default(null),
  }),
]);

/** What a phase works on, in one sentence, the volume in it when it counts (#470). */
const trainingPhaseFocusSchema = cleanLineSchema(MAX_TRAINING_PHASE_FOCUS_LENGTH);

const phaseFields = {
  name: shortTextSchema,
  startWeek: trainingWeekNumberSchema,
  endWeek: trainingWeekNumberSchema,
};

const PHASE_ORDER_RULE = {
  error: 'A phase that ends before it starts.',
} as const;

/**
 * A phase of a program: its name, the weeks it spans, both included, and what it works on — `null`
 * for a phase not described yet, as every phase of a program created before #470, whose JSON
 * holds no `focus`: it reads without any migration.
 */
export const trainingPhaseSchema = z
  .object({ ...phaseFields, focus: trainingPhaseFocusSchema.nullable().default(null) })
  .refine((phase) => phase.startWeek <= phase.endWeek, PHASE_ORDER_RULE);

/**
 * The rule of what a new phase works on, which the schema the model sees cannot show (#460): a
 * fixed reason, never the text refused.
 */
const NEW_PHASE_FOCUS_RULE = {
  error: `What the phase works on: one sentence of ${String(MAX_TRAINING_PHASE_FOCUS_LENGTH)} characters at most, never empty.`,
} as const;

/**
 * What a phase works on, as the model writes it — for a new program, or to describe the phases of
 * one already there (#471): cleaned as `trainingPhaseFocusSchema`, refused with its reason when
 * empty or too long.
 */
const newPhaseFocusSchema = z
  .string()
  .refine((focus) => trainingPhaseFocusSchema.safeParse(focus).success, NEW_PHASE_FOCUS_RULE)
  .transform(cleanLine);

/** A phase of a new program, as the model proposes it: what it works on, always. */
export const trainingNewPhaseSchema = z
  .object({ ...phaseFields, focus: newPhaseFocusSchema })
  .refine((phase) => phase.startWeek <= phase.endWeek, PHASE_ORDER_RULE);

/**
 * What the model writes of a phase already there (#471): the week it starts on, which names it,
 * and what it works on.
 */
export const trainingPhaseDescriptionSchema = z.object({
  startWeek: trainingWeekNumberSchema,
  focus: newPhaseFocusSchema,
});

/** A phase described: what it works on, never `null` — the card « Compléter le programme ». */
export const trainingDescribedPhaseSchema = z
  .object({ ...phaseFields, focus: trainingPhaseFocusSchema })
  .refine((phase) => phase.startWeek <= phase.endWeek, PHASE_ORDER_RULE);

/** Whether phases come in order, none overlapping another, none past the week `weeks`. */
export function trainingPhasesFitWeeks(
  phases: readonly Pick<TrainingPhase, 'startWeek' | 'endWeek'>[],
  weeks: number,
): boolean {
  let lastWeek = 0;
  for (const phase of phases) {
    if (phase.startWeek <= lastWeek || phase.endWeek > weeks) return false;
    lastWeek = phase.endWeek;
  }
  return true;
}

/** The error of phases that do not fit (`trainingPhasesFitWeeks`). */
export const TRAINING_PHASES_RULE = {
  error: 'Phases out of order, overlapping, or past the last week.',
} as const;

/** The active program, or one archived. */
export const trainingProgramStatusSchema = z.enum(['active', 'archived']);

/**
 * A program (`training_programs`): its phases in order, none overlapping another, none past its
 * last week.
 */
export const trainingProgramSchema = z
  .object({
    id: z.uuid(),
    title: trainingTitleSchema,
    goal: trainingGoalSchema,
    startDay: calendarDaySchema,
    weeks: trainingWeekNumberSchema,
    phases: z.array(trainingPhaseSchema).min(1).max(MAX_TRAINING_PHASES),
    status: trainingProgramStatusSchema,
  })
  .refine((program) => trainingPhasesFitWeeks(program.phases, program.weeks), TRAINING_PHASES_RULE);

/** The kind of a session: at the gym, at home, a run, a trail. */
export const trainingSessionTypeSchema = z.enum(['gym', 'home', 'run', 'trail']);

/** Whether a session is a run or a trail: the only ones with run blocks and a run noted. */
export function isTrainingRunType(type: TrainingSessionType): boolean {
  return type === 'run' || type === 'trail';
}

/** A session `planned`, then `done` or `skipped`. A session moved stays `planned`. */
export const trainingSessionStatusSchema = z.enum(['planned', 'done', 'skipped']);

/**
 * A block of a run: a label, a duration or a distance (one of the two), repeated `repetitions`
 * times (once when `null`), at a pace between two bounds in seconds per kilometre — the minimum
 * the faster, at most equal to the maximum — and the feeling expected.
 */
export const trainingRunBlockSchema = z
  .object({
    label: trainingTitleSchema,
    durationSeconds: z.int().min(1).max(MAX_BLOCK_DURATION_SECONDS).nullable(),
    distanceMeters: z.int().min(1).max(MAX_BLOCK_DISTANCE_METERS).nullable(),
    repetitions: z.int().min(1).max(MAX_BLOCK_REPETITIONS).nullable(),
    paceMinSecondsPerKm: z.int().min(MIN_RUN_PACE_SECONDS_PER_KM).max(MAX_RUN_PACE_SECONDS_PER_KM),
    paceMaxSecondsPerKm: z.int().min(MIN_RUN_PACE_SECONDS_PER_KM).max(MAX_RUN_PACE_SECONDS_PER_KM),
    expectedFeeling: trainingNoteSchema,
  })
  .refine((block) => (block.durationSeconds === null) !== (block.distanceMeters === null), {
    error: 'A block has a duration or a distance, one of the two.',
  })
  .refine((block) => block.paceMinSecondsPerKm <= block.paceMaxSecondsPerKm, {
    error: 'A minimum pace above the maximum.',
  })
  // For the model: its schema shows no refinement (#460).
  .describe(
    'A block of a run: durationSeconds or distanceMeters, never both: the one given, the other ' +
      'null. repetitions null for once. Paces in seconds per km, paceMinSecondsPerKm at most ' +
      'paceMaxSecondsPerKm.',
  );

/** The blocks of a session: none unless it is a run (`isTrainingRunType`). */
export const TRAINING_RUN_BLOCKS_RULE = {
  error: 'Run blocks on a session that is not a run.',
} as const;

/** Whether the run blocks of a session belong to it (`TRAINING_RUN_BLOCKS_RULE`). */
export function trainingRunBlocksBelong(session: {
  type: TrainingSessionType;
  runBlocks: readonly unknown[];
}): boolean {
  return session.runBlocks.length === 0 || isTrainingRunType(session.type);
}

const plannedExerciseFields = {
  /** An entry of the catalog, or `null` for a free exercise. */
  exerciseId: z.uuid().nullable(),
  name: trainingTitleSchema,
  sets: setNumberSchema,
  reps: z.int().min(1).max(MAX_TRAINING_REPS).nullable(),
  durationSeconds: setDurationSchema.nullable(),
  loadKg: trainingLoadKgSchema.nullable(),
  restSeconds: z.int().min(0).max(MAX_TRAINING_REST_SECONDS),
  painTip: trainingNoteSchema.nullable(),
};

const REPS_OR_DURATION_RULE = {
  error: 'A set has repetitions or a duration, one of the two.',
} as const;

const repsOrDuration = (exercise: { reps: number | null; durationSeconds: number | null }) =>
  (exercise.reps === null) !== (exercise.durationSeconds === null);

/**
 * An exercise planned: an entry of the catalog or a free one; so many sets of so many repetitions
 * or of a duration (one of the two), at a load or none, with a rest between sets, and a tip tied
 * to a pain.
 */
export const trainingPlannedExerciseSchema = z
  .object(plannedExerciseFields)
  .refine(repsOrDuration, REPS_OR_DURATION_RULE);

/** An exercise of a session (`training_session_exercises`), at its position. */
export const trainingSessionExerciseSchema = z
  .object({
    id: z.uuid(),
    sessionId: z.uuid(),
    position: z
      .int()
      .min(0)
      .max(MAX_EXERCISES_PER_SESSION - 1),
    ...plannedExerciseFields,
  })
  .refine(repsOrDuration, REPS_OR_DURATION_RULE);

const sessionFields = {
  id: z.uuid(),
  programId: z.uuid(),
  weekNumber: trainingWeekNumberSchema,
  day: calendarDaySchema,
  /** The hour planned, `null` when the day alone is. */
  time: timeOfDaySchema.nullable(),
  type: trainingSessionTypeSchema,
  title: trainingTitleSchema,
  plannedMinutes: trainingMinutesSchema,
  /** « Pourquoi cette séance ». */
  why: trainingNoteSchema.nullable(),
  status: trainingSessionStatusSchema,
  /** The day it was planned on before a move, `null` when never moved. */
  originalDay: calendarDaySchema.nullable(),
  /** Its event in the agenda, `null` when none. */
  calendarEventId: z.string().min(1).max(MAX_CALENDAR_EVENT_ID_LENGTH).nullable(),
  /** The blocks of a run or a trail; none for another session. */
  runBlocks: z.array(trainingRunBlockSchema).max(MAX_RUN_BLOCKS_PER_SESSION),
  updatedAt: z.iso.datetime(),
};

/** A session of a program (`training_sessions`). */
export const trainingSessionSchema = z
  .object(sessionFields)
  .refine(trainingRunBlocksBelong, TRAINING_RUN_BLOCKS_RULE);

const setDoneFields = {
  /** Zero for a set failed. */
  reps: repsSchema.nullable(),
  loadKg: trainingLoadKgSchema.nullable(),
  durationSeconds: setDurationSchema.nullable(),
};

const SET_DONE_RULE = { error: 'A set done has repetitions or a duration.' } as const;
const setDoneHasMeasure = (set: { reps: number | null; durationSeconds: number | null }) =>
  set.reps !== null || set.durationSeconds !== null;

/** What a set done measured, as a card shows it: its repetitions or its duration, its load. */
export const trainingSetDoneSchema = z
  .object(setDoneFields)
  .refine(setDoneHasMeasure, SET_DONE_RULE);

/** A set done (`training_set_logs`): its repetitions or its duration, at least one. */
export const trainingSetLogSchema = z
  .object({
    id: z.uuid(),
    sessionExerciseId: z.uuid(),
    setNumber: setNumberSchema,
    ...setDoneFields,
    at: z.iso.datetime(),
  })
  .refine(setDoneHasMeasure, SET_DONE_RULE);

const runDoneFields = {
  distanceMeters: z.int().min(1).max(MAX_RUN_DISTANCE_METERS).nullable(),
  durationSeconds: z.int().min(1).max(MAX_RUN_DURATION_SECONDS),
  elevationGainMeters: z.int().min(0).max(MAX_RUN_ELEVATION_METERS).nullable(),
  intervalsDone: z.int().min(0).max(MAX_RUN_INTERVALS).nullable(),
  note: trainingNoteSchema.nullable(),
};

/** What a run measured: its duration, the rest optional. */
export const trainingRunDoneSchema = z.object(runDoneFields);

/** A run noted after (`training_run_logs`): its duration, the rest optional. */
export const trainingRunLogSchema = z.object({ sessionId: z.uuid(), ...runDoneFields });

/** The form before the session: tired, normal, fresh. */
export const trainingFormSchema = z.enum(['tired', 'normal', 'fresh']);

/** The difficulty of a session, from 1 (very easy) to 10 (maximal). */
export const trainingDifficultySchema = z.int().min(1).max(10);

/** The feeling at the end of a session (`training_feedback`). */
export const trainingFeedbackSchema = z.object({
  sessionId: z.uuid(),
  difficulty: trainingDifficultySchema,
  form: trainingFormSchema,
  note: trainingNoteSchema.nullable(),
  at: z.iso.datetime(),
});

/** A pain during the session, as the feeling screen asks it. */
const painDuringSchema = z.object({ painId: z.uuid(), value: trainingPainIntensitySchema });

/** The pains during a session: each pain followed at most once. */
const painsDuringSchema = z
  .array(painDuringSchema)
  .max(MAX_TRAINING_PAINS)
  .refine((pains) => new Set(pains.map((pain) => pain.painId)).size === pains.length, {
    error: 'The same pain twice.',
  });

/**
 * A session with its exercises in order, each at its own position; the sets done of its
 * exercises; its run noted (a run or a trail only) and its feeling, `null` until given — all of
 * this session.
 */
export const trainingSessionDetailSchema = z
  .object({
    ...sessionFields,
    exercises: z.array(trainingSessionExerciseSchema).max(MAX_EXERCISES_PER_SESSION),
    setLogs: z.array(trainingSetLogSchema).max(MAX_EXERCISES_PER_SESSION * MAX_SETS_PER_EXERCISE),
    runLog: trainingRunLogSchema.nullable(),
    feedback: trainingFeedbackSchema.nullable(),
    /** The pains noted during it with the feeling: what the feeling screen shows again. */
    painsDuring: painsDuringSchema,
  })
  .refine(trainingRunBlocksBelong, TRAINING_RUN_BLOCKS_RULE)
  .refine(
    (session) =>
      new Set(session.exercises.map((exercise) => exercise.position)).size ===
      session.exercises.length,
    { error: 'Two exercises at the same position.' },
  )
  .refine((session) => session.exercises.every((exercise) => exercise.sessionId === session.id), {
    error: 'An exercise of another session.',
  })
  .refine(
    (session) => {
      const ids = new Set(session.exercises.map((exercise) => exercise.id));
      return session.setLogs.every((set) => ids.has(set.sessionExerciseId));
    },
    { error: 'A set done of an exercise the session does not hold.' },
  )
  .refine(
    (session) =>
      session.runLog === null ||
      (isTrainingRunType(session.type) && session.runLog.sessionId === session.id),
    { error: 'A run noted of another session, or on a session that is not a run.' },
  )
  .refine((session) => session.feedback === null || session.feedback.sessionId === session.id, {
    error: 'A feeling of another session.',
  });

/**
 * Where an entry of the catalog comes from: Everkinetic (drawings), free-exercise-db (the
 * stretches, with photos), or Murphy (an exercise found aside).
 */
export const trainingExerciseSourceSchema = z.enum(['everkinetic', 'free-exercise-db', 'murphy']);

/**
 * A path of an image of the catalog, relative to the data of the server: no climbing out. A
 * drawing (`.svg`) or a photo (`.jpg`).
 */
const exerciseImagePathSchema = z
  .string()
  .max(MAX_EXERCISE_IMAGE_PATH_LENGTH)
  .regex(/^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*\.(?:svg|jpg)$/);

const exerciseSummaryFields = {
  id: z.uuid(),
  slug: z
    .string()
    .max(MAX_EXERCISE_SLUG_LENGTH)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  name: trainingTitleSchema,
  /** Whether its texts are in French, or kept in English for want of a translation. */
  translated: z.boolean(),
  primaryMuscles: z.array(shortTextSchema).max(MAX_EXERCISE_TAGS),
  equipment: z.array(shortTextSchema).max(MAX_EXERCISE_TAGS),
  level: trainingLevelSchema.nullable(),
  source: trainingExerciseSourceSchema,
};

/**
 * An entry of the catalog (`exercises`). An entry of Everkinetic or of free-exercise-db carries
 * its license; one Murphy added has no image.
 */
export const trainingExerciseSchema = z
  .object({
    ...exerciseSummaryFields,
    steps: z.array(stepSchema).max(MAX_EXERCISE_STEPS),
    mistakes: z.array(stepSchema).max(MAX_EXERCISE_MISTAKES),
    secondaryMuscles: z.array(shortTextSchema).max(MAX_EXERCISE_TAGS),
    /** The drawings (or photos) of the start and of the end, `null` for an entry without any. */
    images: z.object({ start: exerciseImagePathSchema, end: exerciseImagePathSchema }).nullable(),
    license: shortTextSchema.nullable(),
  })
  .refine((entry) => entry.source === 'murphy' || entry.license !== null, {
    error: 'An imported entry without its license.',
  })
  .refine((entry) => entry.source !== 'murphy' || entry.images === null, {
    error: 'Images on an entry Murphy added.',
  });

/** An entry of the catalog as a search lists it: whether it has drawings, not their paths. */
export const trainingExerciseSummarySchema = z.object({
  ...exerciseSummaryFields,
  hasImages: z.boolean(),
});

/*
 * The routes of the training, behind the access code like every other route (#325, #326):
 * - the profile: `trainingProfileResponseSchema`; created or replaced with
 *   `trainingProfileRequestSchema`, changed with `trainingProfileUpdateRequestSchema`;
 * - the pains: `trainingPainsResponseSchema`; one created with `trainingPainCreateRequestSchema`,
 *   changed or closed with `trainingPainUpdateRequestSchema`; its history,
 *   `trainingPainHistoryResponseSchema`;
 * - the active program and its current week: `trainingActiveProgramResponseSchema`; the week `n`:
 *   `trainingWeekResponseSchema`; one session, `trainingSessionDetailSchema`;
 * - a set done: `trainingSetLogRequestSchema`; a run noted: `trainingRunLogRequestSchema`; the
 *   feeling and the pains during: `trainingFeedbackRequestSchema`;
 * - move, postpone or skip a session: `trainingSessionRescheduleRequestSchema`;
 * - the history: `trainingHistoryResponseSchema`; the progress of an exercise,
 *   `trainingExerciseProgressResponseSchema`; of every exercise and of the runs,
 *   `trainingProgressResponseSchema`;
 * - the answer of the next morning: `trainingNextMorningRequestSchema`;
 * - the catalog: a search, `trainingExerciseSearchQuerySchema` (the query string) answered with
 *   `trainingExerciseSearchResponseSchema`; an entry, `trainingExerciseSchema`.
 */

/** The profile, `null` before the owner gave one. */
export const trainingProfileResponseSchema = z.object({
  profile: trainingProfileSchema.nullable(),
});

/** The pains, read one by one: a damaged one is left out, the others kept. */
export const trainingPainsResponseSchema = z.object({ pains: readEach(trainingPainSchema) });

/** A pain and its readings, read one by one, the oldest first. */
export const trainingPainHistoryResponseSchema = z.object({
  pain: trainingPainSchema,
  logs: readEach(trainingPainLogSchema),
});

const weekSessionsSchema = z.array(trainingSessionDetailSchema).max(MAX_SESSIONS_READ_PER_WEEK);

/**
 * Whether a week fits its program: none without a program; with one, a week of the program, its
 * sessions all of that week and of that program.
 */
function weekFitsProgram(week: {
  program: TrainingProgram | null;
  weekNumber: number | null;
  sessions: readonly TrainingSessionDetail[];
}): boolean {
  if (week.program === null || week.weekNumber === null) {
    return week.program === week.weekNumber && week.sessions.length === 0;
  }
  const { weekNumber } = week;
  const programId = week.program.id;
  return (
    weekNumber <= week.program.weeks &&
    week.sessions.every(
      (session) => session.weekNumber === weekNumber && session.programId === programId,
    )
  );
}

const WEEK_RULE = {
  error:
    'A week past its program, a session of another week or program, or sessions without a program.',
} as const;

/**
 * The week `n` of the active program, its sessions with their exercises. Without a program (the
 * empty state of the page), `program` is `null` and the week has no session.
 */
export const trainingWeekResponseSchema = z
  .object({
    program: trainingProgramSchema.nullable(),
    weekNumber: trainingWeekNumberSchema,
    sessions: weekSessionsSchema,
  })
  .refine(
    (week) =>
      weekFitsProgram({ ...week, weekNumber: week.program === null ? null : week.weekNumber }),
    WEEK_RULE,
  );

/**
 * The active program and its current week, as the page opens on it: the app does not know the
 * week yet. Without a program, `program` and `currentWeek` are both `null` and there is no
 * session. `today` and `time` are the day and the hour of the server, in its time zone, which
 * chose the week: the app reads « today » and the hour of the weekly review from them.
 */
export const trainingActiveProgramResponseSchema = z
  .object({
    program: trainingProgramSchema.nullable(),
    currentWeek: trainingWeekNumberSchema.nullable(),
    sessions: weekSessionsSchema,
    today: calendarDaySchema,
    time: timeOfDaySchema,
  })
  .refine((active) => weekFitsProgram({ ...active, weekNumber: active.currentWeek }), WEEK_RULE);

/**
 * A session done, as the history lists it: in detail — its exercises and sets done, its run noted,
 * its feeling and the pains during it. The history holds the sessions `done` alone.
 */
const historySessionSchema = trainingSessionDetailSchema.refine(
  (session) => session.status === 'done',
  { error: 'A session not done.' },
);

/**
 * A week of the history: how many sessions it planned, whatever became of them (« 2 séances sur
 * 5 »), and its sessions done read one by one — a damaged one, one not done, or one of another
 * week, is left out.
 */
const historyWeekSchema = z
  .object({
    weekNumber: trainingWeekNumberSchema,
    plannedSessions: z.int().min(0).max(MAX_SESSIONS_READ_PER_WEEK),
    sessions: readEach(historySessionSchema),
  })
  .transform((week) => ({
    ...week,
    sessions: week.sessions.filter((session) => session.weekNumber === week.weekNumber),
  }));

/** The history of the active program: the sessions done, by week. */
export const trainingHistoryResponseSchema = z.object({
  weeks: z.array(historyWeekSchema).max(MAX_TRAINING_PROGRAM_WEEKS),
});

/**
 * The workload of an exercise in one session: the sets and repetitions done, the sum of the
 * repetitions times the load, and the heaviest load (`null` without any).
 */
const exerciseProgressPointSchema = z.object({
  sessionId: z.uuid(),
  day: calendarDaySchema,
  sets: z.int().min(0).max(MAX_SETS_PER_EXERCISE),
  reps: z
    .int()
    .min(0)
    .max(MAX_SETS_PER_EXERCISE * MAX_TRAINING_REPS),
  workloadKg: z
    .number()
    .min(0)
    .max(MAX_SETS_PER_EXERCISE * MAX_TRAINING_REPS * MAX_TRAINING_LOAD_KG),
  maxLoadKg: trainingLoadKgSchema.nullable(),
});

/** The progress of an exercise of the catalog: its workload session by session, the oldest first. */
export const trainingExerciseProgressResponseSchema = z.object({
  exerciseId: z.uuid(),
  name: trainingTitleSchema,
  points: readEach(exerciseProgressPointSchema),
});

/**
 * The kind of an exercise, as its sets done tell it (#529): with a load (a set noted with more
 * than 0 kg), else timed (a set with a duration), else at body weight.
 */
export const trainingProgressKindSchema = z.enum(['load', 'reps', 'duration']);

/**
 * An exercise in one session done: the measure of its kind — the heaviest load (kg), the most
 * repetitions in one set, the longest set (s) — and its sets as noted, in order. An exercise
 * outside the catalog may come twice in a session under the same name: its sets are then all
 * there.
 */
const progressPointSchema = z.object({
  sessionId: z.uuid(),
  day: calendarDaySchema,
  value: z
    .number()
    .min(0)
    .max(Math.max(MAX_TRAINING_LOAD_KG, MAX_TRAINING_REPS, MAX_SET_DURATION_SECONDS)),
  sets: z
    .array(trainingSetDoneSchema)
    .min(1)
    .max(MAX_EXERCISES_PER_SESSION * MAX_SETS_PER_EXERCISE),
});

/**
 * The curve of an exercise: one of the catalog (`exerciseId`), or one outside it, known by its
 * name; `key` tells them apart. Its points are read one by one, the oldest first; an exercise
 * without any point left is left out.
 */
const progressExerciseSchema = z
  .object({
    key: z
      .string()
      .min(1)
      .max(MAX_TRAINING_TITLE_LENGTH + 40),
    exerciseId: z.uuid().nullable(),
    name: trainingTitleSchema,
    kind: trainingProgressKindSchema,
    points: readEach(progressPointSchema),
  })
  .refine((exercise) => exercise.points.length > 0, { error: 'An exercise without any point.' });

/** A run noted of a session done; one without a distance has no pace. */
const progressRunSchema = z.object({
  sessionId: z.uuid(),
  day: calendarDaySchema,
  type: trainingSessionTypeSchema.refine(isTrainingRunType, { error: 'Not a run.' }),
  title: trainingTitleSchema,
  distanceMeters: runDoneFields.distanceMeters,
  durationSeconds: runDoneFields.durationSeconds,
  elevationGainMeters: runDoneFields.elevationGainMeters,
});

/**
 * The progress of every exercise done and of the runs, in one reading (#529): the exercises the
 * latest done first, the runs the oldest first; each read one by one.
 */
export const trainingProgressResponseSchema = z.object({
  exercises: readEach(progressExerciseSchema),
  runs: readEach(progressRunSchema),
});

const nonEmpty = { error: 'Nothing to change.' } as const;
const hasAField = (change: object) => Object.keys(change).length > 0;

/** The profile changed: any of its fields, one at least. */
export const trainingProfileUpdateRequestSchema = z
  .object(profileFields)
  .partial()
  .refine(hasAField, nonEmpty);

/** A pain created: its zone, the rest when known (an empty field of the form is none). */
export const trainingPainCreateRequestSchema = z.object({
  zone: painFields.zone,
  description: painFields.description.default(null),
  since: painFields.since.default(null),
  trigger: painFields.trigger.default(null),
});

/** A pain changed, or closed (`status: 'resolved'`): any of its fields, one at least. */
export const trainingPainUpdateRequestSchema = z
  .object({ ...painFields, status: trainingPainStatusSchema })
  .partial()
  .refine(hasAField, nonEmpty);

/**
 * A set done, sent while the session runs. `at`, when the app queued it offline: the moment it
 * was done, rather than the moment it reached the server.
 */
export const trainingSetLogRequestSchema = z
  .object({
    sessionExerciseId: z.uuid(),
    setNumber: setNumberSchema,
    reps: setDoneFields.reps.default(null),
    loadKg: setDoneFields.loadKg.default(null),
    durationSeconds: setDoneFields.durationSeconds.default(null),
    at: z.iso.datetime().optional(),
  })
  .refine(setDoneHasMeasure, SET_DONE_RULE);

/** A run noted: its duration, the rest when known (an empty note is none). */
export const trainingRunLogRequestSchema = z.object({
  distanceMeters: runDoneFields.distanceMeters.default(null),
  durationSeconds: runDoneFields.durationSeconds,
  elevationGainMeters: runDoneFields.elevationGainMeters.default(null),
  intervalsDone: runDoneFields.intervalsDone.default(null),
  note: optionalNoteSchema.default(null),
});

/** The feeling at the end of a session, with the pains during it (an empty note is none). */
export const trainingFeedbackRequestSchema = z.object({
  difficulty: trainingDifficultySchema,
  form: trainingFormSchema,
  note: optionalNoteSchema.default(null),
  pains: painsDuringSchema.default([]),
  /** When it was given, for a feeling queued offline (#463); now otherwise. */
  at: z.iso.datetime().optional(),
});

/**
 * A session moved to another day of its week, postponed, or skipped. Moved without an hour, it
 * keeps its own; `time: null` takes it away. From the page, it applies at once: the owner does
 * it. Postponed, it goes to the same day of the week, the week after; the server refuses it past
 * the last week of the program.
 */
export const trainingSessionRescheduleRequestSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('move'),
    day: calendarDaySchema,
    time: timeOfDaySchema.nullable().optional(),
  }),
  z.object({ action: z.literal('postpone') }),
  z.object({ action: z.literal('skip') }),
]);

/**
 * The answer of the notification of the next morning, for a pain and the session before. `at`,
 * when the app queued it offline: the moment the owner answered.
 */
export const trainingNextMorningRequestSchema = z.object({
  painId: z.uuid(),
  sessionId: z.uuid(),
  value: trainingPainTrendSchema,
  at: z.iso.datetime().optional(),
});

/** An empty criterion of a query string reads as absent. */
const absentIfBlank = (value: unknown) =>
  typeof value === 'string' && cleanLine(value) === '' ? undefined : value;

const criterionSchema = z.preprocess(absentIfBlank, shortTextSchema.optional());

/**
 * A search in the catalog, as its query string gives it: by name (`q`), muscle or equipment, one
 * criterion at least; `limit` results, 20 by default — an empty `limit` too.
 */
export const trainingExerciseSearchQuerySchema = z
  .object({
    q: criterionSchema,
    muscle: criterionSchema,
    equipment: criterionSchema,
    limit: z.preprocess(
      absentIfBlank,
      z.coerce
        .number()
        .int()
        .min(1)
        .max(MAX_TRAINING_EXERCISE_RESULTS)
        .default(DEFAULT_TRAINING_EXERCISE_RESULTS),
    ),
  })
  .refine(
    (query) => query.q !== undefined || query.muscle !== undefined || query.equipment !== undefined,
    { error: 'A search without any criterion.' },
  );

/** The entries a search found, read one by one, the best first. */
export const trainingExerciseSearchResponseSchema = z.object({
  exercises: readEach(trainingExerciseSummarySchema),
});

export type TrainingLevel = z.infer<typeof trainingLevelSchema>;
export type TrainingAvailability = z.infer<typeof trainingAvailabilitySchema>;
export type TrainingProfile = z.infer<typeof trainingProfileSchema>;
export type TrainingPainStatus = z.infer<typeof trainingPainStatusSchema>;
export type TrainingPain = z.infer<typeof trainingPainSchema>;
export type TrainingPainTrend = z.infer<typeof trainingPainTrendSchema>;
export type TrainingPainLog = z.infer<typeof trainingPainLogSchema>;
export type TrainingPainMoment = TrainingPainLog['moment'];
export type TrainingPhase = z.infer<typeof trainingPhaseSchema>;
export type TrainingProgramStatus = z.infer<typeof trainingProgramStatusSchema>;
export type TrainingProgram = z.infer<typeof trainingProgramSchema>;
export type TrainingSessionType = z.infer<typeof trainingSessionTypeSchema>;
export type TrainingSessionStatus = z.infer<typeof trainingSessionStatusSchema>;
export type TrainingRunBlock = z.infer<typeof trainingRunBlockSchema>;
export type TrainingPlannedExercise = z.infer<typeof trainingPlannedExerciseSchema>;
export type TrainingSession = z.infer<typeof trainingSessionSchema>;
export type TrainingSessionExercise = z.infer<typeof trainingSessionExerciseSchema>;
export type TrainingSessionDetail = z.infer<typeof trainingSessionDetailSchema>;
export type TrainingSetDone = z.infer<typeof trainingSetDoneSchema>;
export type TrainingSetLog = z.infer<typeof trainingSetLogSchema>;
export type TrainingRunDone = z.infer<typeof trainingRunDoneSchema>;
export type TrainingRunLog = z.infer<typeof trainingRunLogSchema>;
export type TrainingForm = z.infer<typeof trainingFormSchema>;
export type TrainingFeedback = z.infer<typeof trainingFeedbackSchema>;
export type TrainingExerciseSource = z.infer<typeof trainingExerciseSourceSchema>;
export type TrainingExercise = z.infer<typeof trainingExerciseSchema>;
export type TrainingExerciseSummary = z.infer<typeof trainingExerciseSummarySchema>;
export type TrainingProfileResponse = z.infer<typeof trainingProfileResponseSchema>;
export type TrainingPainsResponse = z.infer<typeof trainingPainsResponseSchema>;
export type TrainingPainHistoryResponse = z.infer<typeof trainingPainHistoryResponseSchema>;
export type TrainingWeekResponse = z.infer<typeof trainingWeekResponseSchema>;
export type TrainingActiveProgramResponse = z.infer<typeof trainingActiveProgramResponseSchema>;
export type TrainingHistoryResponse = z.infer<typeof trainingHistoryResponseSchema>;
export type TrainingExerciseProgressResponse = z.infer<
  typeof trainingExerciseProgressResponseSchema
>;
export type TrainingProgressKind = z.infer<typeof trainingProgressKindSchema>;
export type TrainingProgressResponse = z.infer<typeof trainingProgressResponseSchema>;
export type TrainingProgressExercise = TrainingProgressResponse['exercises'][number];
export type TrainingProgressPoint = TrainingProgressExercise['points'][number];
export type TrainingProgressRun = TrainingProgressResponse['runs'][number];
export type TrainingExerciseSearchQuery = z.infer<typeof trainingExerciseSearchQuerySchema>;
export type TrainingExerciseSearchResponse = z.infer<typeof trainingExerciseSearchResponseSchema>;
export type TrainingProfileRequest = z.infer<typeof trainingProfileRequestSchema>;
export type TrainingProfileUpdateRequest = z.infer<typeof trainingProfileUpdateRequestSchema>;
export type TrainingPainCreateRequest = z.infer<typeof trainingPainCreateRequestSchema>;
export type TrainingPainUpdateRequest = z.infer<typeof trainingPainUpdateRequestSchema>;
export type TrainingSetLogRequest = z.infer<typeof trainingSetLogRequestSchema>;
export type TrainingRunLogRequest = z.infer<typeof trainingRunLogRequestSchema>;
export type TrainingFeedbackRequest = z.infer<typeof trainingFeedbackRequestSchema>;
export type TrainingSessionRescheduleRequest = z.infer<
  typeof trainingSessionRescheduleRequestSchema
>;
export type TrainingNextMorningRequest = z.infer<typeof trainingNextMorningRequestSchema>;
