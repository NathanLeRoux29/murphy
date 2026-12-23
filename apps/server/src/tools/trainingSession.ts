import {
  addDays,
  DAYS_IN_A_WEEK,
  calendarDaySchema,
  isTrainingRunType,
  MAX_EXERCISES_PER_SESSION,
  MAX_SETS_PER_EXERCISE,
  MAX_TRAINING_CARD_CHANGES,
  MAX_TRAINING_CHANGE_LENGTH,
  MAX_TRAINING_PAINS,
  postponedDay,
  timeOfDaySchema,
  trainingDifficultySchema,
  trainingFormSchema,
  trainingNoteSchema,
  trainingPainIntensitySchema,
  trainingRunLogRequestSchema,
  trainingSetDoneSchema,
  type TrainingChange,
  type TrainingForm,
  type TrainingRunDone,
  type TrainingSessionDetail,
  type TrainingSessionExercise,
  type TrainingSetDone,
} from '@murphy/shared';
import { z } from 'zod';

import type { Db } from '../db/client.js';
import { trainingSessionAdjustSchema } from '../db/training.js';
import {
  NOT_A_RUN,
  PAIN_NOT_FOUND,
  PROGRAM_ARCHIVED,
  SESSION_EXERCISE_NOT_FOUND,
  SESSION_SKIPPED,
} from '../db/trainingError.js';
import { shortened } from '../text.js';
import { absentIfBlank } from './blankArgument.js';
import { ProposalGone, ProposalRefusal } from './proposeAction.js';
import type { ToolContext, ToolResult } from './registry.js';
import type { ToolDefinition } from './registry.js';
import {
  carryCardOut,
  frenchNumber,
  kg,
  volume,
  catalogHolds,
  TONES,
  NO_ACTION,
  cardSession,
  changedSince,
  frenchDay,
  frenchWhen,
  goneSince,
  guardedProposal,
  requireCatalogEntries,
  requireDrawnEntries,
  requireWritable,
  trainingProposalRefusal,
  trainingWrite,
} from './trainingCommon.js';

/** The tools' names, as the model calls them. */
export const TRAINING_SESSION_CHANGE_TOOL_NAME = 'training_session_change';
export const TRAINING_LOG_TOOL_NAME = 'training_log';

/** The key the server arguments live under: the model never sends it. */
const TARGET_KEY = 'target';

/** The days of a week of a program. */

// For the model, which tells the owner: fixed, without anything the owner wrote.
const SESSION_UNKNOWN =
  'Not proposed: no session of that id. Read the week with training_read, and use the id it ' +
  'gives.';
const SESSION_UNKNOWN_FOR_OWNER = 'Séance introuvable.';

const ADJUST_NOTHING = "Cet ajustement ne change rien à la séance : rien n'est proposé.";
const ADJUST_EMPTY =
  'Un ajustement donne la durée (plannedMinutes), des exercices (exercises) ou les blocs de ' +
  'course (runBlocks).';
const MOVE_WITHOUT_DAY = 'A move needs its day (day, YYYY-MM-DD).';
const MOVE_IN_PLACE = 'La séance est déjà ce jour-là, à cette heure-là : rien à déplacer.';
const SESSION_LOGGED = 'Cette séance est déjà faite : elle est déjà enregistrée.';
const LOG_UNFINISHED =
  'Rien ne termine la séance : donne son ressenti (feedback : difficulté et forme) ou sa sortie ' +
  'notée (run).';
const LOG_PAINS_ALONE =
  'Les douleurs pendant la séance et la note vont avec le ressenti (feedback) : donne-le aussi.';
const LOG_SAME_EXERCISE_TWICE = 'Le même exercice deux fois : regroupe ses séries.';
const SAME_PAIN_TWICE = 'La même douleur deux fois.';

const FORMS: Record<TrainingForm, string> = {
  tired: 'fatigué',
  normal: 'normale',
  fresh: 'en forme',
};

