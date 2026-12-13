import {
  addDays,
  daysBetween,
  isTrainingRunType,
  MAX_ARCHIVED_TRAINING_PROGRAMS,
  MAX_SESSIONS_PER_DAY,
  MAX_SESSIONS_PER_WEEK,
  trainingFeedbackRequestSchema,
  trainingFeedbackSchema,
  trainingNextMorningRequestSchema,
  trainingPlannedSessionSchema,
  trainingProgramSchema,
  trainingRunLogRequestSchema,
  trainingSessionDetailSchema,
  trainingSessionRescheduleRequestSchema,
  trainingSessionSchema,
  trainingSessionsFitDays,
  trainingSetLogRequestSchema,
  trainingSetLogSchema,
  type TrainingExerciseProgressResponse,
  type TrainingFeedback,
  type TrainingPainLog,
  type TrainingPhase,
  type TrainingPlannedSession,
  type TrainingProgram,
  type TrainingSession,
  type TrainingSessionDetail,
  type TrainingSetLog,
} from '@murphy/shared';
import { and, asc, count, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DrizzleDb } from './client';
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
import {
  ARCHIVES_FULL,
  DAY_FULL,
  INVALID_FEEDBACK,
  INVALID_NEXT_MORNING,
  INVALID_PROGRAM,
  INVALID_RESCHEDULE,
  INVALID_RUN,
  INVALID_SESSIONS,
  INVALID_SET,
  LAST_WEEK,
  moveOutsideWeek,
  NOT_A_RUN,
  PAIN_NOT_FOUND,
  PROGRAM_ARCHIVED,
  PROGRAM_NOT_FOUND,
  SESSION_DONE,
  SESSION_EXERCISE_NOT_FOUND,
  SESSION_NOT_FOUND,
  SESSION_SKIPPED,
  TrainingError,
  WEEK_FULL,
  WEEK_NOT_FOUND,
} from './trainingError';
import { checked, toPainLog } from './trainingPains';

type ProgramRow = typeof trainingPrograms.$inferSelect;
type SessionRow = typeof trainingSessions.$inferSelect;
type ExerciseRow = typeof trainingSessionExercises.$inferSelect;
type SetLogRow = typeof trainingSetLogs.$inferSelect;
type RunLogRow = typeof trainingRunLogs.$inferSelect;
type FeedbackRow = typeof trainingFeedback.$inferSelect;

/** The days of a week of a program: its first, and six more. */
const DAYS_IN_A_WEEK = 7;

const iso = (instant: number) => new Date(instant).toISOString();

/** A load in kilograms as stored, in grams: steps of 50 g, never rounded. */
const gramsOf = (kg: number | null) => (kg === null ? null : Math.round(kg * 1_000));
const kgOf = (grams: number | null) => (grams === null ? null : grams / 1_000);

/** An instant the app sent (a set or an answer queued offline), or now. */
const instantOr = (at: string | undefined, now: () => number) =>
  at === undefined ? now() : Date.parse(at);

const plannedSessionsSchema = z.array(trainingPlannedSessionSchema).max(MAX_SESSIONS_PER_WEEK);

/** What a new program holds: the program itself, and the sessions of its first week. */
export interface TrainingProgramInput {
  title: string;
  goal: string;
  startDay: string;
  weeks: number;
  phases: TrainingPhase[];
  sessions: z.input<typeof plannedSessionsSchema>;
}

