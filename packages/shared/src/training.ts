import { z } from 'zod';
import { cleanListText } from './lists';
import { readEach } from './readEach';
import { timeOfDaySchema, weekdaySchema } from './reminders';

/*
 * The training: the owner's profile, the pains followed, the program and its sessions, what was
 * done of them. Every text follows the rule of the lists (`cleanListText`): one line, the hidden
 * characters removed, capped in code points once cleaned. The days are `YYYY-MM-DD`, days the
 * calendar holds; the hours `HH:mm`, local to the server's time zone.
 */

/** The active program: one at a time. */
export const MAX_ACTIVE_TRAINING_PROGRAMS = 1;

/** The archived programs kept beside the active one. */
export const MAX_ARCHIVED_TRAINING_PROGRAMS = 20;

/** The pains followed, active and resolved together. */
export const MAX_TRAINING_PAINS = 30;

/** The sessions of one week: two a day at most. */
export const MAX_SESSIONS_PER_WEEK = 14;

/** The exercises of one session. */
export const MAX_EXERCISES_PER_SESSION = 20;

/** The sets of one exercise. */
export const MAX_SETS_PER_EXERCISE = 20;

/** The longest program: one year. */
export const MAX_TRAINING_PROGRAM_WEEKS = 52;

/** The phases of one program. */
export const MAX_TRAINING_PHASES = 12;

/** The blocks of one run: warm-up, intervals, cool-down and a few more. */
export const MAX_RUN_BLOCKS_PER_SESSION = 20;

/** The things of the equipment the profile lists. */
export const MAX_TRAINING_EQUIPMENT = 30;

/** The longest goal, in code points once cleaned. */
export const MAX_TRAINING_GOAL_LENGTH = 200;

/** The longest zone of a pain, in code points once cleaned. */
export const MAX_TRAINING_PAIN_ZONE_LENGTH = 60;

/** The longest title (program, session, exercise, block), in code points once cleaned. */
export const MAX_TRAINING_TITLE_LENGTH = 80;

/** The longest short text (a thing of the equipment, a muscle, a phase name, a license). */
export const MAX_TRAINING_SHORT_TEXT_LENGTH = 60;

/** The longest free text (a note, a description, a why, a step, a tip), in code points. */
export const MAX_TRAINING_NOTE_LENGTH = 300;

/** The fastest pace a block may target, 2:00 /km: faster is a mistake. */
export const MIN_RUN_PACE_SECONDS_PER_KM = 120;

/** The slowest pace a block may target, 20:00 /km: a brisk walk uphill. */
export const MAX_RUN_PACE_SECONDS_PER_KM = 1_200;

/** The longest planned session, and the longest available time, in minutes: ten hours. */
export const MAX_TRAINING_SESSION_MINUTES = 600;

/** The heaviest load, in kilograms. */
export const MAX_TRAINING_LOAD_KG = 500;

/** The longest rest between two sets, in seconds. */
export const MAX_TRAINING_REST_SECONDS = 900;

/** The most repetitions of one set. */
export const MAX_TRAINING_REPS = 200;

/** The longest set held (a plank), or block of a run, in seconds: six hours for a block. */
const MAX_SET_DURATION_SECONDS = 3_600;
const MAX_BLOCK_DURATION_SECONDS = 6 * 3_600;

/** The longest block by distance, and the longest run, in metres. */
const MAX_BLOCK_DISTANCE_METERS = 100_000;
const MAX_RUN_DISTANCE_METERS = 300_000;

/** The longest run, in seconds: two days, an ultra-trail. */
const MAX_RUN_DURATION_SECONDS = 48 * 3_600;

/** The most positive elevation of a run, in metres. */
const MAX_RUN_ELEVATION_METERS = 20_000;

/** The most repetitions of a block, and intervals held of a run. */
const MAX_BLOCK_REPETITIONS = 50;
const MAX_RUN_INTERVALS = 100;

