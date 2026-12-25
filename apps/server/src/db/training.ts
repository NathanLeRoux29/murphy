import {
  postponedDay,
  programWeekDays,
  programWeekOf,
  isTrainingRunType,
  MAX_EXERCISES_PER_SESSION,
  MAX_SESSIONS_PER_DAY,
  MAX_SESSIONS_PER_WEEK,
  MAX_SETS_PER_EXERCISE,
  trainingFeedbackRequestSchema,
  trainingFeedbackSchema,
  trainingNextMorningRequestSchema,
  trainingPlannedSessionSchema,
  trainingProgramSchema,
  trainingRunBlockSchema,
  trainingRunBlocksBelong,
  trainingRunLogRequestSchema,
  MAX_RUN_BLOCKS_PER_SESSION,
  trainingMinutesSchema,
  trainingPlannedExerciseSchema,
  trainingSessionExerciseSchema,
  trainingSessionDetailSchema,
  trainingSessionRescheduleRequestSchema,
  trainingSetLogRequestSchema,
  trainingSetLogSchema,
  type TrainingExerciseProgressResponse,
  type TrainingFeedback,
  type TrainingHistoryResponse,
  type TrainingPainLog,
  type TrainingProgressKind,
  type TrainingProgressResponse,
  trainingPhaseSchema,
  trainingPhaseDescriptionSchema,
  MAX_TRAINING_PHASES,
  type TrainingPhase,
  type TrainingPlannedSession,
  type TrainingProgram,
  type TrainingSessionDetail,
  type TrainingSetLog,
} from '@murphy/shared';
import { and, asc, count, desc, eq, inArray, ne, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DrizzleDb } from './client';
import { exerciseSearchKey } from './exercises';
import { readJson } from './json';
import {
  trainingFeedback,
  trainingPainLogs,
  trainingPains,
  trainingPrograms,
  trainingRunLogs,
  trainingSessionExercises,
  trainingSessions,
  trainingSetLogs,
} from './schema';
import { checked, iso, readable } from './trainingCommon';
import {
  DAY_FULL,
  EXERCISE_STARTED,
  EXERCISES_FULL,
  INVALID_ADJUST,
  INVALID_FEEDBACK,
  INVALID_NEXT_MORNING,
  INVALID_PHASES,
  INVALID_PROGRAM,
  INVALID_RESCHEDULE,
  INVALID_RUN,
  INVALID_SESSIONS,
  INVALID_SET,
  LAST_WEEK,
  moveOutsideWeek,
  NO_PAIN_DURING,
  NOT_A_RUN,
  PAIN_NOT_FOUND,
  PHASE_MISSING,
  PHASE_TWICE,
  PHASE_UNKNOWN,
  PROGRAM_ARCHIVED,
  PROGRAM_NOT_FOUND,
  SAME_EXERCISE_TWICE,
  SESSION_DONE,
  SESSION_EXERCISE_NOT_FOUND,
  SESSION_IN_PAST,
  SESSION_NOT_DONE,
  SESSION_NOT_FOUND,
  SESSION_NOT_PLANNED,
  SESSION_SKIPPED,
  SETS_FULL,
  setBeyondPlan,
  setsBelowDone,
  TrainingError,
  WEEK_FULL,
  WEEK_NOT_FOUND,
  POSTPONED_NOT_PLANNED,
  WEEK_STARTED,
} from './trainingError';
import { toPainLog } from './trainingPains';

type ProgramRow = typeof trainingPrograms.$inferSelect;
type SessionRow = typeof trainingSessions.$inferSelect;
type ExerciseRow = typeof trainingSessionExercises.$inferSelect;
type SetLogRow = typeof trainingSetLogs.$inferSelect;
type RunLogRow = typeof trainingRunLogs.$inferSelect;
type FeedbackRow = typeof trainingFeedback.$inferSelect;

/** A load in kilograms as stored, in grams: steps of 50 g, never rounded. */
const gramsOf = (kg: number | null) => (kg === null ? null : Math.round(kg * 1_000));
const kgOf = (grams: number | null) => (grams === null ? null : grams / 1_000);

/** An instant the app sent (a set or an answer queued offline), or now. */
const instantOr = (at: string | undefined, now: () => number) =>
  at === undefined ? now() : Date.parse(at);

/** A set noted of an exercise, with its session done, as the progress reads it. */
interface ProgressSetRow {
  sessionId: string;
  day: string;
  exerciseId: string | null;
  name: string;
  reps: number | null;
  loadGrams: number | null;
  durationSeconds: number | null;
}

/**
 * Who an exercise is across sessions: an entry of the catalog by its id; one outside it by its
 * name, as the search compares names (case and accents aside).
 */
function progressKey(row: { exerciseId: string | null; name: string }): string {
  if (row.exerciseId !== null) return `exercise:${row.exerciseId}`;
  return `name:${exerciseSearchKey(row.name) || row.name}`;
}

/**
 * The kind of an exercise, on all its sets: a load once a set weighed more than 0 kg (a set at
 * 0 kg is at body weight), else timed once a set had a duration, else at body weight.
 */
function progressKind(sets: readonly ProgressSetRow[]): TrainingProgressKind {
  if (sets.some((set) => (set.loadGrams ?? 0) > 0)) return 'load';
  if (sets.some((set) => set.durationSeconds !== null)) return 'duration';
  return 'reps';
}

/** The measure of a kind in one session: the heaviest load (kg), the most reps, the longest set. */
function progressValue(kind: TrainingProgressKind, sets: readonly ProgressSetRow[]): number {
  const measure = (set: ProgressSetRow) => {
    if (kind === 'load') return (set.loadGrams ?? 0) / 1_000;
    if (kind === 'duration') return set.durationSeconds ?? 0;
    return set.reps ?? 0;
  };
  return Math.max(0, ...sets.map(measure));
}

/**
 * The curves of the exercises from their sets noted, read in the order of the sessions: the
 * exercise done the latest first, then the one with the most sessions, then by name.
 */