/** A length of time in seconds as a card reads it: « 45 s », « 12 min », « 1 h 05 ». */
function duration(seconds: number): string {
  if (seconds < 60) return `${String(seconds)} s`;
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${String(minutes)} min`;
  return rest === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(rest).padStart(2, '0')}`;
}

/** The session a card acts on, or the proposal is gone. */
function sessionOf(db: Db, sessionId: string): TrainingSessionDetail {
  const session = db.training.getSession(sessionId);
  if (session === undefined) throw new ProposalGone(SESSION_UNKNOWN, SESSION_UNKNOWN_FOR_OWNER);
  return session;
}

/** Refuses a session of an archived program: its sessions no longer change. */
function requireActiveProgram(db: Db, session: TrainingSessionDetail): void {
  if (db.training.getProgram(session.programId)?.status !== 'active') {
    throw trainingProposalRefusal(PROGRAM_ARCHIVED);
  }
}

/** The version of the session the card showed: frozen, checked on confirmation. */
const targetSchema = z.object({ updatedAt: z.iso.datetime() });

/** The server arguments of a tool on one session: its version at the proposal. */
const sessionTarget = {
  key: TARGET_KEY,
  collect: ({ db }: ToolContext, modelArgs: unknown) =>
    guardedProposal(() => {
      const { sessionId } = modelArgs as { sessionId: string };
      return { updatedAt: sessionOf(db, sessionId).updatedAt };
    }),
};

/**
 * The day a session is postponed to: the same day of the week, in the week after; `undefined`
 * when its program cannot be read, whose weeks are then never guessed.
 */
function postponedTo(db: Db, session: TrainingSessionDetail): string | undefined {
  const program = db.training.getProgram(session.programId);
  return program === undefined
    ? undefined
    : postponedDay(program.startDay, session.weekNumber, session.day);
}

/** `postponedTo` at the proposal: without its program, the session is gone for the card. */
function requirePostponedTo(db: Db, session: TrainingSessionDetail): string {
  const day = postponedTo(db, session);
  if (day === undefined) throw new ProposalGone(SESSION_UNKNOWN, SESSION_UNKNOWN_FOR_OWNER);
  return day;
}

/**
 * The version of the session a change card showed and, for a postponement, the day it named. A
 * card of before the weeks from Monday to Sunday (#469) froze no day: it named the same day, 7
 * days later.
 */
const changeTargetSchema = targetSchema.extend({ postponedTo: calendarDaySchema.optional() });

/** The server arguments of `training_session_change`: the version, and the day of a postponement. */
const changeTarget = {
  key: TARGET_KEY,
  collect: ({ db }: ToolContext, modelArgs: unknown) =>
    guardedProposal(() => {
      const { sessionId, action } = modelArgs as { sessionId: string; action?: string };
      const session = sessionOf(db, sessionId);
      return {
        updatedAt: session.updatedAt,
        ...(action === 'postpone' ? { postponedTo: requirePostponedTo(db, session) } : {}),
      };
    }),
};

/**
 * The session as the card showed it, or why the confirmation stops: gone, or changed since (any
 * write of the session moves its version: a move, a feeling, an adjustment).
 */
function frozenSession(
  db: Db,
  sessionId: string,
  target: { updatedAt: string } | undefined,
): TrainingSessionDetail | ToolResult {
  if (target === undefined) return NO_ACTION;
  const session = db.training.getSession(sessionId);
  if (session === undefined) return goneSince();
  if (session.updatedAt !== target.updatedAt) return changedSince();
  return session;
}

const adjustShape = trainingSessionAdjustSchema.shape;