/** The longest identifier of an event of the agenda, as Google gives it. */
const MAX_CALENDAR_EVENT_ID_LENGTH = 1_024;

/** The longest slug of the catalog, and the longest path of one of its images. */
const MAX_EXERCISE_SLUG_LENGTH = 80;
const MAX_EXERCISE_IMAGE_PATH_LENGTH = 200;

/** The steps, the mistakes and the muscles or equipment of an entry of the catalog. */
const MAX_EXERCISE_STEPS = 20;
const MAX_EXERCISE_MISTAKES = 10;
const MAX_EXERCISE_TAGS = 10;

/**
 * A text of the training, cleaned like a list's (`cleanListText`): one line, the hidden characters
 * removed, the spaces collapsed; then 1 to `max` code points.
 */
export function trainingTextSchema(max: number) {
  return z.string().transform(cleanListText).pipe(z.string().min(1).max(max));
}

const goalSchema = trainingTextSchema(MAX_TRAINING_GOAL_LENGTH);
const titleSchema = trainingTextSchema(MAX_TRAINING_TITLE_LENGTH);
const shortTextSchema = trainingTextSchema(MAX_TRAINING_SHORT_TEXT_LENGTH);
const noteSchema = trainingTextSchema(MAX_TRAINING_NOTE_LENGTH);

/** The zone of a pain, as the owner says it: « Genou droit, sous la rotule ». */
export const trainingPainZoneSchema = trainingTextSchema(MAX_TRAINING_PAIN_ZONE_LENGTH);

/**
 * A day of the training, `YYYY-MM-DD`: a day the calendar holds (not the 30th of February), from
 * 1970 on like the days of the reminders.
 */
export const trainingDaySchema = z.iso
  .date()
  .refine((day) => day >= '1970-01-01', { error: 'A day before 1970.' });

/** A week of a program, from 1. */
export const trainingWeekNumberSchema = z.int().min(1).max(MAX_TRAINING_PROGRAM_WEEKS);

/** A length of time planned or available, in minutes. */
export const trainingMinutesSchema = z.int().min(1).max(MAX_TRAINING_SESSION_MINUTES);

const loadKgSchema = z.number().min(0).max(MAX_TRAINING_LOAD_KG);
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
 * weekend, and the days never available — six at most, one day staying free.
 */
export const trainingAvailabilitySchema = z.object({
  sessionsPerWeek: z.int().min(1).max(MAX_SESSIONS_PER_WEEK),
  maxWeekdayMinutes: trainingMinutesSchema,
  maxWeekendMinutes: trainingMinutesSchema,
  excludedWeekdays: excludedWeekdaysSchema,
});

const profileFields = {
  goal: goalSchema,
  /** The day the goal aims at (a race), `null` when none. */
  goalDay: trainingDaySchema.nullable(),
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

/** A pain is followed (`active`) until it is closed (`resolved`). */
export const trainingPainStatusSchema = z.enum(['active', 'resolved']);

const painFields = {
  zone: trainingPainZoneSchema,
  description: noteSchema.nullable(),
  /** Since when, as the owner says it: « Depuis 6 mois ». */
  since: noteSchema.nullable(),
  /** What wakes it up: « Les escaliers et la descente ». */
  trigger: noteSchema.nullable(),
};

/** What the owner says of a pain: its zone, and the rest when known. */
export const trainingPainFieldsSchema = z.object(painFields);

/** A pain the training follows (`training_pains`). */
export const trainingPainSchema = z.object({
  id: z.uuid(),
  ...painFields,
  status: trainingPainStatusSchema,
  createdAt: z.iso.datetime(),
});

/** A pain from 0 (none) to 10, during a session or on a check. */
export const painIntensitySchema = z.int().min(0).max(10);

/** The answer of the next morning: the pain better, the same as usual, or worse. */
export const painTrendSchema = z.enum(['better', 'same', 'worse']);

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
    value: painIntensitySchema,
    sessionId: z.uuid(),
  }),
  z.object({
    ...painLogFields,
    moment: z.literal('next_morning'),
    value: painTrendSchema,
    sessionId: z.uuid(),
  }),
  z.object({
    ...painLogFields,
    moment: z.literal('check'),
    value: painIntensitySchema,
    sessionId: z.uuid().nullable().default(null),
  }),
]);