function progressExercises(sets: readonly ProgressSetRow[]): TrainingProgressResponse['exercises'] {
  const byExercise = new Map<string, ProgressSetRow[]>();
  for (const set of sets) {
    const key = progressKey(set);
    const exerciseSets = byExercise.get(key) ?? [];
    exerciseSets.push(set);
    byExercise.set(key, exerciseSets);
  }
  const exercises = [...byExercise].map(([key, exerciseSets]) => {
    const kind = progressKind(exerciseSets);
    const bySession = new Map<string, ProgressSetRow[]>();
    for (const set of exerciseSets) {
      const sessionSets = bySession.get(set.sessionId) ?? [];
      sessionSets.push(set);
      bySession.set(set.sessionId, sessionSets);
    }
    const latest = exerciseSets[exerciseSets.length - 1];
    return {
      key,
      exerciseId: latest?.exerciseId ?? null,
      name: latest?.name ?? '',
      kind,
      points: [...bySession].map(([sessionId, sessionSets]) => ({
        sessionId,
        day: sessionSets[0]?.day ?? '',
        value: progressValue(kind, sessionSets),
        sets: sessionSets.map((set) => ({
          reps: set.reps,
          loadKg: kgOf(set.loadGrams),
          durationSeconds: set.durationSeconds,
        })),
      })),
    };
  });
  const lastDay = (exercise: (typeof exercises)[number]) => exercise.points.at(-1)?.day ?? '';
  return exercises.sort(
    (a, b) =>
      lastDay(b).localeCompare(lastDay(a)) ||
      b.points.length - a.points.length ||
      a.name.localeCompare(b.name, 'fr'),
  );
}

const plannedSessionsSchema = z.array(trainingPlannedSessionSchema);

const plannedShape = trainingPlannedExerciseSchema.shape;

/**
 * An exercise of a session adjusted, by its id in the session: the fields given change, the others
 * stay. A new entry of the catalog, or a new name, replaces it at its place.
 */
const exerciseAdjustSchema = z.object({
  id: z.uuid(),
  exerciseId: plannedShape.exerciseId.optional(),
  name: plannedShape.name.optional(),
  sets: plannedShape.sets.optional(),
  reps: plannedShape.reps.optional(),
  durationSeconds: plannedShape.durationSeconds.optional(),
  loadKg: plannedShape.loadKg.optional(),
  restSeconds: plannedShape.restSeconds.optional(),
  painTip: plannedShape.painTip.optional(),
});

/**
 * A session to come adjusted: its length, some of its exercises (each once), the blocks of a run
 * (all of them); one change at least, and every exercise named with one change at least.
 */
export const trainingSessionAdjustSchema = z
  .object({
    plannedMinutes: trainingMinutesSchema.optional(),
    exercises: z.array(exerciseAdjustSchema).min(1).max(MAX_EXERCISES_PER_SESSION).optional(),
    runBlocks: z.array(trainingRunBlockSchema).max(MAX_RUN_BLOCKS_PER_SESSION).optional(),
  })
  .refine(
    (change) =>
      change.plannedMinutes !== undefined ||
      change.runBlocks !== undefined ||
      change.exercises !== undefined,
    { error: 'Nothing to change.' },
  )
  .refine(
    (change) =>
      (change.exercises ?? []).every((exercise) =>
        Object.entries(exercise).some(([key, value]) => key !== 'id' && value !== undefined),
      ),
    { error: 'An exercise named without any change.' },
  );

/** What a new program holds: the program itself, and the sessions of its first week. */
interface TrainingProgramInput {
  title: string;
  goal: string;
  startDay: string;
  weeks: number;
  /** What each works on may be left out: `null` then, as a program before #470 reads. */
  phases: z.input<typeof trainingPhaseSchema>[];
  sessions: z.input<typeof plannedSessionsSchema>;
}

function toProgram(row: ProgramRow): TrainingProgram | undefined {
  const parsed = trainingProgramSchema.safeParse({
    id: row.id,
    title: row.title,
    goal: row.goal,
    startDay: row.startDay,
    weeks: row.weeks,
    phases: readJson(row.phases),
    status: row.status,
  });
  return parsed.success ? parsed.data : undefined;
}

/** The sentences of the phases, as the store takes them: one at least, as many as a program has. */
const phaseDescriptionsSchema = z
  .array(trainingPhaseDescriptionSchema)
  .min(1)
  .max(MAX_TRAINING_PHASES);

/**
 * The phases of a program, each with the sentence written for it (#471), named by the week it
 * starts on: refused when one names no phase, names one twice, or one is left out.
 */
function describedPhases(
  phases: readonly TrainingPhase[],
  sentences: readonly { startWeek: number; focus: string }[],
): TrainingPhase[] {
  const byStart = new Map<number, string>();
  for (const { startWeek, focus } of sentences) {
    if (!phases.some((phase) => phase.startWeek === startWeek)) {
      throw new TrainingError('invalid', PHASE_UNKNOWN);
    }
    if (byStart.has(startWeek)) throw new TrainingError('invalid', PHASE_TWICE);
    byStart.set(startWeek, focus);
  }
  return phases.map((phase) => {
    const focus = byStart.get(phase.startWeek);
    if (focus === undefined) throw new TrainingError('invalid', PHASE_MISSING);
    return { ...phase, focus };
  });
}

function sessionFields(row: SessionRow) {
  return {
    id: row.id,
    programId: row.programId,
    weekNumber: row.weekNumber,
    day: row.day,
    time: row.time,
    type: row.type,
    title: row.title,
    plannedMinutes: row.plannedMinutes,
    why: row.why,
    status: row.status,
    originalDay: row.originalDay,
    calendarEventId: row.calendarEventId,
    runBlocks: readJson(row.runBlocks),
    updatedAt: iso(row.updatedAt),
  };
}

function exerciseFields(row: ExerciseRow) {
  return {
    id: row.id,
    sessionId: row.sessionId,
    position: row.position,
    exerciseId: row.exerciseId,
    name: row.name,
    sets: row.sets,
    reps: row.reps,
    durationSeconds: row.durationSeconds,
    loadKg: kgOf(row.loadGrams),
    restSeconds: row.restSeconds,
    painTip: row.painTip,
  };
}

function toSetLog(row: SetLogRow): TrainingSetLog | undefined {
  const parsed = trainingSetLogSchema.safeParse({
    id: row.id,
    sessionExerciseId: row.sessionExerciseId,
    setNumber: row.setNumber,
    reps: row.reps,
    loadKg: kgOf(row.loadGrams),
    durationSeconds: row.durationSeconds,
    at: iso(row.at),
  });
  return parsed.success ? parsed.data : undefined;
}

function runLogFields(row: RunLogRow) {
  return {
    sessionId: row.sessionId,
    distanceMeters: row.distanceMeters,
    durationSeconds: row.durationSeconds,
    elevationGainMeters: row.elevationGainMeters,
    intervalsDone: row.intervalsDone,
    note: row.note,
  };
}

function toFeedback(row: FeedbackRow): TrainingFeedback | undefined {
  const parsed = trainingFeedbackSchema.safeParse({
    sessionId: row.sessionId,
    difficulty: row.difficulty,
    form: row.form,
    note: row.note,
    at: iso(row.at),
  });
  return parsed.success ? parsed.data : undefined;
}

/** The items of `value` when it is an array, none otherwise. */
const itemsOf = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);