const changeParameters = z.object({
  target: changeTargetSchema.optional(),
  sessionId: z.uuid().describe('The id of the session, as training_read gave it.'),
  action: z
    .enum(['adjust', 'move', 'postpone', 'skip'])
    .describe(
      'adjust: its length, the load, sets, repetitions, duration or rest of some exercises, an ' +
        'exercise replaced, the blocks of a run; move: to another day of its week, and hour; ' +
        'postpone: to the same day of the week after; skip.',
    ),
  day: z
    .preprocess(absentIfBlank, calendarDaySchema.nullish())
    .describe('move: the new day, YYYY-MM-DD, within the week of the session.'),
  time: z
    .preprocess(absentIfBlank, timeOfDaySchema.nullish())
    .describe('move: the new hour HH:mm; absent keeps the hour of the session, null removes it.'),
  plannedMinutes: adjustShape.plannedMinutes
    .nullish()
    .describe('adjust: the new length of the session, in minutes.'),
  exercises: adjustShape.exercises
    .nullish()
    .describe(
      'adjust: the exercises changed, each by its id in the session (exercises[].id of ' +
        'training_read), with only the fields that change; a new exerciseId and name replace it.',
    ),
  runBlocks: adjustShape.runBlocks
    .nullish()
    .describe('adjust: every block of the run, as it should stand (a run or a trail only).'),
});

type ChangeArgs = z.output<typeof changeParameters>;

/**
 * The adjustment the store takes, from the arguments: what is given only. An exercise of the
 * catalog, given or kept, is named as the catalog names it: the card never shows one exercise
 * while the session gets another.
 */
function adjustmentOf(db: Db, args: ChangeArgs) {
  const current = db.training.getSession(args.sessionId)?.exercises ?? [];
  const exercises = args.exercises?.map((exercise) => {
    if (exercise.exerciseId === undefined && exercise.name === undefined) return exercise;
    const exerciseId =
      exercise.exerciseId === undefined
        ? current.find((candidate) => candidate.id === exercise.id)?.exerciseId
        : exercise.exerciseId;
    const entry = exerciseId == null ? undefined : db.exercises.get(exerciseId);
    return entry === undefined ? exercise : { ...exercise, name: entry.name };
  });
  return {
    ...(args.plannedMinutes == null ? {} : { plannedMinutes: args.plannedMinutes }),
    ...(exercises == null ? {} : { exercises }),
    ...(args.runBlocks == null ? {} : { runBlocks: args.runBlocks }),
  };
}

/** The tone of a change of a number: more is up, less is down. */
const toneOf = (before: number, after: number): TrainingChange['tone'] =>
  after > before ? 'up' : after < before ? 'down' : 'same';

/** The lines of an exercise adjusted, in order: replaced, volume, load, rest, tip. */
function exerciseChanges(
  before: TrainingSessionExercise,
  after: TrainingSessionExercise,
): TrainingChange[] {
  const lines: TrainingChange[] = [];
  if (after.exerciseId !== before.exerciseId || after.name !== before.name) {
    lines.push({ tone: 'same', text: `${before.name} → ${after.name}` });
  }
  const name = after.name;
  if (volume(before) !== volume(after)) {
    const sameKind = (before.reps === null) === (after.reps === null);
    const amount = (exercise: TrainingSessionExercise) =>
      exercise.sets * (exercise.reps ?? exercise.durationSeconds ?? 0);
    lines.push({
      tone: sameKind ? toneOf(amount(before), amount(after)) : 'same',
      text: `${name} : ${volume(before)} → ${volume(after)}`,
    });
  }
  if (after.loadKg !== before.loadKg) {
    lines.push({
      tone: toneOf(before.loadKg ?? 0, after.loadKg ?? 0),
      text: `${name} : ${kg(before.loadKg)} → ${kg(after.loadKg)}`,
    });
  }
  if (after.restSeconds !== before.restSeconds) {
    lines.push({
      tone: 'same',
      text: `${name} : repos ${String(before.restSeconds)} s → ${String(after.restSeconds)} s`,
    });
  }
  if (after.painTip !== before.painTip)
    lines.push({ tone: 'same', text: `${name} : conseil revu` });
  return lines;
}