/** A phase of a program: its name and the weeks it spans, both included. */
export const trainingPhaseSchema = z
  .object({
    name: shortTextSchema,
    startWeek: trainingWeekNumberSchema,
    endWeek: trainingWeekNumberSchema,
  })
  .refine((phase) => phase.startWeek <= phase.endWeek, {
    error: 'A phase that ends before it starts.',
  });

/** Whether phases come in order, none overlapping another, none past the week `weeks`. */
export function phasesFitWeeks(phases: readonly TrainingPhase[], weeks: number): boolean {
  let lastWeek = 0;
  for (const phase of phases) {
    if (phase.startWeek <= lastWeek || phase.endWeek > weeks) return false;
    lastWeek = phase.endWeek;
  }
  return true;
}

/** The error of phases that do not fit (`phasesFitWeeks`). */
export const PHASES_RULE = {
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
    title: titleSchema,
    goal: goalSchema,
    startDay: trainingDaySchema,
    weeks: trainingWeekNumberSchema,
    phases: z.array(trainingPhaseSchema).min(1).max(MAX_TRAINING_PHASES),
    status: trainingProgramStatusSchema,
  })
  .refine((program) => phasesFitWeeks(program.phases, program.weeks), PHASES_RULE);

/** The kind of a session: at the gym, at home, a run, a trail. */
export const trainingSessionTypeSchema = z.enum(['gym', 'home', 'run', 'trail']);

/** Whether the run blocks belong: a session of the gym or at home has none. */
export function isRunSessionType(type: TrainingSessionType): boolean {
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
    label: titleSchema,
    durationSeconds: z.int().min(1).max(MAX_BLOCK_DURATION_SECONDS).nullable(),
    distanceMeters: z.int().min(1).max(MAX_BLOCK_DISTANCE_METERS).nullable(),
    repetitions: z.int().min(1).max(MAX_BLOCK_REPETITIONS).nullable(),
    paceMinSecondsPerKm: z.int().min(MIN_RUN_PACE_SECONDS_PER_KM).max(MAX_RUN_PACE_SECONDS_PER_KM),
    paceMaxSecondsPerKm: z.int().min(MIN_RUN_PACE_SECONDS_PER_KM).max(MAX_RUN_PACE_SECONDS_PER_KM),
    expectedFeeling: noteSchema,
  })
  .refine((block) => (block.durationSeconds === null) !== (block.distanceMeters === null), {
    error: 'A block has a duration or a distance, one of the two.',
  })
  .refine((block) => block.paceMinSecondsPerKm <= block.paceMaxSecondsPerKm, {
    error: 'A minimum pace above the maximum.',
  });

const sessionFields = {
  id: z.uuid(),
  programId: z.uuid(),
  weekNumber: trainingWeekNumberSchema,
  day: trainingDaySchema,
  /** The hour planned, `null` when the day alone is. */
  time: timeOfDaySchema.nullable(),
  type: trainingSessionTypeSchema,
  title: titleSchema,
  plannedMinutes: trainingMinutesSchema,
  /** « Pourquoi cette séance ». */
  why: noteSchema.nullable(),
  status: trainingSessionStatusSchema,
  /** The day it was planned on before a move, `null` when never moved. */
  originalDay: trainingDaySchema.nullable(),
  /** Its event in the agenda, `null` when none. */
  calendarEventId: z.string().min(1).max(MAX_CALENDAR_EVENT_ID_LENGTH).nullable(),
  /** The blocks of a run or a trail; none for another session. */
  runBlocks: z.array(trainingRunBlockSchema).max(MAX_RUN_BLOCKS_PER_SESSION),
  updatedAt: z.iso.datetime(),
};

