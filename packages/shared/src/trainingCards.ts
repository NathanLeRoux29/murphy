import { z } from 'zod';
import {
  addDays,
  calendarDaySchema,
  DAYS_IN_A_WEEK,
  daysBetween,
  MAX_PROGRAM_WEEK_DAYS,
  programWeekDays,
} from './days';
import { listNameKey } from './lists';
import { timeOfDaySchema } from './reminders';
import { cleanLineSchema } from './text';
import {
  MAX_EXERCISES_PER_SESSION,
  MAX_RUN_BLOCKS_PER_SESSION,
  MAX_SESSIONS_PER_WEEK,
  MAX_SESSIONS_READ_PER_WEEK,
  MAX_SETS_PER_EXERCISE,
  MAX_TRAINING_PAINS,
  MAX_TRAINING_PHASES,
  MAX_TRAINING_PROGRAM_WEEKS,
  TRAINING_PHASES_RULE,
  TRAINING_RUN_BLOCKS_RULE,
  TRAINING_SAME_EXERCISE_RULE,
  TRAINING_SESSIONS_PER_DAY_RULE,
  isTrainingRunType,
  trainingDescribedPhaseSchema,
  trainingDifficultySchema,
  trainingFormSchema,
  trainingGoalSchema,
  trainingMinutesSchema,
  trainingNoteSchema,
  trainingPainFieldsSchema,
  trainingPainIntensitySchema,
  trainingPainZoneSchema,
  trainingPhaseSchema,
  trainingPhasesFitWeeks,
  trainingPlannedExerciseSchema,
  trainingProfileRequestSchema,
  trainingRunBlockSchema,
  trainingRunBlocksBelong,
  trainingRunDoneSchema,
  trainingSessionTypeSchema,
  trainingSessionsDistinctExercises,
  trainingSessionsFitDays,
  trainingSetDoneSchema,
  trainingTitleSchema,
  trainingWeekNumberSchema,
} from './training';

/*
 * The cards of Murphy's training tools: the part of an action's card (`actionProposalSchema`,
 * under `training`) that says what will be written, in the form of the maquette. Murphy proposes,
 * the owner validates; the detail of the card stays complete for an app that does not know them.
 * Every text is plain text, one cleaned line: the app shows it as is, never as markup nor as
 * instructions. What the model reads of the same action stands beside the tool, on the server.
 */

/** The most changes a card lists. */
export const MAX_TRAINING_CARD_CHANGES = 20;

/** The longest change, in code points once cleaned: one line of the card. */
export const MAX_TRAINING_CHANGE_LENGTH = 120;

/**
 * A change, one line of the card: `up` (green: more, added), `down` (yellow: less, postponed,
 * removed) or `same` (kept, moved without changing).
 */
export const trainingChangeSchema = z.object({
  tone: z.enum(['up', 'down', 'same']),
  text: cleanLineSchema(MAX_TRAINING_CHANGE_LENGTH),
});

const changesSchema = z.array(trainingChangeSchema).min(1).max(MAX_TRAINING_CARD_CHANGES);

/** The session a card points at: its week, its type, its title, its day and hour as planned. */
const cardSessionSchema = z.object({
  id: z.uuid(),
  weekNumber: trainingWeekNumberSchema,
  type: trainingSessionTypeSchema,
  title: trainingTitleSchema,
  day: calendarDaySchema,
  time: timeOfDaySchema.nullable(),
});

/**
 * A session a card plans, which has no id yet: its day and hour, its length, its why, its
 * exercises in order and, for a run, its blocks — what « Voir la semaine type » and « Voir le
 * détail » show.
 */
export const trainingPlannedSessionSchema = z
  .object({
    type: trainingSessionTypeSchema,
    title: trainingTitleSchema,
    day: calendarDaySchema,
    time: timeOfDaySchema.nullable(),
    plannedMinutes: trainingMinutesSchema,
    why: trainingNoteSchema.nullable(),
    exercises: z.array(trainingPlannedExerciseSchema).max(MAX_EXERCISES_PER_SESSION),
    runBlocks: z.array(trainingRunBlockSchema).max(MAX_RUN_BLOCKS_PER_SESSION),
  })
  .refine(trainingRunBlocksBelong, TRAINING_RUN_BLOCKS_RULE);

/** Whether every session falls between two days, both included. */
const sessionsWithin = (
  sessions: readonly { day: string }[],
  firstDay: string,
  lastDay: string,
): boolean => sessions.every((session) => session.day >= firstDay && session.day <= lastDay);

/**
 * « Créer le programme »: its goal, its phases, the profile Murphy gathered while talking (written
 * when the card is validated, as the route would take it), its first week, one session at least
 * and two a day at most, and the pains it works on. What else confirming writes, as the server's
 * trial found it: the title of the program it archives (none when no program is active), the
 * zones of the pains it starts following (empty when none) and whether it replaces a profile
 * already there — all absent from a card of a server before them, which the app knows by the
 * missing `addedPainZones` and draws as a generic card with the detail.
 */