/** What changes between a session and the same once adjusted, as the card lists it. */
function adjustChanges(
  before: TrainingSessionDetail,
  after: TrainingSessionDetail,
): TrainingChange[] {
  const lines: TrainingChange[] = [];
  if (after.plannedMinutes !== before.plannedMinutes) {
    lines.push({
      tone: toneOf(before.plannedMinutes, after.plannedMinutes),
      text: `Durée : ${String(before.plannedMinutes)} min → ${String(after.plannedMinutes)} min`,
    });
  }
  for (const exercise of before.exercises) {
    const adjusted = after.exercises.find((candidate) => candidate.id === exercise.id);
    if (adjusted !== undefined) lines.push(...exerciseChanges(exercise, adjusted));
  }
  if (JSON.stringify(after.runBlocks) !== JSON.stringify(before.runBlocks)) {
    const count = after.runBlocks.length;
    lines.push({
      tone: 'same',
      text: `Blocs de course revus (${String(count)} bloc${count > 1 ? 's' : ''})`,
    });
  }
  const shown = lines.map((line) => ({
    tone: line.tone,
    text: shortened(line.text, MAX_TRAINING_CHANGE_LENGTH),
  }));
  if (shown.length <= MAX_TRAINING_CARD_CHANGES) return shown;
  const kept = shown.slice(0, MAX_TRAINING_CARD_CHANGES - 1);
  const more = shown.length - kept.length;
  return [...kept, { tone: 'same', text: `Et ${String(more)} autres changements` }];
}

/**
 * The session once adjusted, as the store would leave it: the write tried, read, then rolled
 * back. Its refusal is the proposal's.
 */
function adjustedPreview(db: Db, args: ChangeArgs): TrainingSessionDetail {
  return requireWritable(db, () =>
    db.training.adjustSession(args.sessionId, adjustmentOf(db, args)),
  );
}

/** The card of a change of a session, after its checks against the base. */
function changeProposal(db: Db, args: ChangeArgs) {
  const session = sessionOf(db, args.sessionId);
  requireActiveProgram(db, session);
  const heading = `${session.title} · ${frenchWhen(session.day, session.time)}`;
  const calendarFollows = session.calendarEventId !== null;
  const calendarLine = calendarFollows ? ['Son événement dans l’agenda suivra.'] : [];
  switch (args.action) {
    case 'adjust': {
      const adjustment = adjustmentOf(db, args);
      if (Object.keys(adjustment).length === 0) throw trainingProposalRefusal(ADJUST_EMPTY);
      requireCatalogEntries(
        db,
        (args.exercises ?? []).map((exercise) => exercise.exerciseId ?? null),
      );
      // An exercise the session already plans stays: only one chosen anew needs its drawings.
      requireDrawnEntries(
        db,
        args.exercises ?? [],
        new Set(session.exercises.flatMap((exercise) => exercise.exerciseId ?? [])),
      );
      const changes = adjustChanges(session, adjustedPreview(db, args));
      if (changes.length === 0) throw trainingProposalRefusal(ADJUST_NOTHING);
      return {
        title: 'Ajuster une séance',
        detail: [
          heading,
          ...changes.map((change) => `${TONES[change.tone]} ${change.text}`),
          'Les séries déjà notées restent.',
        ].join('\n'),
        training: { kind: 'session_adjust' as const, session: cardSession(session), changes },
      };
    }
    case 'move': {
      if (args.day == null)
        throw new ProposalRefusal(`Not proposed: ${MOVE_WITHOUT_DAY}`, MOVE_WITHOUT_DAY);
      const to = { day: args.day, time: args.time === undefined ? session.time : args.time };
      if (to.day === session.day && to.time === session.time) {
        throw trainingProposalRefusal(MOVE_IN_PLACE);
      }
      requireWritable(db, () =>
        db.training.reschedule(session.id, { action: 'move', day: to.day, time: to.time }),
      );
      return {
        title: 'Déplacer une séance',
        detail: [
          `${session.title} : ${frenchWhen(session.day, session.time)} → ${frenchWhen(to.day, to.time)}`,
          ...calendarLine,
        ].join('\n'),
        training: {
          kind: 'session_move' as const,
          session: cardSession(session),
          to,
          calendarFollows,
        },
      };
    }
    case 'postpone': {
      requireWritable(db, () => db.training.reschedule(session.id, { action: 'postpone' }));
      const to = { weekNumber: session.weekNumber + 1, day: requirePostponedTo(db, session) };
      return {
        title: 'Déplacer une séance',
        detail: [
          heading,
          `Reportée à la semaine ${String(to.weekNumber)} : ${frenchWhen(to.day, session.time)}`,
          ...calendarLine,
        ].join('\n'),
        training: {
          kind: 'session_postpone' as const,
          session: cardSession(session),
          to,
          calendarFollows,
        },
      };
    }
    case 'skip':
      requireWritable(db, () => db.training.reschedule(session.id, { action: 'skip' }));
      return {
        title: 'Déplacer une séance',
        detail: [heading, 'Sautée : elle ne sera pas faite cette semaine.', ...calendarLine].join(
          '\n',
        ),
        training: { kind: 'session_skip' as const, session: cardSession(session), calendarFollows },
      };
  }
}