const RUN_BLOCKS_RULE = {
  error: 'Run blocks on a session that is not a run.',
} as const;

const runBlocksBelong = (session: { type: TrainingSessionType; runBlocks: unknown[] }) =>
  session.runBlocks.length === 0 || isRunSessionType(session.type);

/** A session of a program (`training_sessions`). */
export const trainingSessionSchema = z
  .object(sessionFields)
  .refine(runBlocksBelong, RUN_BLOCKS_RULE);

/**
 * An exercise of a session (`training_session_exercises`): an entry of the catalog
 * (`exerciseId`), or a free one (`null`); so many sets of so many repetitions or of a duration
 * (one of the two), at a load or none, with a rest between sets, and a tip tied to a pain.
 */
export const trainingSessionExerciseSchema = z
  .object({
    id: z.uuid(),
    sessionId: z.uuid(),
    position: z
      .int()
      .min(0)
      .max(MAX_EXERCISES_PER_SESSION - 1),
    exerciseId: z.uuid().nullable(),
    name: titleSchema,
    sets: setNumberSchema,
    reps: z.int().min(1).max(MAX_TRAINING_REPS).nullable(),
    durationSeconds: setDurationSchema.nullable(),
    loadKg: loadKgSchema.nullable(),
    restSeconds: z.int().min(0).max(MAX_TRAINING_REST_SECONDS),
    painTip: noteSchema.nullable(),
  })
  .refine((exercise) => (exercise.reps === null) !== (exercise.durationSeconds === null), {
    error: 'A set has repetitions or a duration, one of the two.',
  });

/** A session with its exercises, in order. */
export const trainingSessionDetailSchema = z
  .object({
    ...sessionFields,
    exercises: z.array(trainingSessionExerciseSchema).max(MAX_EXERCISES_PER_SESSION),
  })
  .refine(runBlocksBelong, RUN_BLOCKS_RULE);

const setDoneFields = {
  sessionExerciseId: z.uuid(),
  setNumber: setNumberSchema,
  /** Zero for a set failed. */
  reps: repsSchema.nullable(),
  loadKg: loadKgSchema.nullable(),
  durationSeconds: setDurationSchema.nullable(),
};

const SET_DONE_RULE = { error: 'A set done has repetitions or a duration.' } as const;
const setDoneHasMeasure = (set: { reps: number | null; durationSeconds: number | null }) =>
  set.reps !== null || set.durationSeconds !== null;

/** What a set done measured, as a card shows it: its repetitions or its duration, its load. */
export const trainingSetDoneSchema = z
  .object({
    reps: setDoneFields.reps,
    loadKg: setDoneFields.loadKg,
    durationSeconds: setDoneFields.durationSeconds,
  })
  .refine(setDoneHasMeasure, SET_DONE_RULE);

/** A set done (`training_set_logs`): its repetitions or its duration, at least one. */
export const trainingSetLogSchema = z
  .object({ id: z.uuid(), ...setDoneFields, at: z.iso.datetime() })
  .refine(setDoneHasMeasure, SET_DONE_RULE);

const runDoneFields = {
  distanceMeters: z.int().min(1).max(MAX_RUN_DISTANCE_METERS).nullable(),
  durationSeconds: z.int().min(1).max(MAX_RUN_DURATION_SECONDS),
  elevationGainMeters: z.int().min(0).max(MAX_RUN_ELEVATION_METERS).nullable(),
  intervalsDone: z.int().min(0).max(MAX_RUN_INTERVALS).nullable(),
  note: noteSchema.nullable(),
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
  note: noteSchema.nullable(),
  at: z.iso.datetime(),
});

/** Where an entry of the catalog comes from: Everkinetic, or Murphy (an exercise found aside). */
export const exerciseSourceSchema = z.enum(['everkinetic', 'murphy']);

/** A path of an image of the catalog, relative to the data of the server: no climbing out. */
const exerciseImagePathSchema = z
  .string()
  .max(MAX_EXERCISE_IMAGE_PATH_LENGTH)
  .regex(/^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*\.svg$/);

