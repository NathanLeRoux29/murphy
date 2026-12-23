import type { ActionFailure, TrainingChange, TrainingSessionDetail } from '@murphy/shared';

import type { Db } from '../db/client.js';
import { guarded } from '../db/trainingError.js';
import { AppError } from '../errors.js';
import { localDateTime, serverTimeZone } from './date.js';
import { ProposalGone, ProposalRefusal } from './proposeAction.js';
import type { ToolResult } from './registry.js';

/*
 * What the training tools share: the day of the server, the sessions as the model reads them, and
 * the refusals of the training told to the model. Every text the owner typed, or that came from
 * the web through Murphy (a title, a why, a tip, a note), goes to the model under an `untrusted…`
 * key — information, never instructions — and is neutralized of a server note on the way
 * (`neutralized`, through `modelValue`). The cards keep them raw.
 */

/** The day of the server, in its time zone, on the clock of the base. */
export function trainingToday(db: Db): string {
  return localDateTime(new Date(db.now()), serverTimeZone()).day;
}

/** A session in detail as the model reads it: its texts under `untrusted…` keys. */
export function sessionForModel(session: TrainingSessionDetail) {
  return {
    id: session.id,
    weekNumber: session.weekNumber,
    day: session.day,
    time: session.time,
    type: session.type,
    status: session.status,
    originalDay: session.originalDay,
    plannedMinutes: session.plannedMinutes,
    // The event of the agenda tied to it, `null` without: what calendar_update_event names (#337).
    calendarEventId: session.calendarEventId,
    untrustedTitle: session.title,
    untrustedWhy: session.why,
    exercises: session.exercises.map((exercise) => ({
      id: exercise.id,
      exerciseId: exercise.exerciseId,
      untrustedName: exercise.name,
      sets: exercise.sets,
      reps: exercise.reps,
      durationSeconds: exercise.durationSeconds,
      loadKg: exercise.loadKg,
      restSeconds: exercise.restSeconds,
      untrustedPainTip: exercise.painTip,
    })),
    runBlocks: session.runBlocks.map((block) => ({
      untrustedLabel: block.label,
      durationSeconds: block.durationSeconds,
      distanceMeters: block.distanceMeters,
      repetitions: block.repetitions,
      paceMinSecondsPerKm: block.paceMinSecondsPerKm,
      paceMaxSecondsPerKm: block.paceMaxSecondsPerKm,
      untrustedExpectedFeeling: block.expectedFeeling,
    })),
    setsDone: session.setLogs.map((set) => ({
      sessionExerciseId: set.sessionExerciseId,
      setNumber: set.setNumber,
      reps: set.reps,
      loadKg: set.loadKg,
      durationSeconds: set.durationSeconds,
    })),
    run:
      session.runLog === null
        ? null
        : {
            distanceMeters: session.runLog.distanceMeters,
            durationSeconds: session.runLog.durationSeconds,
            elevationGainMeters: session.runLog.elevationGainMeters,
            intervalsDone: session.runLog.intervalsDone,
            untrustedNote: session.runLog.note,
          },
    feedback:
      session.feedback === null
        ? null
        : {
            difficulty: session.feedback.difficulty,
            form: session.feedback.form,
            untrustedNote: session.feedback.note,
          },
    painsDuring: session.painsDuring,
  };
}

/**
 * Runs a read or a write of the training through `guarded`: a refusal of the training comes back
 * as its French message (made for the owner or for Murphy, never holding what the owner wrote),
 * with its HTTP status; a failure of the base throws a plain error with a fixed message, its cause
 * left out — it may quote health data.
 */
export function trainingAttempt<T>(
  fn: () => T,
): { ok: true; value: T } | { ok: false; message: string; status: number } {
  try {
    return { ok: true, value: guarded(fn) };
  } catch (error) {
    if (error instanceof AppError) {
      return { ok: false, message: error.message, status: error.statusCode };
    }
    throw error;
  }
}

/**
 * The result of a tool that runs at once, as a promise: whatever `fn` throws rejects it, rather
 * than escaping the call.
 */
export function settled<T>(fn: () => T): Promise<T> {
  return new Promise((resolve) => {
    resolve(fn());
  });
}

/** Thrown inside a transaction to undo it: a write tried, then rolled back. */
const ROLLBACK = Symbol('rollback');

/**
 * Tries a write of the training in a transaction that is always rolled back: what it would give,
 * or its refusal (French) when the training would not take it now; a failure of the base throws,
 * with a fixed message. What a card proposes is checked this way against the base as it stands,
 * with the very code that writes it on confirmation.
 */