const CHANGE_LABELS = {
  adjust: 'Séance ajustée',
  move: 'Séance déplacée',
  postpone: 'Séance reportée',
  skip: 'Séance sautée',
} as const;

/**
 * The tool that proposes to change a session to come: adjust it (load, volume, an exercise
 * replaced, the blocks of a run), move it within its week, postpone it to the week after, or skip
 * it. A `write` tool: the card « Ajuster une séance » or « Déplacer une séance » shows it, its
 * changes written by the server from the session as it stands; confirmed, the session — the very
 * version the card showed — changes.
 */
export function createTrainingSessionChangeTool(): ToolDefinition<typeof changeParameters> {
  return {
    name: TRAINING_SESSION_CHANGE_TOOL_NAME,
    description:
      'Propose to change one session to come of the active program: adjust it (its length, the ' +
      'load, sets, repetitions, duration or rest of some exercises, an exercise replaced by ' +
      'another, the blocks of a run), move it to another day of its week and hour, postpone it ' +
      'to the same day of the week after, or skip it. Name the session and its exercises by the ' +
      'ids training_read gave. Nothing is written: the owner reads it on a card and confirms. ' +
      'Never say it is done.',
    parameters: changeParameters,
    kind: 'write',
    labels: [],
    serverArgs: changeTarget,
    proposal: (rawArgs, { db }) => guardedProposal(() => changeProposal(db, rawArgs as ChangeArgs)),
    execute: (args, { db, actionId }) =>
      carryCardOut(db, actionId, CHANGE_LABELS[args.action], () => {
        const session = frozenSession(db, args.sessionId, args.target);
        if ('ok' in session) return session;
        const exerciseIds = (args.exercises ?? []).map((exercise) => exercise.exerciseId ?? null);
        if (!catalogHolds(db, exerciseIds)) return changedSince();
        // The day the card named, which the weeks from Monday to Sunday may have changed since.
        if (args.action === 'postpone') {
          const day = postponedTo(db, session);
          if (day === undefined) return goneSince();
          if ((args.target?.postponedTo ?? addDays(session.day, DAYS_IN_A_WEEK)) !== day) {
            return changedSince();
          }
        }
        return trainingWrite(CHANGE_LABELS[args.action], () => {
          switch (args.action) {
            case 'adjust':
              return db.training.adjustSession(session.id, adjustmentOf(db, args));
            case 'move':
              return db.training.reschedule(session.id, {
                action: 'move',
                day: args.day ?? session.day,
                ...(args.time === undefined ? {} : { time: args.time }),
              });
            case 'postpone':
            case 'skip':
              return db.training.reschedule(session.id, { action: args.action });
          }
        });
      }),
  };
}

