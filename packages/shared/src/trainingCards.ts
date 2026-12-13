import { z } from 'zod';
import { timeOfDaySchema, weekdaySchema } from './reminders';
import {
  MAX_EXERCISES_PER_SESSION,
  MAX_SESSIONS_PER_WEEK,
  MAX_SETS_PER_EXERCISE,
  MAX_TRAINING_GOAL_LENGTH,
  MAX_TRAINING_NOTE_LENGTH,
  MAX_TRAINING_PAINS,
  MAX_TRAINING_PHASES,
  MAX_TRAINING_SESSION_MINUTES,
  MAX_TRAINING_TITLE_LENGTH,
  PHASES_RULE,
  painIntensitySchema,
  phasesFitWeeks,
  trainingDaySchema,
  trainingDifficultySchema,
  trainingFormSchema,
  trainingMinutesSchema,
  trainingPainFieldsSchema,
  trainingPainZoneSchema,
  trainingPhaseSchema,
  trainingRunDoneSchema,
  trainingSessionTypeSchema,
  trainingSetDoneSchema,
  trainingTextSchema,
  trainingWeekNumberSchema,
} from './training';

/*
 * The cards of Murphy's training tools: the part of an action's card (`actionProposalSchema`,
 * under `training`) that says what will be written, in the form of the maquette. Murphy proposes,
 * the owner validates; the detail of the card stays complete for an app that does not know them.
 * Every text is plain text, cleaned like a list's: the app shows it as is, never as markup nor as
 * instructions. What the model reads of the same action stands beside the tool, on the server.
 */

/** The most changes a card lists. */
export const MAX_TRAINING_CARD_CHANGES = 20;

/** The longest change, in code points once cleaned: one line of the card. */
export const MAX_TRAINING_CHANGE_LENGTH = 120;

const titleSchema = trainingTextSchema(MAX_TRAINING_TITLE_LENGTH);

/**
 * A change, one line of the card: `up` (green: more, added), `down` (yellow: less, postponed,
 * removed) or `same` (kept, moved without changing).
 */
export const trainingChangeSchema = z.object({
  tone: z.enum(['up', 'down', 'same']),
  text: trainingTextSchema(MAX_TRAINING_CHANGE_LENGTH),
});

const changesSchema = z.array(trainingChangeSchema).min(1).max(MAX_TRAINING_CARD_CHANGES);

/** The session a card points at: its type, its title, its day and hour as planned. */
const cardSessionSchema = z.object({
  id: z.uuid(),
  type: trainingSessionTypeSchema,
  title: titleSchema,
  day: trainingDaySchema,
  time: timeOfDaySchema.nullable(),
});

/** A session of the first week of a program to create: it has no id yet. */
const cardPlannedSessionSchema = cardSessionSchema
  .omit({ id: true })
  .extend({ plannedMinutes: trainingMinutesSchema });

/** « Créer le programme »: its goal, its phases, its first week, the pains it works on. */
const programCardSchema = z
  .object({
    kind: z.literal('program'),
    title: titleSchema,
    goal: trainingTextSchema(MAX_TRAINING_GOAL_LENGTH),
    startDay: trainingDaySchema,
    weeks: trainingWeekNumberSchema,
    phases: z.array(trainingPhaseSchema).min(1).max(MAX_TRAINING_PHASES),
    sessions: z.array(cardPlannedSessionSchema).max(MAX_SESSIONS_PER_WEEK),
    painZones: z.array(trainingPainZoneSchema).max(MAX_TRAINING_PAINS),
    review: z.object({ weekday: weekdaySchema, time: timeOfDaySchema }),
  })
  .refine((card) => phasesFitWeeks(card.phases, card.weeks), PHASES_RULE);