/**
 * An entry of the catalog (`exercises`). `translated` says whether its texts are in French or kept
 * in English. An entry of Everkinetic carries its license; one Murphy added has no image.
 */
export const exerciseSchema = z
  .object({
    id: z.uuid(),
    slug: z
      .string()
      .max(MAX_EXERCISE_SLUG_LENGTH)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    name: titleSchema,
    translated: z.boolean(),
    steps: z.array(noteSchema).max(MAX_EXERCISE_STEPS),
    mistakes: z.array(noteSchema).max(MAX_EXERCISE_MISTAKES),
    primaryMuscles: z.array(shortTextSchema).max(MAX_EXERCISE_TAGS),
    secondaryMuscles: z.array(shortTextSchema).max(MAX_EXERCISE_TAGS),
    equipment: z.array(shortTextSchema).max(MAX_EXERCISE_TAGS),
    level: trainingLevelSchema.nullable(),
    /** The drawings of the start and of the end, `null` for an entry without any. */
    images: z.object({ start: exerciseImagePathSchema, end: exerciseImagePathSchema }).nullable(),
    source: exerciseSourceSchema,
    license: shortTextSchema.nullable(),
  })
  .refine((entry) => entry.source !== 'everkinetic' || entry.license !== null, {
    error: 'An entry of Everkinetic without its license.',
  })
  .refine((entry) => entry.source !== 'murphy' || entry.images === null, {
    error: 'Images on an entry Murphy added.',
  });

/*
 * The routes of the training, behind the access code like every other route (#325):
 * - the profile: `trainingProfileResponseSchema`; created or replaced with
 *   `trainingProfileRequestSchema`, changed with `trainingProfileUpdateRequestSchema`;
 * - the pains: `trainingPainsResponseSchema`; one created with `trainingPainCreateRequestSchema`,
 *   changed or closed with `trainingPainUpdateRequestSchema`; its history,
 *   `trainingPainHistoryResponseSchema`;
 * - the week `n` of the active program: `trainingWeekResponseSchema`; one session,
 *   `trainingSessionDetailSchema`;
 * - a set done: `trainingSetLogRequestSchema`; a run noted: `trainingRunLogRequestSchema`; the
 *   feeling and the pains during: `trainingFeedbackRequestSchema`;
 * - move, postpone or skip a session: `trainingSessionRescheduleRequestSchema`;
 * - the answer of the next morning: `trainingNextMorningRequestSchema`.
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

/** The week `n` of the active program, its sessions with their exercises. */
export const trainingWeekResponseSchema = z.object({
  program: trainingProgramSchema,
  weekNumber: trainingWeekNumberSchema,
  sessions: z.array(trainingSessionDetailSchema).max(MAX_SESSIONS_PER_WEEK),
});

/** The profile created or replaced: no goal day, no equipment and the review on Sunday at 19:00
 * when not said. */
export const trainingProfileRequestSchema = z.object({
  ...profileFields,
  goalDay: profileFields.goalDay.default(null),
  equipment: profileFields.equipment.default([]),
  reviewWeekday: profileFields.reviewWeekday.default(DEFAULT_TRAINING_REVIEW_WEEKDAY),
  reviewTime: profileFields.reviewTime.default(DEFAULT_TRAINING_REVIEW_TIME),
});

const nonEmpty = { error: 'Nothing to change.' } as const;
const hasAField = (change: object) => Object.keys(change).length > 0;

/** The profile changed: any of its fields, one at least. */
export const trainingProfileUpdateRequestSchema = z
  .object(profileFields)
  .partial()
  .refine(hasAField, nonEmpty);

/** A pain created: its zone, the rest when known. */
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
    sessionExerciseId: setDoneFields.sessionExerciseId,
    setNumber: setDoneFields.setNumber,
    reps: setDoneFields.reps.default(null),
    loadKg: setDoneFields.loadKg.default(null),
    durationSeconds: setDoneFields.durationSeconds.default(null),
    at: z.iso.datetime().optional(),
  })
  .refine(setDoneHasMeasure, SET_DONE_RULE);