const LOG_LABEL = 'Séance enregistrée';

const logParameters = z.object({
  target: targetSchema.optional(),
  sessionId: z.uuid().describe('The id of the session told, as training_read gave it.'),
  exercises: z
    .array(
      z.object({
        sessionExerciseId: z.uuid().describe('exercises[].id of the session in training_read.'),
        sets: z.array(trainingSetDoneSchema).min(1).max(MAX_SETS_PER_EXERCISE),
      }),
    )
    .max(MAX_EXERCISES_PER_SESSION)
    .nullish()
    .describe('The sets done of each exercise, in order, as many as the exercise plans at most.'),
  run: trainingRunLogRequestSchema
    .nullish()
    .describe('The run noted, for a run or a trail: its duration, the rest when told.'),
  feedback: z
    .object({ difficulty: trainingDifficultySchema, form: trainingFormSchema })
    .nullish()
    .describe('The feeling: the difficulty from 1 to 10, the form before (tired, normal, fresh).'),
  pains: z
    .array(z.object({ painId: z.uuid(), value: trainingPainIntensitySchema }))
    .max(MAX_TRAINING_PAINS)
    .nullish()
    .describe('The pains followed felt during the session, from 0 to 10, with the feeling.'),
  note: trainingNoteSchema
    .nullish()
    .describe('A word of the owner on the session, with the feeling.'),
});

type LogArgs = z.output<typeof logParameters>;

/** Why the arguments of a session told cannot make a card; `undefined` when they can. */
function logRuleBroken(args: LogArgs): string | undefined {
  if (args.feedback == null && args.run == null) return LOG_UNFINISHED;
  if (args.feedback == null && ((args.pains ?? []).length > 0 || args.note != null)) {
    return LOG_PAINS_ALONE;
  }
  const exercises = (args.exercises ?? []).map((exercise) => exercise.sessionExerciseId);
  if (new Set(exercises).size !== exercises.length) return LOG_SAME_EXERCISE_TWICE;
  const pains = (args.pains ?? []).map((pain) => pain.painId);
  if (new Set(pains).size !== pains.length) return SAME_PAIN_TWICE;
  return undefined;
}

/** Writes the session told: its sets, its run, its feeling and pains during, together. */
function writeLog(db: Db, args: LogArgs): void {
  db.transaction(() => {
    for (const exercise of args.exercises ?? []) {
      exercise.sets.forEach((set, index) => {
        db.training.logSet(args.sessionId, {
          sessionExerciseId: exercise.sessionExerciseId,
          setNumber: index + 1,
          ...set,
        });
      });
    }
    if (args.run != null) db.training.logRun(args.sessionId, args.run);
    if (args.feedback != null) {
      db.training.giveFeedback(args.sessionId, {
        ...args.feedback,
        note: args.note ?? null,
        pains: args.pains ?? [],
      });
    }
  });
}

/** A set done as a card reads it: « 10 × 16 kg », « 10 », « 45 s ». */
function setText(set: TrainingSetDone): string {
  const measure = set.reps === null ? duration(set.durationSeconds ?? 0) : String(set.reps);
  return set.loadKg === null ? measure : `${measure} × ${kg(set.loadKg)}`;
}

/** A run as a card reads it: « 6,5 km en 45 min · D+ 80 m ». */
function runText(ran: TrainingRunDone): string {
  const distance =
    ran.distanceMeters === null ? '' : `${frenchNumber(ran.distanceMeters / 1_000)} km en `;
  const parts = [`${distance}${duration(ran.durationSeconds)}`];
  if (ran.elevationGainMeters !== null) parts.push(`D+ ${String(ran.elevationGainMeters)} m`);
  if (ran.intervalsDone !== null) parts.push(`${String(ran.intervalsDone)} fractions tenues`);
  return parts.join(' · ');
}