const programCardSchema = z
  .object({
    kind: z.literal('program'),
    title: trainingTitleSchema,
    goal: trainingGoalSchema,
    startDay: calendarDaySchema,
    weeks: trainingWeekNumberSchema,
    phases: z.array(trainingPhaseSchema).min(1).max(MAX_TRAINING_PHASES),
    profile: trainingProfileRequestSchema,
    sessions: z.array(trainingPlannedSessionSchema).min(1).max(MAX_SESSIONS_PER_WEEK),
    painZones: z.array(trainingPainZoneSchema).max(MAX_TRAINING_PAINS),
    archivedTitle: trainingTitleSchema.optional(),
    addedPainZones: z.array(trainingPainZoneSchema).max(MAX_TRAINING_PAINS).optional(),
    profileReplaced: z.boolean().optional(),
  })
  .refine((card) => trainingPhasesFitWeeks(card.phases, card.weeks), TRAINING_PHASES_RULE)
  .refine(
    (card) => {
      const { first, last } = programWeekDays(card.startDay, 1);
      return sessionsWithin(card.sessions, first, last);
    },
    { error: 'A session outside the first week of the program.' },
  )
  .refine((card) => trainingSessionsFitDays(card.sessions), TRAINING_SESSIONS_PER_DAY_RULE)
  .refine((card) => trainingSessionsDistinctExercises(card.sessions), TRAINING_SAME_EXERCISE_RULE);

/** The sessions of the week a card postpones or removes: each of the week, within its days, once. */
function ofTheWeek(
  card: { weekNumber: number; startDay: string; endDay: string },
  sessions: readonly z.output<typeof cardSessionSchema>[],
): boolean {
  return (
    new Set(sessions.map((session) => session.id)).size === sessions.length &&
    sessions.every(
      (session) =>
        session.weekNumber === card.weekNumber &&
        session.day >= card.startDay &&
        session.day <= card.endDay,
    )
  );
}

/**
 * « Semaine N »: the week proposed, from its first day to its last (ten days at most: a long first
 * week), its sessions within those days, two a day at most, what changes, the sessions planned it
 * postpones to the week after or removes (as many as a week may be read with), and what changes
 * in those it keeps — the last three listed by the server; one line at least in all.
 */
const weekCardSchema = z
  .object({
    kind: z.literal('week'),
    weekNumber: trainingWeekNumberSchema,
    startDay: calendarDaySchema,
    endDay: calendarDaySchema,
    sessions: z.array(trainingPlannedSessionSchema).max(MAX_SESSIONS_PER_WEEK),
    changes: z.array(trainingChangeSchema).max(MAX_TRAINING_CARD_CHANGES),
    postponed: z.array(cardSessionSchema).max(MAX_SESSIONS_READ_PER_WEEK),
    removed: z.array(cardSessionSchema).max(MAX_SESSIONS_READ_PER_WEEK),
    /** What changes in the sessions it keeps (same day, same title), one line each. */
    revised: z.array(cleanLineSchema(MAX_TRAINING_CHANGE_LENGTH)).max(MAX_TRAINING_CARD_CHANGES),
  })
  .refine(
    (card) =>
      card.changes.length + card.postponed.length + card.removed.length + card.revised.length > 0,
    { error: 'A week card that shows no change.' },
  )
  .refine(
    (card) =>
      ofTheWeek(card, card.postponed) &&
      ofTheWeek(card, card.removed) &&
      ofTheWeek(card, [...card.postponed, ...card.removed]),
    { error: 'A session postponed or removed outside the week, or twice.' },
  )
  .refine(
    (card) => {
      const span = daysBetween(card.startDay, card.endDay);
      return span >= 0 && span < MAX_PROGRAM_WEEK_DAYS;
    },
    { error: 'A week that ends before it starts, or spans more than ten days.' },
  )
  .refine((card) => sessionsWithin(card.sessions, card.startDay, card.endDay), {
    error: 'A session outside the days of the week.',
  })
  .refine((card) => trainingSessionsFitDays(card.sessions), TRAINING_SESSIONS_PER_DAY_RULE)
  .refine((card) => trainingSessionsDistinctExercises(card.sessions), TRAINING_SAME_EXERCISE_RULE);

/** « Ajuster une séance »: a session to come, and what changes (load, volume, exercise). */
const sessionAdjustCardSchema = z.object({
  kind: z.literal('session_adjust'),
  session: cardSessionSchema,
  changes: changesSchema,
});

/**
 * « Déplacer une séance »: to another day or hour than its own. `calendarFollows`: the session has
 * an event in the agenda, whose card follows.
 */