/** A week of the history: its sessions done, with their feeling. */
export interface TrainingHistoryWeek {
  weekNumber: number;
  sessions: { session: TrainingSession; feedback: TrainingFeedback | null }[];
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

function toSession(row: SessionRow): TrainingSession | undefined {
  const parsed = trainingSessionSchema.safeParse(sessionFields(row));
  return parsed.success ? parsed.data : undefined;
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

/** A row this code has just written is always readable: if not, it is a bug of its own. */
function readable<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Donnée d'entraînement illisible.");
  return value;
}

/** The first and the last day of the week `weekNumber` of a program. */
function weekDays(program: { startDay: string }, weekNumber: number) {
  const first = addDays(program.startDay, (weekNumber - 1) * DAYS_IN_A_WEEK);
  return { first, last: addDays(first, DAYS_IN_A_WEEK - 1) };
}

/** The sessions planned, checked whole: valid, 14 at most, two a day at most. */
function checkedSessions(input: unknown): TrainingPlannedSession[] {
  const sessions = checked(plannedSessionsSchema, input, INVALID_SESSIONS);
  if (!trainingSessionsFitDays(sessions)) throw new TrainingError('invalid', INVALID_SESSIONS);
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
   * archived. Refused when `MAX_ARCHIVED_TRAINING_PROGRAMS` are archived already: nothing written.
   */
  createProgram(input: TrainingProgramInput): TrainingProgram;
  getProgram(id: string): TrainingProgram | undefined;
  activeProgram(): TrainingProgram | undefined;
  /**
   * The week of the active program `today` falls in: the first before the program starts, the
   * last once it is over; `undefined` without a program.
   */
  currentWeek(today: string): number | undefined;
  /**
   * Adds sessions to the week `weekNumber` of a program still active, within the days of that
   * week, 14 a week and two a day at most, the sessions skipped not counted for the day.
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
   * A set done of an exercise of the session; sent again, the same set is replaced. A set does
   * not end the session; a skipped one takes none.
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
   * Moves a session within its week, postpones it to the same day of the week after, or skips
   * it. Moved or postponed, it keeps the day it was first planned on (`originalDay`, `null` once
   * back on it), and a skipped one is planned again. A session done, or of an archived program,
   * stays as it is.
   */
  reschedule(
    sessionId: string,
    input: z.input<typeof trainingSessionRescheduleRequestSchema>,
  ): TrainingSessionDetail;
  /** The sessions done of the active program, by week, the latest week first. */
  history(): TrainingHistoryWeek[];
  /**
   * The workload of an exercise of the catalog, session by session, the oldest first, every
   * program together; `undefined` when no session holds it.
   */
  exerciseProgress(exerciseId: string): TrainingExerciseProgressResponse | undefined;
  /** The answer of the morning after a session, for a pain; answered again, it is replaced. */
  answerNextMorning(input: z.input<typeof trainingNextMorningRequestSchema>): TrainingPainLog;
}

/**
 * The programs of the training, their sessions and what was done of them. `afterErase` runs once
 * text has left the base (a run noted or a feeling given again), outside any transaction.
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

  /** The session in detail, `undefined` when a part of it does not parse. */
  function detail(row: SessionRow): TrainingSessionDetail | undefined {
    const exercises = db
      .select()
      .from(trainingSessionExercises)
      .where(eq(trainingSessionExercises.sessionId, row.id))
      .orderBy(asc(trainingSessionExercises.position))
      .all();
    const setLogs =
      exercises.length === 0
        ? []
        : db
            .select()
            .from(trainingSetLogs)
            .where(
              inArray(
                trainingSetLogs.sessionExerciseId,
                exercises.map((exercise) => exercise.id),
              ),
            )
            .orderBy(asc(trainingSetLogs.at), sql`rowid`)
            .all()
            .map(toSetLog)
            .filter((set) => set !== undefined);
    const runLog = db
      .select()
      .from(trainingRunLogs)
      .where(eq(trainingRunLogs.sessionId, row.id))
      .get();
    const feedback = db
      .select()
      .from(trainingFeedback)
      .where(eq(trainingFeedback.sessionId, row.id))
      .get();
    const parsed = trainingSessionDetailSchema.safeParse({
      ...sessionFields(row),
      exercises: exercises.map(exerciseFields),
      setLogs,
      runLog: runLog === undefined ? null : runLogFields(runLog),
      feedback: feedback === undefined ? null : (toFeedback(feedback) ?? null),
    });
    return parsed.success ? parsed.data : undefined;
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

  function insertSession(programId: string, weekNumber: number, planned: TrainingPlannedSession) {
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
        calendarEventId: null,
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

  return {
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
      requireWithinWeek(sessions, weekDays(program, 1));
      return db.transaction(() => {
        const archived =
          db
            .select({ total: count() })
            .from(trainingPrograms)
            .where(eq(trainingPrograms.status, 'archived'))
            .get()?.total ?? 0;
        const active = activeRow();
        if (active !== undefined) {
          if (archived >= MAX_ARCHIVED_TRAINING_PROGRAMS) {
            throw new TrainingError('full', ARCHIVES_FULL);
          }
          db.update(trainingPrograms)
            .set({ status: 'archived', updatedAt: now() })
            .where(eq(trainingPrograms.id, active.id))
            .run();
        }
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
    currentWeek(today) {
      const row = activeRow();
      const program = row === undefined ? undefined : toProgram(row);
      if (program === undefined) return undefined;
      const elapsed = daysBetween(program.startDay, today);
      const week = Math.floor(Math.max(elapsed, 0) / DAYS_IN_A_WEEK) + 1;
      return Math.min(week, program.weeks);
    },
    planSessions(programId, weekNumber, input) {
      const sessions = checkedSessions(input);
      return db.transaction(() => {
        const program = requireProgram(programId);
        if (program.status !== 'active') throw new TrainingError('conflict', PROGRAM_ARCHIVED);
        if (!Number.isInteger(weekNumber) || weekNumber < 1 || weekNumber > program.weeks) {
          throw new TrainingError('not_found', WEEK_NOT_FOUND);
        }
        requireWithinWeek(sessions, weekDays(program, weekNumber));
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
      return weekRows(programId, weekNumber)
        .map(detail)
        .filter((session) => session !== undefined);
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
          .select({ id: trainingSessionExercises.id })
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
        const at = now();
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
        return { detail: requireDetail(sessionId), replaced: replaced || replacedPains };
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
          const days = weekDays(program, row.weekNumber);
          if (change.day < days.first || change.day > days.last) {
            throw new TrainingError('invalid', moveOutsideWeek(days.first, days.last));
          }
          target = { weekNumber: row.weekNumber, day: change.day, time: change.time };
        } else {
          if (row.weekNumber >= program.weeks) throw new TrainingError('conflict', LAST_WEEK);
          target = {
            weekNumber: row.weekNumber + 1,
            day: addDays(row.day, DAYS_IN_A_WEEK),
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
      const weeks: TrainingHistoryWeek[] = [];
      for (const row of rows) {
        const session = toSession(row);
        if (session === undefined) continue;
        const feedbackRow = db
          .select()
          .from(trainingFeedback)
          .where(eq(trainingFeedback.sessionId, row.id))
          .get();
        const done = {
          session,
          feedback: feedbackRow === undefined ? null : (toFeedback(feedbackRow) ?? null),
        };
        const last = weeks.at(-1);
        if (last?.weekNumber === row.weekNumber) last.sessions.push(done);
        else weeks.push({ weekNumber: row.weekNumber, sessions: [done] });
      }
      return weeks;
    },
    exerciseProgress(exerciseId) {
      const named = db
        .select({ name: trainingSessionExercises.name })
        .from(trainingSessionExercises)
        .innerJoin(trainingSessions, eq(trainingSessions.id, trainingSessionExercises.sessionId))
        .where(eq(trainingSessionExercises.exerciseId, exerciseId))
        .orderBy(desc(trainingSessions.day), desc(sql`${trainingSessions}.rowid`))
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
        .where(eq(trainingSessionExercises.exerciseId, exerciseId))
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
    answerNextMorning(input) {
      const answer = checked(trainingNextMorningRequestSchema, input, INVALID_NEXT_MORNING);
      return db.transaction(() => {
        const pain = db
          .select({ id: trainingPains.id })
          .from(trainingPains)
          .where(eq(trainingPains.id, answer.painId))
          .get();
        if (pain === undefined) throw new TrainingError('not_found', PAIN_NOT_FOUND);
        requireSession(answer.sessionId);
        db.delete(trainingPainLogs)
          .where(
            and(
              eq(trainingPainLogs.painId, answer.painId),
              eq(trainingPainLogs.sessionId, answer.sessionId),
              eq(trainingPainLogs.moment, 'next_morning'),
            ),
          )
          .run();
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
        return readable(toPainLog(row));
      });
    },
  };
}