/** The card of a session told, after its checks against the base. */
function logProposal(db: Db, args: LogArgs) {
  const session = sessionOf(db, args.sessionId);
  const broken = logRuleBroken(args);
  if (broken !== undefined) throw trainingProposalRefusal(broken);
  requireActiveProgram(db, session);
  if (session.status === 'done') throw trainingProposalRefusal(SESSION_LOGGED);
  if (session.status === 'skipped') throw trainingProposalRefusal(SESSION_SKIPPED);
  if (args.run != null && !isTrainingRunType(session.type)) {
    throw trainingProposalRefusal(NOT_A_RUN);
  }
  const exercises = (args.exercises ?? []).map((told) => {
    const planned = session.exercises.find((exercise) => exercise.id === told.sessionExerciseId);
    if (planned === undefined) throw trainingProposalRefusal(SESSION_EXERCISE_NOT_FOUND);
    return { name: planned.name, sets: told.sets };
  });
  const pains = (args.pains ?? []).map((felt) => {
    const pain = db.training.getPain(felt.painId);
    if (pain === undefined) throw trainingProposalRefusal(PAIN_NOT_FOUND);
    return { zone: pain.zone, value: felt.value };
  });
  requireWritable(db, () => {
    writeLog(db, args);
  });
  const feedback = args.feedback ?? null;
  const note = args.note ?? null;
  return {
    title: 'Enregistrer la séance',
    detail: [
      `${session.title} · ${frenchWhen(session.day, session.time)}`,
      ...exercises.map((exercise) => `${exercise.name} : ${exercise.sets.map(setText).join(', ')}`),
      ...(args.run == null ? [] : [`Sortie : ${runText(args.run)}`]),
      ...(feedback === null
        ? []
        : [`Difficulté ${String(feedback.difficulty)}/10 · forme ${FORMS[feedback.form]}`]),
      ...pains.map((pain) => `${pain.zone} pendant la séance : ${String(pain.value)}/10`),
      ...(note === null ? [] : [`Note : ${note}`]),
      `La séance du ${frenchDay(session.day)} passera en « faite ».`,
    ].join('\n'),
    training: {
      kind: 'session_log' as const,
      session: cardSession(session),
      exercises,
      run: args.run ?? null,
      feedback,
      pains,
      note,
    },
  };
}

/**
 * The tool that records a session the owner told Murphy about: its sets, its run, its feeling
 * and the pains during it. A `write` tool: the card « Enregistrer la séance » shows it;
 * confirmed, it is written at once — the session, still the version the card showed, is done.
 */
export function createTrainingLogTool(): ToolDefinition<typeof logParameters> {
  return {
    name: TRAINING_LOG_TOOL_NAME,
    description:
      'Propose to record a session the owner told you about: the sets done of its exercises, ' +
      'the run noted for a run or a trail, the feeling (difficulty from 1 to 10 and form before), ' +
      'the pains followed felt during it (0 to 10) and a word. The feeling or the run ends the ' +
      'session: one of them is needed; the pains and the word go with the feeling. Name the ' +
      'session, its exercises and the pains by the ids training_read gave. Nothing is written: ' +
      'the owner reads it on a card and records it. Never say it is done.',
    parameters: logParameters,
    kind: 'write',
    labels: [],
    serverArgs: sessionTarget,
    proposal: (rawArgs, { db }) => guardedProposal(() => logProposal(db, rawArgs as LogArgs)),
    execute: (args, { db, actionId }) =>
      carryCardOut(db, actionId, LOG_LABEL, () => {
        const session = frozenSession(db, args.sessionId, args.target);
        if ('ok' in session) return session;
        const broken = logRuleBroken(args);
        if (broken !== undefined) return { ok: false, error: `Not done: ${broken}` };
        if (
          session.status !== 'planned' ||
          db.training.getProgram(session.programId)?.status !== 'active'
        ) {
          return changedSince();
        }
        return trainingWrite(LOG_LABEL, () => {
          writeLog(db, args);
        });
      }),
  };
}