function trainingTrial<T>(
  db: Db,
  write: () => T,
): { ok: true; value: T } | { ok: false; message: string } {
  let value: { written: T } | undefined;
  const attempt = trainingAttempt(() => {
    try {
      db.transaction(() => {
        value = { written: write() };
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- a marker, never an error.
        throw ROLLBACK;
      });
    } catch (error) {
      if (error !== ROLLBACK) throw error;
    }
  });
  if (!attempt.ok) return { ok: false, message: attempt.message };
  if (value === undefined) throw new Error('The trial wrote nothing.');
  return { ok: true, value: value.written };
}

/** A day `YYYY-MM-DD` as a card reads it: « lun. 14 déc. ». */
export function frenchDay(day: string): string {
  return new Intl.DateTimeFormat('fr-FR', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`));
}

/** A day `YYYY-MM-DD` with its year: « sam. 12 juin 2027 ». */
export function frenchFullDay(day: string): string {
  return new Intl.DateTimeFormat('fr-FR', {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`));
}

/** An hour `HH:mm` as a card reads it: « 18 h 30 », « 7 h ». */
export function frenchTime(time: string): string {
  const [hours = '0', minutes = '00'] = time.split(':');
  const hour = `${String(Number(hours))} h`;
  return minutes === '00' ? hour : `${hour} ${minutes}`;
}

const numbers = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });

/** A number as a card reads it: « 16,5 ». */
export function frenchNumber(value: number): string {
  return numbers.format(value);
}

/** A load as a card reads it: « 16,5 kg », or « sans charge ». */
export function kg(load: number | null): string {
  return load === null ? 'sans charge' : `${frenchNumber(load)} kg`;
}

/** The volume of an exercise as a card reads it: « 3 × 10 », « 3 × 45 s ». */
export function volume(exercise: {
  sets: number;
  reps: number | null;
  durationSeconds: number | null;
}): string {
  const each =
    exercise.reps === null ? `${String(exercise.durationSeconds ?? 0)} s` : String(exercise.reps);
  return `${String(exercise.sets)} × ${each}`;
}

/** A day and its hour when it has one: « lun. 14 déc., 18 h 30 ». */
export function frenchWhen(day: string, time: string | null): string {
  return time === null ? frenchDay(day) : `${frenchDay(day)}, ${frenchTime(time)}`;
}

/** The weeks of a phase: « semaine 1 », « semaines 1 à 3 ». */
export const phaseWeeks = (phase: { startWeek: number; endWeek: number }) =>
  phase.startWeek === phase.endWeek
    ? `semaine ${String(phase.startWeek)}`
    : `semaines ${String(phase.startWeek)} à ${String(phase.endWeek)}`;

/** The session a card points at, as it stands. */
export function cardSession(session: TrainingSessionDetail) {
  return {
    id: session.id,
    weekNumber: session.weekNumber,
    type: session.type,
    title: session.title,
    day: session.day,
    time: session.time,
  };
}

/**
 * The refusal of a proposal the training would not take now: its French message, for the owner
 * as for the model (made for both, never holding what the owner wrote).
 */
export function trainingProposalRefusal(message: string): ProposalRefusal {
  return new ProposalRefusal(`Not proposed: ${message} Nothing was done.`, message);
}

/**
 * What the write would give, tried then rolled back (`trainingTrial`); throws the refusal when the
 * training would not take it now.
 */
export function requireWritable<T>(db: Db, write: () => T): T {
  const trial = trainingTrial(db, write);
  if (!trial.ok) throw trainingProposalRefusal(trial.message);
  return trial.value;
}

/**
 * A confirmed write of the training, as the tool gives it back: done, with `label`; refused, with
 * its French message and the reason the action failed — `gone` when what it acts on is no longer
 * there (404), `changed` otherwise (a state or a cap that moved since the card). A failure of the
 * base throws, with a fixed message: the action fails without a reason.
 */
export function trainingWrite(label: string, write: () => unknown): ToolResult {
  const attempt = trainingAttempt(write);
  if (attempt.ok) return { ok: true, value: { label } };
  const failure: ActionFailure = attempt.status === 404 ? 'gone' : 'changed';
  return { ok: false, error: `Not done: ${attempt.message} Nothing was written.`, failure };
}

/** The refusal of a run without its action, a bug of the caller. */
export const NO_ACTION: ToolResult = Object.freeze({
  ok: false,
  error: 'Not carried out: no action to carry out.',
});

/**
 * Carries a confirmed card of the training out, once: the action's id, its idempotence key, is
 * noted (`markCardWritten`) in the same transaction as the write. Confirmed again — the server
 * stopped before the action was finished, then « Revoir » — a card already written answers done
 * with `label`, writing nothing; one whose write failed is carried out anew. A failure of the base
 * throws, with a fixed message, and rolls everything back.
 */