/** A field of `value` when it is an object. */
const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/**
 * The sessions planned, checked whole. The caps come first, on the input as it is, so that the
 * refusal names the cap reached (Murphy reads it): 14 a week, two a day, 20 exercises a session,
 * 20 sets an exercise.
 * Then the schema; then one exercise of the catalog at most once a session.
 */
function checkedSessions(input: unknown): TrainingPlannedSession[] {
  const raw = itemsOf(input);
  if (raw.length > MAX_SESSIONS_PER_WEEK) throw new TrainingError('full', WEEK_FULL);
  const perDay = new Map<unknown, number>();
  for (const session of raw) {
    const day = fieldOf(session, 'day');
    const total = (perDay.get(day) ?? 0) + 1;
    if (total > MAX_SESSIONS_PER_DAY) throw new TrainingError('full', DAY_FULL);
    perDay.set(day, total);
    const exercises = itemsOf(fieldOf(session, 'exercises'));
    if (exercises.length > MAX_EXERCISES_PER_SESSION) {
      throw new TrainingError('full', EXERCISES_FULL);
    }
    for (const exercise of exercises) {
      const sets = fieldOf(exercise, 'sets');
      if (typeof sets === 'number' && sets > MAX_SETS_PER_EXERCISE) {
        throw new TrainingError('full', SETS_FULL);
      }
    }
  }
  const sessions = checked(plannedSessionsSchema, input, INVALID_SESSIONS);
  for (const session of sessions) {
    const ids = session.exercises.flatMap((exercise) =>
      exercise.exerciseId === null ? [] : [exercise.exerciseId],
    );
    // The same entry twice would split its sets in two, and its progress past 20 sets a session.
    if (new Set(ids).size !== ids.length) throw new TrainingError('invalid', SAME_EXERCISE_TWICE);
  }
  return sessions;
}

function requireWithinWeek(
  sessions: readonly { day: string }[],
  days: { first: string; last: string },
): void {
  if (sessions.some((session) => session.day < days.first || session.day > days.last)) {
    throw new TrainingError('invalid', INVALID_SESSIONS);
  }
}

export interface TrainingProgramStore {
  /**
   * Creates the active program and the sessions of its first week; the program active before is
   * archived. The archived ones have no cap: a new program is never refused for them.
   */
  createProgram(input: TrainingProgramInput): TrainingProgram;
  getProgram(id: string): TrainingProgram | undefined;
  activeProgram(): TrainingProgram | undefined;
  /**
   * Writes what each phase of a program still active works on (#471), a phase already described
   * written again: one sentence for each of its phases, named by the week it starts on, none left
   * out, none twice, none unknown. Only the sentences change: the names, the weeks and the
   * sessions stay. The program afterwards.
   */
  describePhases(
    programId: string,
    phases: readonly z.input<typeof trainingPhaseDescriptionSchema>[],
  ): TrainingProgram;
  /**
   * Whether the review offers to describe the phases of a program (#471): one of them has no
   * sentence, and it was never offered. Offered, it is noted at once (`phases_offered_at`): never
   * again, whatever came of it.
   */
  offerPhasesOnce(programId: string): boolean;
  /**
   * The week of the active program `today` falls in: the first before the program starts, the
   * last once it is over; `undefined` without a program.
   */
  currentWeek(today: string): number | undefined;
  /**
   * Adds sessions to the week `weekNumber` of a program still active, within the days of that
   * week, 14 a week and two a day at most, the sessions skipped not counted for the day; each
   * exercise of the catalog once a session at most.
   */
  planSessions(
    programId: string,
    weekNumber: number,
    sessions: z.input<typeof plannedSessionsSchema>,
  ): TrainingSessionDetail[];
  /** The sessions of a week of a program, by day and hour, in detail. */
  week(programId: string, weekNumber: number): TrainingSessionDetail[];
  getSession(id: string): TrainingSessionDetail | undefined;
  /**
   * A set done of an exercise of the session, within the sets it plans; sent again, the same set
   * is replaced. A set does not end the session; a skipped one takes none.
   */
  logSet(sessionId: string, input: z.input<typeof trainingSetLogRequestSchema>): TrainingSetLog;
  /** The run noted of a run or a trail, which ends it (`done`); noted again, it is replaced. */
  logRun(
    sessionId: string,
    input: z.input<typeof trainingRunLogRequestSchema>,
  ): TrainingSessionDetail;
  /**
   * The feeling at the end of a session and the pains during it, which end it (`done`); given
   * again, the feeling and the pains during are replaced.
   */
  giveFeedback(
    sessionId: string,
    input: z.input<typeof trainingFeedbackRequestSchema>,
  ): TrainingSessionDetail;
  /**
   * Moves a session within its week (keeping its hour unless `time` is given, `null` taking it
   * away), postpones it to the same day of the week after, or skips it. Moved or postponed, it
   * keeps the day it was first planned on (`originalDay`, `null` once back on it), and a skipped
   * one is planned again. A session done, or of an archived program, stays as it is.
   */
  reschedule(
    sessionId: string,
    input: z.input<typeof trainingSessionRescheduleRequestSchema>,
  ): TrainingSessionDetail;
  /**
   * The sessions done of the active program, in detail, by week, the latest week first; each
   * week with the number of sessions it planned, whatever became of them.
   */
  history(): TrainingHistoryResponse['weeks'];
  /**
   * The workload of an exercise of the catalog, session by session, the oldest first, every
   * program together, the skipped sessions left out; named as the latest session names it;
   * `undefined` when no session holds it.
   */
  exerciseProgress(exerciseId: string): TrainingExerciseProgressResponse | undefined;
  /**
   * The progress of every exercise done and of the runs (#529), the sessions done alone, every
   * program together: an exercise of the catalog by its id, one outside it by its name; a point
   * by session done where a set of it was noted, the oldest first; the exercise done the latest
   * first, then the one with the most sessions. The runs noted, the oldest first.
   */
  progress(): TrainingProgressResponse;
  /**
   * The answer of the morning after a session done, for a pain noted during it; answered again,
   * it is replaced.
   */
  answerNextMorning(input: z.input<typeof trainingNextMorningRequestSchema>): TrainingPainLog;
  /**
   * Adjusts a session still planned of the active program: its length, the load, the volume or
   * the rest of some exercises, an exercise replaced at its place, the blocks of a run. The sets
   * already noted stay: an exercise that has some is not replaced, nor cut below them.
   */
  adjustSession(
    sessionId: string,
    input: z.input<typeof trainingSessionAdjustSchema>,
  ): TrainingSessionDetail;
  /**
   * Replaces the sessions still planned of the week `weekNumber` of a program still active, from
   * `fromDay` on (today: the days before are past), by those given, all on or after `fromDay`; the
   * sessions done or skipped, and those planned before `fromDay`, stay and count in the caps.
   * Refused when a session to replace has sets noted. The sessions `postponed`, planned in the
   * week from `fromDay` on, go to the same day of the week after instead, in the same write, as
   * `reschedule` postpones them (its caps, never past the last week). The week afterwards, in
   * detail.
   */
  replaceWeek(
    programId: string,
    weekNumber: number,
    sessions: z.input<typeof plannedSessionsSchema>,
    fromDay: string,
    postponed?: readonly string[],
  ): TrainingSessionDetail[];
  /**
   * Ties a session to the event of the agenda created for it (#337). Its version stays: the event
   * says where the session sits in the agenda, nothing of the session itself, and a card that
   * froze it must not fail for it.
   */
  linkCalendarEvent(sessionId: string, eventId: string): void;
  /** Unties every session from an event no longer in the agenda (deleted, or gone). */
  unlinkCalendarEvent(eventId: string): void;
}