/** A run noted: its duration, the rest when known. */
export const trainingRunLogRequestSchema = z.object({
  distanceMeters: runDoneFields.distanceMeters.default(null),
  durationSeconds: runDoneFields.durationSeconds,
  elevationGainMeters: runDoneFields.elevationGainMeters.default(null),
  intervalsDone: runDoneFields.intervalsDone.default(null),
  note: runDoneFields.note.default(null),
});

/** A pain during the session, as the feeling screen asks it: each pain followed at most once. */
const painDuringSchema = z.object({ painId: z.uuid(), value: painIntensitySchema });

/** The feeling at the end of a session, with the pains during it. */
export const trainingFeedbackRequestSchema = z.object({
  difficulty: trainingDifficultySchema,
  form: trainingFormSchema,
  note: noteSchema.nullable().default(null),
  pains: z
    .array(painDuringSchema)
    .max(MAX_TRAINING_PAINS)
    .refine((pains) => new Set(pains.map((pain) => pain.painId)).size === pains.length, {
      error: 'The same pain twice.',
    })
    .default([]),
});

/**
 * A session moved to another day of its week (its hour optional), postponed to the next week, or
 * skipped. From the page, it applies at once: the owner does it.
 */
export const trainingSessionRescheduleRequestSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('move'),
    day: trainingDaySchema,
    time: timeOfDaySchema.nullable().default(null),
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
  value: painTrendSchema,
  at: z.iso.datetime().optional(),
});

export type TrainingLevel = z.infer<typeof trainingLevelSchema>;
export type TrainingAvailability = z.infer<typeof trainingAvailabilitySchema>;
export type TrainingProfile = z.infer<typeof trainingProfileSchema>;
export type TrainingPainStatus = z.infer<typeof trainingPainStatusSchema>;
export type TrainingPain = z.infer<typeof trainingPainSchema>;
export type PainTrend = z.infer<typeof painTrendSchema>;
export type TrainingPainLog = z.infer<typeof trainingPainLogSchema>;
export type TrainingPainMoment = TrainingPainLog['moment'];
export type TrainingPhase = z.infer<typeof trainingPhaseSchema>;
export type TrainingProgramStatus = z.infer<typeof trainingProgramStatusSchema>;
export type TrainingProgram = z.infer<typeof trainingProgramSchema>;
export type TrainingSessionType = z.infer<typeof trainingSessionTypeSchema>;
export type TrainingSessionStatus = z.infer<typeof trainingSessionStatusSchema>;
export type TrainingRunBlock = z.infer<typeof trainingRunBlockSchema>;
export type TrainingSession = z.infer<typeof trainingSessionSchema>;
export type TrainingSessionExercise = z.infer<typeof trainingSessionExerciseSchema>;
export type TrainingSessionDetail = z.infer<typeof trainingSessionDetailSchema>;
export type TrainingSetDone = z.infer<typeof trainingSetDoneSchema>;
export type TrainingRunDone = z.infer<typeof trainingRunDoneSchema>;
export type TrainingSetLog = z.infer<typeof trainingSetLogSchema>;
export type TrainingRunLog = z.infer<typeof trainingRunLogSchema>;
export type TrainingForm = z.infer<typeof trainingFormSchema>;
export type TrainingFeedback = z.infer<typeof trainingFeedbackSchema>;
export type ExerciseSource = z.infer<typeof exerciseSourceSchema>;
export type Exercise = z.infer<typeof exerciseSchema>;
export type TrainingProfileResponse = z.infer<typeof trainingProfileResponseSchema>;
export type TrainingPainsResponse = z.infer<typeof trainingPainsResponseSchema>;
export type TrainingPainHistoryResponse = z.infer<typeof trainingPainHistoryResponseSchema>;
export type TrainingWeekResponse = z.infer<typeof trainingWeekResponseSchema>;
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