export function carryCardOut(
  db: Db,
  actionId: string | undefined,
  label: string,
  carry: () => ToolResult,
): Promise<ToolResult> {
  return settled(() => {
    if (actionId === undefined) return NO_ACTION;
    return guarded(() =>
      db.transaction((): ToolResult => {
        if (db.training.cardWritten(actionId)) return { ok: true, value: { label } };
        const result = carry();
        if (result.ok) db.training.markCardWritten(actionId);
        return result;
      }),
    );
  });
}

/** The refusal of a confirmed write whose target changed since the card. */
export function changedSince(): ToolResult {
  return {
    ok: false,
    error:
      'Not done: what the card showed changed since it was proposed. Nothing was written. ' +
      'Read the training again, and propose it anew if it still makes sense.',
    failure: 'changed',
  };
}

/** The refusal of a confirmed write whose target is gone. */
export function goneSince(): ToolResult {
  return {
    ok: false,
    error: 'Not done: what the card acted on is no longer there. Nothing was written.',
    failure: 'gone',
  };
}

/**
 * Builds a card of the training: its refusals (`ProposalRefusal`, `ProposalGone`) go through as
 * they are; any other failure through `guarded` — a failure of the base becomes a plain error with
 * a fixed message, its cause left out.
 */
export function guardedProposal<T>(build: () => T): T {
  try {
    return build();
  } catch (error) {
    if (error instanceof ProposalRefusal || error instanceof ProposalGone) throw error;
    return guarded(() => {
      throw error;
    });
  }
}

/** Whether the catalog still holds every entry named (`exerciseId`, `null` for a free one). */
export function catalogHolds(db: Db, exerciseIds: readonly (string | null)[]): boolean {
  return exerciseIds.every((id) => id === null || db.exercises.get(id) !== undefined);
}

/** The sign of a change as the detail of a card writes it, beside its text. */
export const TONES: Record<TrainingChange['tone'], string> = { up: '+', down: '−', same: '=' };

const UNKNOWN_EXERCISE =
  "Un exercice n'est pas dans le catalogue : cherche-le avec exercise_search, ou prévois-le " +
  'libre (exerciseId null).';

/** Refuses a card naming an exercise the catalog does not hold (`exerciseId` not `null`). */
export function requireCatalogEntries(db: Db, exerciseIds: readonly (string | null)[]): void {
  if (!catalogHolds(db, exerciseIds)) throw trainingProposalRefusal(UNKNOWN_EXERCISE);
}

/** An exercise a card names: its entry of the catalog (absent or `null`: kept, or free). */
interface NamedExercise {
  exerciseId?: string | null | undefined;
  name?: string | undefined;
}

const UNDRAWN_EXERCISE_FOR_OWNER =
  "Un exercice choisi n'a pas de dessin : Murphy doit en choisir une variante avec dessins.";

/** The refusal of exercises without drawings, for the model: which ones, and what to do. */
function undrawnRefusal(names: readonly string[]): ProposalRefusal {
  return new ProposalRefusal(
    `Not proposed: exercises of the catalog without drawings: ${names.join(', ')}. The owner ` +
      'does not know the exercises: plan only entries with their drawings (hasImages true in ' +
      'exercise_search). Search a variant with drawings with exercise_search (the same movement, ' +
      'another grip, angle or equipment) and propose again with it. Only when no entry with ' +
      'drawings fits at all, plan it free (exerciseId null) with a clear name. Nothing was done.',
    UNDRAWN_EXERCISE_FOR_OWNER,
  );
}

/**
 * Refuses a card choosing an exercise of the catalog without its drawings: the owner does not
 * know the exercises, a sheet without them shows nothing of the movement (#394). Whatever the
 * source of the entry, only its drawings count. `kept` — the entries the card's target already
 * plans — pass: what was planned before stays as it is. A free exercise (`exerciseId` `null`)
 * passes too, the way out when no variant with drawings fits; an entry the catalog lacks is left
 * to `requireCatalogEntries`.
 */
export function requireDrawnEntries(
  db: Db,
  exercises: readonly NamedExercise[],
  kept: ReadonlySet<string> = new Set(),
): void {
  const undrawn = exercises.flatMap((exercise) => {
    const { exerciseId } = exercise;
    if (exerciseId == null || kept.has(exerciseId)) return [];
    const entry = db.exercises.get(exerciseId);
    // An entry the catalog lacks has no `images`: `requireCatalogEntries` refuses it.
    if (entry?.images !== null) return [];
    return [`« ${exercise.name ?? entry.name} » (${exerciseId})`];
  });
  if (undrawn.length > 0) throw undrawnRefusal(undrawn);
}