/** « Semaine N »: the week proposed, from its first day to its last, and what changes. */
const weekCardSchema = z
  .object({
    kind: z.literal('week'),
    weekNumber: trainingWeekNumberSchema,
    startDay: trainingDaySchema,
    endDay: trainingDaySchema,
    sessionCount: z.int().min(0).max(MAX_SESSIONS_PER_WEEK),
    totalMinutes: z
      .int()
      .min(0)
      .max(MAX_SESSIONS_PER_WEEK * MAX_TRAINING_SESSION_MINUTES),
    changes: changesSchema,
  })
  .refine((card) => card.startDay <= card.endDay, { error: 'A week that ends before it starts.' });

/** « Ajuster une séance »: a session to come, and what changes (load, volume, exercise). */
const sessionAdjustCardSchema = z.object({
  kind: z.literal('session_adjust'),
  session: cardSessionSchema,
  changes: changesSchema,
});

/**
 * « Déplacer une séance »: to another day (and hour), postponed to a week, or skipped.
 * `calendarFollows`: the session has an event in the agenda, whose card follows.
 */
const sessionMoveCardSchema = z.object({
  kind: z.literal('session_move'),
  session: cardSessionSchema,
  to: z.object({ day: trainingDaySchema, time: timeOfDaySchema.nullable() }),
  calendarFollows: z.boolean(),
});

const sessionPostponeCardSchema = z.object({
  kind: z.literal('session_postpone'),
  session: cardSessionSchema,
  toWeekNumber: trainingWeekNumberSchema,
  calendarFollows: z.boolean(),
});

const sessionSkipCardSchema = z.object({
  kind: z.literal('session_skip'),
  session: cardSessionSchema,
  calendarFollows: z.boolean(),
});

/** An exercise of a session told to Murphy: its name and its sets done, in order. */
const cardExerciseDoneSchema = z.object({
  name: titleSchema,
  sets: z.array(trainingSetDoneSchema).min(1).max(MAX_SETS_PER_EXERCISE),
});

/**
 * « Enregistrer la séance »: a session told to Murphy — its sets, its run, its feeling, the pains
 * during it, a word; something at least.
 */
const sessionLogCardSchema = z
  .object({
    kind: z.literal('session_log'),
    session: cardSessionSchema,
    exercises: z.array(cardExerciseDoneSchema).max(MAX_EXERCISES_PER_SESSION),
    run: trainingRunDoneSchema.nullable(),
    feedback: z
      .object({ difficulty: trainingDifficultySchema, form: trainingFormSchema })
      .nullable(),
    pains: z
      .array(z.object({ zone: trainingPainZoneSchema, value: painIntensitySchema }))
      .max(MAX_TRAINING_PAINS),
    note: trainingTextSchema(MAX_TRAINING_NOTE_LENGTH).nullable(),
  })
  .refine(
    (card) =>
      card.exercises.length > 0 ||
      card.run !== null ||
      card.feedback !== null ||
      card.pains.length > 0 ||
      card.note !== null,
    { error: 'A session told that records nothing.' },
  );

/**
 * « Suivre une douleur »: a pain added (no id yet), changed (with the fields it had before) or
 * closed.
 */
const painCardSchema = z
  .object({
    kind: z.literal('pain'),
    operation: z.enum(['create', 'update', 'resolve']),
    pain: trainingPainFieldsSchema.extend({ id: z.uuid().nullable() }),
    before: trainingPainFieldsSchema.partial().optional(),
  })
  .refine((card) => (card.operation === 'create') === (card.pain.id === null), {
    error: 'A pain created has no id yet; one changed or closed has its own.',
  })
  .refine((card) => card.operation !== 'create' || card.before === undefined, {
    error: 'Nothing came before a pain created.',
  });

/** The card of an action of Murphy's training tools, by `kind`. */
export const trainingCardSchema = z.discriminatedUnion('kind', [
  programCardSchema,
  weekCardSchema,
  sessionAdjustCardSchema,
  sessionMoveCardSchema,
  sessionPostponeCardSchema,
  sessionSkipCardSchema,
  sessionLogCardSchema,
  painCardSchema,
]);

export type TrainingChange = z.infer<typeof trainingChangeSchema>;
export type TrainingCard = z.infer<typeof trainingCardSchema>;
export type TrainingCardKind = TrainingCard['kind'];