/**
 * The programs of the training, their sessions and what was done of them. `afterErase` runs once
 * text or health data has left the base (a run noted, a feeling or an answer given again),
 * outside any transaction.
 */
export function createTrainingProgramStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
  afterErase: () => void,
): TrainingProgramStore {
  function programRow(id: string): ProgramRow | undefined {
    return db.select().from(trainingPrograms).where(eq(trainingPrograms.id, id)).get();
  }

  function activeRow(): ProgramRow | undefined {
    return db.select().from(trainingPrograms).where(eq(trainingPrograms.status, 'active')).get();
  }

  function sessionRow(id: string): SessionRow | undefined {
    return db.select().from(trainingSessions).where(eq(trainingSessions.id, id)).get();
  }

  function requireSession(id: string): SessionRow {
    const row = sessionRow(id);
    if (row === undefined) throw new TrainingError('not_found', SESSION_NOT_FOUND);
    return row;
  }

  function requireProgram(id: string): ProgramRow {
    const row = programRow(id);
    if (row === undefined) throw new TrainingError('not_found', PROGRAM_NOT_FOUND);
    return row;
  }

  /**
   * The sessions in detail, in the order given, those that do not parse left out. Every part is
   * read once for all of them, by joins on the sessions: a few queries, whatever their number.
   */
  function details(rows: readonly SessionRow[]): TrainingSessionDetail[] {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const group = <T>(items: readonly T[], key: (item: T) => string) => {
      const groups = new Map<string, T[]>();
      for (const item of items) {
        const list = groups.get(key(item)) ?? [];
        list.push(item);
        groups.set(key(item), list);
      }
      return groups;
    };
    const exercises = group(
      db
        .select()
        .from(trainingSessionExercises)
        .where(inArray(trainingSessionExercises.sessionId, ids))
        .orderBy(asc(trainingSessionExercises.position))
        .all(),
      (exercise) => exercise.sessionId,
    );
    const setLogs = group(
      db
        .select({ sessionId: trainingSessionExercises.sessionId, set: trainingSetLogs })
        .from(trainingSetLogs)
        .innerJoin(
          trainingSessionExercises,
          eq(trainingSessionExercises.id, trainingSetLogs.sessionExerciseId),
        )
        .where(inArray(trainingSessionExercises.sessionId, ids))
        .orderBy(asc(trainingSetLogs.at), asc(sql`${trainingSetLogs}.rowid`))
        .all(),
      (row) => row.sessionId,
    );
    const runLogs = new Map(
      db
        .select()
        .from(trainingRunLogs)
        .where(inArray(trainingRunLogs.sessionId, ids))
        .all()
        .map((row) => [row.sessionId, row]),
    );
    const feedback = new Map(
      db
        .select()
        .from(trainingFeedback)
        .where(inArray(trainingFeedback.sessionId, ids))
        .all()
        .map((row) => [row.sessionId, row]),
    );
    const painsDuring = group(
      db
        .select({
          sessionId: trainingPainLogs.sessionId,
          painId: trainingPainLogs.painId,
          value: trainingPainLogs.intensity,
        })
        .from(trainingPainLogs)
        .where(and(inArray(trainingPainLogs.sessionId, ids), eq(trainingPainLogs.moment, 'during')))
        .orderBy(asc(trainingPainLogs.at), asc(sql`${trainingPainLogs}.rowid`))
        .all(),
      (row) => row.sessionId ?? '',
    );
    return rows.flatMap((row) => {
      const runLog = runLogs.get(row.id);
      const feeling = feedback.get(row.id);
      const parsed = trainingSessionDetailSchema.safeParse({
        ...sessionFields(row),
        exercises: (exercises.get(row.id) ?? []).map(exerciseFields),
        setLogs: (setLogs.get(row.id) ?? [])
          .map(({ set }) => toSetLog(set))
          .filter((set) => set !== undefined),
        runLog: runLog === undefined ? null : runLogFields(runLog),
        feedback: feeling === undefined ? null : (toFeedback(feeling) ?? null),
        painsDuring: (painsDuring.get(row.id) ?? []).map(({ painId, value }) => ({
          painId,
          value,
        })),
      });
      return parsed.success ? [parsed.data] : [];
    });
  }

  function detail(row: SessionRow): TrainingSessionDetail | undefined {
    return details([row])[0];
  }

  function weekRows(programId: string, weekNumber: number): SessionRow[] {
    return db
      .select()
      .from(trainingSessions)
      .where(
        and(eq(trainingSessions.programId, programId), eq(trainingSessions.weekNumber, weekNumber)),
      )
      .orderBy(asc(trainingSessions.day), asc(trainingSessions.time), sql`rowid`)
      .all();
  }

  function weekCount(programId: string, weekNumber: number): number {
    return (
      db
        .select({ total: count() })
        .from(trainingSessions)
        .where(
          and(
            eq(trainingSessions.programId, programId),
            eq(trainingSessions.weekNumber, weekNumber),
          ),
        )
        .get()?.total ?? 0
    );
  }

  /** The sessions not skipped of a program on a day, but `exceptId`. */
  function dayCount(programId: string, day: string, exceptId?: string): number {
    return (
      db
        .select({ total: count() })
        .from(trainingSessions)
        .where(
          and(
            eq(trainingSessions.programId, programId),
            eq(trainingSessions.day, day),
            ne(trainingSessions.status, 'skipped'),
            exceptId === undefined ? undefined : ne(trainingSessions.id, exceptId),
          ),
        )
        .get()?.total ?? 0
    );
  }

  function insertSession(
    programId: string,
    weekNumber: number,
    planned: TrainingPlannedSession,
    calendarEventId: string | null = null,
  ) {
    const timestamp = now();
    const id = newId();
    db.insert(trainingSessions)
      .values({
        id,
        programId,
        weekNumber,
        day: planned.day,
        time: planned.time,
        type: planned.type,
        title: planned.title,
        plannedMinutes: planned.plannedMinutes,
        why: planned.why,
        status: 'planned',
        originalDay: null,
        calendarEventId,
        runBlocks: JSON.stringify(planned.runBlocks),
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .run();
    planned.exercises.forEach((exercise, position) => {
      db.insert(trainingSessionExercises)
        .values({
          id: newId(),
          sessionId: id,
          position,
          exerciseId: exercise.exerciseId,
          name: exercise.name,
          sets: exercise.sets,
          reps: exercise.reps,
          durationSeconds: exercise.durationSeconds,
          loadGrams: gramsOf(exercise.loadKg),
          restSeconds: exercise.restSeconds,
          painTip: exercise.painTip,
        })
        .run();
    });
    return id;
  }

  /** A session that may still be noted: there, and not skipped. */
  function requireNotable(sessionId: string): SessionRow {
    const row = requireSession(sessionId);
    if (row.status === 'skipped') throw new TrainingError('conflict', SESSION_SKIPPED);
    return row;
  }

  function markDone(sessionId: string): void {
    db.update(trainingSessions)
      .set({ status: 'done', updatedAt: now() })
      .where(eq(trainingSessions.id, sessionId))
      .run();
  }

  function requireDetail(sessionId: string): TrainingSessionDetail {
    return readable(detail(requireSession(sessionId)));
  }

  /** A program still active, or the refusal. */
  function requireActive(id: string): ProgramRow {
    const program = requireProgram(id);
    if (program.status !== 'active') throw new TrainingError('conflict', PROGRAM_ARCHIVED);
    return program;
  }

  /** The highest set noted of each exercise of the sessions given, by exercise. */
  function setsNoted(sessionIds: readonly string[]): Map<string, number> {
    if (sessionIds.length === 0) return new Map();
    return new Map(
      db
        .select({
          id: trainingSessionExercises.id,
          last: sql<number>`max(${trainingSetLogs.setNumber})`,
        })
        .from(trainingSetLogs)
        .innerJoin(
          trainingSessionExercises,
          eq(trainingSessionExercises.id, trainingSetLogs.sessionExerciseId),
        )
        .where(inArray(trainingSessionExercises.sessionId, sessionIds))
        .groupBy(trainingSessionExercises.id)
        .all()
        .map(({ id, last }) => [id, last]),
    );
  }

  const store: TrainingProgramStore = {
    createProgram(input) {
      const id = newId();
      const program = checked(
        trainingProgramSchema,
        {
          id,
          title: input.title,
          goal: input.goal,
          startDay: input.startDay,
          weeks: input.weeks,
          phases: input.phases,
          status: 'active',
        },
        INVALID_PROGRAM,
      );
      const sessions = checkedSessions(input.sessions);
      requireWithinWeek(sessions, programWeekDays(program.startDay, 1));
      return db.transaction(() => {
        db.update(trainingPrograms)
          .set({ status: 'archived', updatedAt: now() })
          .where(eq(trainingPrograms.status, 'active'))
          .run();
        const timestamp = now();
        const row = db
          .insert(trainingPrograms)
          .values({
            id,
            title: program.title,
            goal: program.goal,
            startDay: program.startDay,
            weeks: program.weeks,
            phases: JSON.stringify(program.phases),
            status: 'active',
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .returning()
          .get();
        for (const planned of sessions) insertSession(id, 1, planned);
        return readable(toProgram(row));
      });
    },
    getProgram(id) {
      const row = programRow(id);
      return row === undefined ? undefined : toProgram(row);
    },
    activeProgram() {
      const row = activeRow();
      return row === undefined ? undefined : toProgram(row);
    },
    describePhases(programId, input) {
      const sentences = checked(phaseDescriptionsSchema, input, INVALID_PHASES);
      return db.transaction(() => {
        const row = requireProgram(programId);
        if (row.status !== 'active') throw new TrainingError('conflict', PROGRAM_ARCHIVED);
        const phases = describedPhases(readable(toProgram(row)).phases, sentences);
        const written = db
          .update(trainingPrograms)
          .set({ phases: JSON.stringify(phases), updatedAt: now() })
          .where(eq(trainingPrograms.id, programId))
          .returning()
          .get();
        return readable(toProgram(written));
      });
    },
    offerPhasesOnce(programId) {
      return db.transaction(() => {
        const row = programRow(programId);
        if (row?.phasesOfferedAt !== null) return false;
        const program = toProgram(row);
        if (program === undefined || program.phases.every((phase) => phase.focus !== null)) {
          return false;
        }
        db.update(trainingPrograms)
          .set({ phasesOfferedAt: now() })
          .where(eq(trainingPrograms.id, programId))
          .run();
        return true;
      });
    },
    currentWeek(today) {
      const row = activeRow();
      const program = row === undefined ? undefined : toProgram(row);
      if (program === undefined) return undefined;
      return programWeekOf(program.startDay, program.weeks, today);
    },
    planSessions(programId, weekNumber, input) {
      const sessions = checkedSessions(input);
      return db.transaction(() => {
        const program = requireProgram(programId);
        if (program.status !== 'active') throw new TrainingError('conflict', PROGRAM_ARCHIVED);
        if (!Number.isInteger(weekNumber) || weekNumber < 1 || weekNumber > program.weeks) {
          throw new TrainingError('not_found', WEEK_NOT_FOUND);
        }
        requireWithinWeek(sessions, programWeekDays(program.startDay, weekNumber));
        if (weekCount(programId, weekNumber) + sessions.length > MAX_SESSIONS_PER_WEEK) {
          throw new TrainingError('full', WEEK_FULL);
        }
        const added = new Map<string, number>();
        for (const { day } of sessions) {
          const total = (added.get(day) ?? dayCount(programId, day)) + 1;
          if (total > MAX_SESSIONS_PER_DAY) throw new TrainingError('full', DAY_FULL);
          added.set(day, total);
        }
        const ids = sessions.map((planned) => insertSession(programId, weekNumber, planned));
        return ids.map(requireDetail);
      });
    },
    week(programId, weekNumber) {
      return details(weekRows(programId, weekNumber));
    },
    getSession(id) {
      const row = sessionRow(id);
      return row === undefined ? undefined : detail(row);
    },
    logSet(sessionId, input) {
      const set = checked(trainingSetLogRequestSchema, input, INVALID_SET);
      return db.transaction(() => {
        requireNotable(sessionId);
        const exercise = db
          .select({ id: trainingSessionExercises.id, sets: trainingSessionExercises.sets })
          .from(trainingSessionExercises)
          .where(
            and(
              eq(trainingSessionExercises.id, set.sessionExerciseId),
              eq(trainingSessionExercises.sessionId, sessionId),
            ),
          )
          .get();
        if (exercise === undefined) {
          throw new TrainingError('not_found', SESSION_EXERCISE_NOT_FOUND);
        }
        if (set.setNumber > exercise.sets) {
          throw new TrainingError('invalid', setBeyondPlan(exercise.sets, set.setNumber));
        }
        const values = {
          reps: set.reps,
          loadGrams: gramsOf(set.loadKg),
          durationSeconds: set.durationSeconds,
          at: instantOr(set.at, now),
        };
        const row = db
          .insert(trainingSetLogs)
          .values({
            id: newId(),
            sessionExerciseId: exercise.id,
            setNumber: set.setNumber,
            ...values,
          })
          .onConflictDoUpdate({
            target: [trainingSetLogs.sessionExerciseId, trainingSetLogs.setNumber],
            set: values,
          })
          .returning()
          .get();
        // A set noted is a new version of the session: a card shown before no longer holds.
        db.update(trainingSessions)
          .set({ updatedAt: now() })
          .where(eq(trainingSessions.id, sessionId))
          .run();
        return readable(toSetLog(row));
      });
    },
    logRun(sessionId, input) {
      const run = checked(trainingRunLogRequestSchema, input, INVALID_RUN);
      const written = db.transaction(() => {
        const row = requireNotable(sessionId);
        if (!isTrainingRunType(row.type)) throw new TrainingError('conflict', NOT_A_RUN);
        const replaced =
          db.delete(trainingRunLogs).where(eq(trainingRunLogs.sessionId, sessionId)).run().changes >
          0;
        db.insert(trainingRunLogs)
          .values({ sessionId, ...run })
          .run();
        markDone(sessionId);
        return { detail: requireDetail(sessionId), replaced };
      });
      // The run noted before left the base.
      if (written.replaced) afterErase();
      return written.detail;
    },
    giveFeedback(sessionId, input) {
      const feedback = checked(trainingFeedbackRequestSchema, input, INVALID_FEEDBACK);
      const written = db.transaction(() => {
        requireNotable(sessionId);
        const painIds = feedback.pains.map((pain) => pain.painId);
        const known =
          painIds.length === 0
            ? 0
            : (db
                .select({ total: count() })
                .from(trainingPains)
                .where(inArray(trainingPains.id, painIds))
                .get()?.total ?? 0);
        if (known !== painIds.length) throw new TrainingError('not_found', PAIN_NOT_FOUND);
        const at = instantOr(feedback.at, now);
        const replaced =
          db.delete(trainingFeedback).where(eq(trainingFeedback.sessionId, sessionId)).run()
            .changes > 0;
        const replacedPains =
          db
            .delete(trainingPainLogs)
            .where(
              and(eq(trainingPainLogs.sessionId, sessionId), eq(trainingPainLogs.moment, 'during')),
            )
            .run().changes > 0;
        // A pain left out of the feeling given again was not felt during the session: the
        // answer of the next morning given for it goes too.
        const droppedAnswers =
          db
            .delete(trainingPainLogs)
            .where(
              and(
                eq(trainingPainLogs.sessionId, sessionId),
                eq(trainingPainLogs.moment, 'next_morning'),
                painIds.length === 0 ? undefined : notInArray(trainingPainLogs.painId, painIds),
              ),
            )
            .run().changes > 0;
        db.insert(trainingFeedback)
          .values({
            sessionId,
            difficulty: feedback.difficulty,
            form: feedback.form,
            note: feedback.note,
            at,
          })
          .run();
        for (const pain of feedback.pains) {
          db.insert(trainingPainLogs)
            .values({
              id: newId(),
              painId: pain.painId,
              at,
              moment: 'during',
              intensity: pain.value,
              trend: null,
              sessionId,
            })
            .run();
        }
        markDone(sessionId);
        return {
          detail: requireDetail(sessionId),
          replaced: replaced || replacedPains || droppedAnswers,
        };
      });
      // The feeling and the pains given before left the base.
      if (written.replaced) afterErase();
      return written.detail;
    },
    reschedule(sessionId, input) {
      const change = checked(trainingSessionRescheduleRequestSchema, input, INVALID_RESCHEDULE);
      return db.transaction(() => {
        const row = requireSession(sessionId);
        const program = requireProgram(row.programId);
        if (program.status !== 'active') throw new TrainingError('conflict', PROGRAM_ARCHIVED);
        if (row.status === 'done') throw new TrainingError('conflict', SESSION_DONE);
        if (change.action === 'skip') {
          db.update(trainingSessions)
            .set({ status: 'skipped', updatedAt: now() })
            .where(eq(trainingSessions.id, sessionId))
            .run();
          return requireDetail(sessionId);
        }
        let target: { weekNumber: number; day: string; time: string | null };
        if (change.action === 'move') {
          const days = programWeekDays(program.startDay, row.weekNumber);
          if (change.day < days.first || change.day > days.last) {
            throw new TrainingError('invalid', moveOutsideWeek(days.first, days.last));
          }
          // Without an hour, the session keeps its own; `null` takes it away.
          const time = change.time === undefined ? row.time : change.time;
          target = { weekNumber: row.weekNumber, day: change.day, time };
        } else {
          if (row.weekNumber >= program.weeks) throw new TrainingError('conflict', LAST_WEEK);
          target = {
            weekNumber: row.weekNumber + 1,
            day: postponedDay(program.startDay, row.weekNumber, row.day),
            time: row.time,
          };
          if (weekCount(program.id, target.weekNumber) >= MAX_SESSIONS_PER_WEEK) {
            throw new TrainingError('full', WEEK_FULL);
          }
        }
        if (dayCount(program.id, target.day, sessionId) >= MAX_SESSIONS_PER_DAY) {
          throw new TrainingError('full', DAY_FULL);
        }
        const originalDay = row.originalDay ?? row.day;
        db.update(trainingSessions)
          .set({
            ...target,
            originalDay: originalDay === target.day ? null : originalDay,
            status: 'planned',
            updatedAt: now(),
          })
          .where(eq(trainingSessions.id, sessionId))
          .run();
        return requireDetail(sessionId);
      });
    },
    history() {
      const program = activeRow();
      if (program === undefined) return [];
      const planned = new Map(
        db
          .select({ weekNumber: trainingSessions.weekNumber, total: count() })
          .from(trainingSessions)
          .where(eq(trainingSessions.programId, program.id))
          .groupBy(trainingSessions.weekNumber)
          .all()
          .map(({ weekNumber, total }) => [weekNumber, total]),
      );
      const rows = db
        .select()
        .from(trainingSessions)
        .where(and(eq(trainingSessions.programId, program.id), eq(trainingSessions.status, 'done')))
        .orderBy(
          desc(trainingSessions.weekNumber),
          asc(trainingSessions.day),
          asc(trainingSessions.time),
          sql`rowid`,
        )
        .all();
      const weeks: TrainingHistoryResponse['weeks'] = [];
      for (const session of details(rows)) {
        const last = weeks.at(-1);
        if (last?.weekNumber === session.weekNumber) last.sessions.push(session);
        else {
          weeks.push({
            weekNumber: session.weekNumber,
            plannedSessions: planned.get(session.weekNumber) ?? 0,
            sessions: [session],
          });
        }
      }
      return weeks;
    },
    exerciseProgress(exerciseId) {
      const named = db
        .select({ name: trainingSessionExercises.name })
        .from(trainingSessionExercises)
        .innerJoin(trainingSessions, eq(trainingSessions.id, trainingSessionExercises.sessionId))
        .where(eq(trainingSessionExercises.exerciseId, exerciseId))
        .orderBy(
          desc(trainingSessions.day),
          desc(trainingSessions.time),
          desc(sql`${trainingSessions}.rowid`),
        )
        .get();
      if (named === undefined) return undefined;
      const sets = db
        .select({
          sessionId: trainingSessions.id,
          day: trainingSessions.day,
          reps: trainingSetLogs.reps,
          loadGrams: trainingSetLogs.loadGrams,
        })
        .from(trainingSetLogs)
        .innerJoin(
          trainingSessionExercises,
          eq(trainingSessionExercises.id, trainingSetLogs.sessionExerciseId),
        )
        .innerJoin(trainingSessions, eq(trainingSessions.id, trainingSessionExercises.sessionId))
        .where(
          and(
            eq(trainingSessionExercises.exerciseId, exerciseId),
            ne(trainingSessions.status, 'skipped'),
          ),
        )
        .orderBy(
          asc(trainingSessions.day),
          asc(trainingSessions.time),
          asc(sql`${trainingSessions}.rowid`),
        )
        .all();
      const points = new Map<
        string,
        { day: string; sets: number; reps: number; workloadGrams: number; maxGrams: number | null }
      >();
      for (const set of sets) {
        const point = points.get(set.sessionId) ?? {
          day: set.day,
          sets: 0,
          reps: 0,
          workloadGrams: 0,
          maxGrams: null,
        };
        const reps = set.reps ?? 0;
        point.sets += 1;
        point.reps += reps;
        point.workloadGrams += reps * (set.loadGrams ?? 0);
        if (set.loadGrams !== null) point.maxGrams = Math.max(point.maxGrams ?? 0, set.loadGrams);
        points.set(set.sessionId, point);
      }
      return {
        exerciseId,
        name: named.name,
        points: [...points].map(([sessionId, point]) => ({
          sessionId,
          day: point.day,
          sets: point.sets,
          reps: point.reps,
          workloadKg: point.workloadGrams / 1_000,
          maxLoadKg: kgOf(point.maxGrams),
        })),
      };
    },
    progress() {
      const sessionOrder = [
        asc(trainingSessions.day),
        asc(trainingSessions.time),
        asc(sql`${trainingSessions}.rowid`),
      ];
      const sets = db
        .select({
          sessionId: trainingSessions.id,
          day: trainingSessions.day,
          exerciseId: trainingSessionExercises.exerciseId,
          name: trainingSessionExercises.name,
          reps: trainingSetLogs.reps,
          loadGrams: trainingSetLogs.loadGrams,
          durationSeconds: trainingSetLogs.durationSeconds,
        })
        .from(trainingSetLogs)
        .innerJoin(
          trainingSessionExercises,
          eq(trainingSessionExercises.id, trainingSetLogs.sessionExerciseId),
        )
        .innerJoin(trainingSessions, eq(trainingSessions.id, trainingSessionExercises.sessionId))
        .where(eq(trainingSessions.status, 'done'))
        .orderBy(
          ...sessionOrder,
          asc(trainingSessionExercises.position),
          asc(trainingSetLogs.setNumber),
        )
        .all();
      const runs = db
        .select({
          sessionId: trainingSessions.id,
          day: trainingSessions.day,
          type: trainingSessions.type,
          title: trainingSessions.title,
          distanceMeters: trainingRunLogs.distanceMeters,
          durationSeconds: trainingRunLogs.durationSeconds,
          elevationGainMeters: trainingRunLogs.elevationGainMeters,
        })
        .from(trainingRunLogs)
        .innerJoin(trainingSessions, eq(trainingSessions.id, trainingRunLogs.sessionId))
        .where(eq(trainingSessions.status, 'done'))
        .orderBy(...sessionOrder)
        .all();
      return { exercises: progressExercises(sets), runs };
    },
    answerNextMorning(input) {
      const answer = checked(trainingNextMorningRequestSchema, input, INVALID_NEXT_MORNING);
      const written = db.transaction(() => {
        const pain = db
          .select({ id: trainingPains.id })
          .from(trainingPains)
          .where(eq(trainingPains.id, answer.painId))
          .get();
        if (pain === undefined) throw new TrainingError('not_found', PAIN_NOT_FOUND);
        const session = requireSession(answer.sessionId);
        if (session.status !== 'done') throw new TrainingError('conflict', SESSION_NOT_DONE);
        const during = db
          .select({ id: trainingPainLogs.id })
          .from(trainingPainLogs)
          .where(
            and(
              eq(trainingPainLogs.painId, answer.painId),
              eq(trainingPainLogs.sessionId, answer.sessionId),
              eq(trainingPainLogs.moment, 'during'),
            ),
          )
          .get();
        if (during === undefined) throw new TrainingError('conflict', NO_PAIN_DURING);
        const replaced =
          db
            .delete(trainingPainLogs)
            .where(
              and(
                eq(trainingPainLogs.painId, answer.painId),
                eq(trainingPainLogs.sessionId, answer.sessionId),
                eq(trainingPainLogs.moment, 'next_morning'),
              ),
            )
            .run().changes > 0;
        const row = db
          .insert(trainingPainLogs)
          .values({
            id: newId(),
            painId: answer.painId,
            at: instantOr(answer.at, now),
            moment: 'next_morning',
            intensity: null,
            trend: answer.value,
            sessionId: answer.sessionId,
          })
          .returning()
          .get();
        return { log: readable(toPainLog(row)), replaced };
      });
      // The answer given before left the base.
      if (written.replaced) afterErase();
      return written.log;
    },
    adjustSession(sessionId, input) {
      const change = checked(trainingSessionAdjustSchema, input, INVALID_ADJUST);
      const written = db.transaction(() => {
        const row = requireSession(sessionId);
        requireActive(row.programId);
        if (row.status !== 'planned') throw new TrainingError('conflict', SESSION_NOT_PLANNED);
        if (
          change.runBlocks !== undefined &&
          !trainingRunBlocksBelong({ type: row.type, runBlocks: change.runBlocks })
        ) {
          throw new TrainingError('invalid', INVALID_ADJUST);
        }
        const rows = db
          .select()
          .from(trainingSessionExercises)
          .where(eq(trainingSessionExercises.sessionId, sessionId))
          .orderBy(asc(trainingSessionExercises.position))
          .all();
        const current = new Map(rows.map((exercise) => [exercise.id, exercise]));
        const noted = setsNoted([sessionId]);
        const merged = new Map<string, ReturnType<typeof exerciseFields>>();
        let rewritten = false;
        for (const { id, ...fields } of change.exercises ?? []) {
          if (merged.has(id)) throw new TrainingError('invalid', INVALID_ADJUST);
          const before = current.get(id);
          if (before === undefined) {
            throw new TrainingError('not_found', SESSION_EXERCISE_NOT_FOUND);
          }
          const given = Object.fromEntries(
            Object.entries(fields).filter(([, value]) => value !== undefined),
          );
          const after = { ...exerciseFields(before), ...given };
          if (!trainingSessionExerciseSchema.safeParse(after).success) {
            throw new TrainingError('invalid', INVALID_ADJUST);
          }
          const done = noted.get(id) ?? 0;
          const replaced = after.exerciseId !== before.exerciseId || after.name !== before.name;
          if (replaced && done > 0) throw new TrainingError('conflict', EXERCISE_STARTED);
          if (after.sets < done) throw new TrainingError('invalid', setsBelowDone(done));
          // A name or a tip that was there and is no more: its text left the base.
          if (after.name !== before.name) rewritten = true;
          if (before.painTip !== null && after.painTip !== before.painTip) rewritten = true;
          merged.set(id, after);
        }
        // Blocks of a run replaced by others: their labels and feelings left the base.
        if (change.runBlocks !== undefined && JSON.stringify(change.runBlocks) !== row.runBlocks) {
          rewritten = true;
        }
        const catalogIds = rows.flatMap((exercise) => {
          const { exerciseId } = merged.get(exercise.id) ?? exercise;
          return exerciseId === null ? [] : [exerciseId];
        });
        if (new Set(catalogIds).size !== catalogIds.length) {
          throw new TrainingError('invalid', SAME_EXERCISE_TWICE);
        }
        for (const [id, after] of merged) {
          db.update(trainingSessionExercises)
            .set({
              exerciseId: after.exerciseId,
              name: after.name,
              sets: after.sets,
              reps: after.reps,
              durationSeconds: after.durationSeconds,
              loadGrams: gramsOf(after.loadKg),
              restSeconds: after.restSeconds,
              painTip: after.painTip,
            })
            .where(eq(trainingSessionExercises.id, id))
            .run();
        }
        db.update(trainingSessions)
          .set({
            ...(change.plannedMinutes === undefined
              ? {}
              : { plannedMinutes: change.plannedMinutes }),
            ...(change.runBlocks === undefined
              ? {}
              : { runBlocks: JSON.stringify(change.runBlocks) }),
            updatedAt: now(),
          })
          .where(eq(trainingSessions.id, sessionId))
          .run();
        return { detail: requireDetail(sessionId), rewritten };
      });
      // The name, the tip or the blocks before left the base.
      if (written.rewritten) afterErase();
      return written.detail;
    },
    replaceWeek(programId, weekNumber, input, fromDay, postponed = []) {
      const sessions = checkedSessions(input);
      const written = db.transaction(() => {
        const program = requireActive(programId);
        if (!Number.isInteger(weekNumber) || weekNumber < 1 || weekNumber > program.weeks) {
          throw new TrainingError('not_found', WEEK_NOT_FOUND);
        }
        requireWithinWeek(sessions, programWeekDays(program.startDay, weekNumber));
        if (sessions.some((session) => session.day < fromDay)) {
          throw new TrainingError('invalid', SESSION_IN_PAST);
        }
        const planned = weekRows(programId, weekNumber).filter(
          (row) => row.status === 'planned' && row.day >= fromDay,
        );
        const toPostpone = new Set(postponed);
        if (
          toPostpone.size !== postponed.length ||
          postponed.some((id) => !planned.some((row) => row.id === id))
        ) {
          throw new TrainingError('invalid', POSTPONED_NOT_PLANNED);
        }
        // Postponed first: to the same day of the week after, as « Reporter » does, its caps and
        // the last week of the program included.
        for (const id of postponed) store.reschedule(id, { action: 'postpone' });
        const replacedRows = planned.filter((row) => !toPostpone.has(row.id));
        const replaced = replacedRows.map((row) => row.id);
        if (setsNoted(replaced).size > 0) throw new TrainingError('conflict', WEEK_STARTED);
        // A session kept (planned again, same day, same title) keeps its event of the agenda: a
        // week planned again never asks for a second one (#337).
        const events = replacedRows.filter((row) => row.calendarEventId !== null);
        const keptEvent = (session: TrainingPlannedSession) => {
          const index = events.findIndex(
            (row) => row.day === session.day && row.title === session.title,
          );
          return index === -1 ? null : (events.splice(index, 1)[0]?.calendarEventId ?? null);
        };
        if (replaced.length > 0) {
          db.delete(trainingSessions).where(inArray(trainingSessions.id, replaced)).run();
        }
        if (weekCount(programId, weekNumber) + sessions.length > MAX_SESSIONS_PER_WEEK) {
          throw new TrainingError('full', WEEK_FULL);
        }
        const added = new Map<string, number>();
        for (const { day } of sessions) {
          const total = (added.get(day) ?? dayCount(programId, day)) + 1;
          if (total > MAX_SESSIONS_PER_DAY) throw new TrainingError('full', DAY_FULL);
          added.set(day, total);
        }
        for (const planned of sessions) {
          insertSession(programId, weekNumber, planned, keptEvent(planned));
        }
        return { week: details(weekRows(programId, weekNumber)), erased: replaced.length > 0 };
      });
      // The sessions replaced left the base, with their texts.
      if (written.erased) afterErase();
      return written.week;
    },
    linkCalendarEvent(sessionId, eventId) {
      db.update(trainingSessions)
        .set({ calendarEventId: eventId })
        .where(eq(trainingSessions.id, sessionId))
        .run();
    },
    unlinkCalendarEvent(eventId) {
      db.update(trainingSessions)
        .set({ calendarEventId: null })
        .where(eq(trainingSessions.calendarEventId, eventId))
        .run();
    },
  };
  return store;
}