const sessionMoveCardSchema = z
  .object({
    kind: z.literal('session_move'),
    session: cardSessionSchema,
    to: z.object({ day: calendarDaySchema, time: timeOfDaySchema.nullable() }),
    calendarFollows: z.boolean(),
  })
  .refine((card) => card.to.day !== card.session.day || card.to.time !== card.session.time, {
    error: 'A move to where the session already stands.',
  });

/**
 * « Déplacer une séance », postponed: to the same day of the week, the week after (from Monday to
 * Sunday), at the same hour — 7 days later, or 14 from the first days of a long first week (week 1
 * only). The server refuses it past the last week of the program.
 */
const sessionPostponeCardSchema = z
  .object({
    kind: z.literal('session_postpone'),
    session: cardSessionSchema,
    to: z.object({ weekNumber: trainingWeekNumberSchema, day: calendarDaySchema }),
    calendarFollows: z.boolean(),
  })
  .refine(
    (card) =>
      card.to.weekNumber === card.session.weekNumber + 1 &&
      (card.to.day === addDays(card.session.day, DAYS_IN_A_WEEK) ||
        (card.session.weekNumber === 1 &&
          card.to.day === addDays(card.session.day, 2 * DAYS_IN_A_WEEK))),
    { error: 'A postponement elsewhere than the same day of the week after.' },
  );

/** « Déplacer une séance », skipped. */
const sessionSkipCardSchema = z.object({
  kind: z.literal('session_skip'),
  session: cardSessionSchema,
  calendarFollows: z.boolean(),
});

/** An exercise of a session told to Murphy: its name and its sets done, in order. */
const cardExerciseDoneSchema = z.object({
  name: trainingTitleSchema,
  sets: z.array(trainingSetDoneSchema).min(1).max(MAX_SETS_PER_EXERCISE),
});

/**
 * « Enregistrer la séance »: a session told to Murphy — its sets, its run (a run or a trail only),
 * its feeling, the pains during it (each zone once, whatever its case or accents), a word;
 * something at least.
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
      .array(z.object({ zone: trainingPainZoneSchema, value: trainingPainIntensitySchema }))
      .max(MAX_TRAINING_PAINS)
      .refine(
        (pains) => new Set(pains.map((pain) => listNameKey(pain.zone))).size === pains.length,
        {
          error: 'The same zone twice.',
        },
      ),
    note: trainingNoteSchema.nullable(),
  })
  .refine((card) => card.run === null || isTrainingRunType(card.session.type), {
    error: 'A run on a session that is not a run.',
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
 * « Suivre une douleur »: a pain added (no id yet, nothing before), changed (with the fields it
 * had before, one at least), closed (nothing before), or a reading of it asked any time
 * (`check`, from 0 to 10, nothing before). A pain added or changed may come with a reading too;
 * one closed never does.
 */
const painCardSchema = z
  .object({
    kind: z.literal('pain'),
    operation: z.enum(['create', 'update', 'resolve', 'check']),
    pain: trainingPainFieldsSchema.extend({ id: z.uuid().nullable() }),
    before: trainingPainFieldsSchema.partial().optional(),
    check: trainingPainIntensitySchema.optional(),
  })
  .refine((card) => (card.operation === 'create') === (card.pain.id === null), {
    error: 'A pain created has no id yet; one changed or closed has its own.',
  })
  .refine(
    (card) =>
      card.operation === 'update'
        ? card.before !== undefined && Object.keys(card.before).length > 0
        : card.before === undefined,
    { error: 'What came before goes with a change, and with a change only.' },
  )
  .refine(
    (card) =>
      card.operation === 'check'
        ? card.check !== undefined
        : card.operation !== 'resolve' || card.check === undefined,
    { error: 'A reading goes with a check, and never with a pain closed.' },
  );

/**
 * « Compléter le programme » (#471): the title of the active program and each of its phases —
 * its name and its weeks as they stand, what it will work on. Only the sentences are written.
 */
const phasesCardSchema = z
  .object({
    kind: z.literal('phases'),
    title: trainingTitleSchema,
    phases: z.array(trainingDescribedPhaseSchema).min(1).max(MAX_TRAINING_PHASES),
  })
  .refine(
    (card) => trainingPhasesFitWeeks(card.phases, MAX_TRAINING_PROGRAM_WEEKS),
    TRAINING_PHASES_RULE,
  );

/** The card of an action of Murphy's training tools, by `kind`. */
export const trainingCardSchema = z.discriminatedUnion('kind', [
  programCardSchema,
  phasesCardSchema,
  weekCardSchema,
  sessionAdjustCardSchema,
  sessionMoveCardSchema,
  sessionPostponeCardSchema,
  sessionSkipCardSchema,
  sessionLogCardSchema,
  painCardSchema,
]);

export type TrainingChange = z.infer<typeof trainingChangeSchema>;
export type TrainingPlannedSession = z.infer<typeof trainingPlannedSessionSchema>;
export type TrainingCard = z.infer<typeof trainingCardSchema>;
export type TrainingCardKind = TrainingCard['kind'];
