import {
  listNameKey,
  MAX_TRAINING_CHANGE_LENGTH,
  programWeekDays,
  calendarDaySchema,
  MAX_SESSIONS_PER_WEEK,
  MAX_SESSIONS_READ_PER_WEEK,
  MAX_TRAINING_CARD_CHANGES,
  MAX_TRAINING_PAINS,
  MAX_TRAINING_PHASES,
  MAX_TRAINING_PHASE_FOCUS_LENGTH,
  trainingChangeSchema,
  trainingGoalSchema,
  trainingPainZoneSchema,
  trainingNewPhaseSchema,
  trainingPlannedSessionSchema,
  trainingProfileRequestSchema,
  trainingTitleSchema,
  trainingWeekNumberSchema,
  type TrainingLevel,
  type TrainingPlannedExercise,
  type TrainingPlannedSession,
  type TrainingRunBlock,
  type TrainingSessionExercise,
  type TrainingSessionDetail,
} from '@murphy/shared';
import { z } from 'zod';

import type { Db } from '../db/client.js';
import { shortened } from '../text.js';
import { frenchDaySpan, SESSION_IN_PAST, WEEK_NOT_FOUND } from '../db/trainingError.js';
import { ProposalGone } from './proposeAction.js';
import type { ToolDefinition } from './registry.js';
import {
  cardSession,
  kg,
  volume,
  carryCardOut,
  catalogHolds,
  TONES,
  frenchDay,
  frenchFullDay,
  frenchTime,
  frenchWhen,
  guardedProposal,
  NO_ACTION,
  changedSince,
  goneSince,
  requireCatalogEntries,
  requireDrawnEntries,
  requireWritable,
  trainingProposalRefusal,
  trainingToday,
  trainingWrite,
} from './trainingCommon.js';

/** The tools' names, as the model calls them. */
export const TRAINING_PROGRAM_TOOL_NAME = 'training_program_propose';
export const TRAINING_WEEK_TOOL_NAME = 'training_week_propose';

const FIRST_WEEK_PAST =
  'La première semaine du programme est déjà passée : fais-le commencer cette semaine ou plus tard.';
const PROGRAM_CREATED = 'Programme créé';
const WEEK_PAST = 'Cette semaine est déjà passée : propose la suivante.';
const POSTPONED_AND_KEPT =
  'Une séance ne peut pas être à la fois reportée et prévue de nouveau le même jour : retire-la ' +
  'des séances prévues ou des séances à reporter.';
const WEEK_UNCHANGED =
  'Cette semaine ne change rien : dis ce qui change, ou ce qui est reporté ou retiré.';

const NO_PROGRAM_FOR_OWNER = "Aucun programme d'entraînement actif.";
// For the model, which tells the owner: fixed.
const NO_PROGRAM =
  'Not proposed: no active program. Build one with the owner first, then propose it with ' +
  'training_program_propose.';

const LEVELS: Record<TrainingLevel, string> = {
  beginner: 'débutant',
  intermediate: 'intermédiaire',
  advanced: 'confirmé',
};

const WEEKDAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];

/** The catalog ids the sessions name. */
const catalogIds = (sessions: readonly TrainingPlannedSession[]) =>
  sessions.flatMap((session) => session.exercises.map((exercise) => exercise.exerciseId));

/** The exercises the sessions name. */
const exercisesOf = (sessions: readonly TrainingPlannedSession[]) =>
  sessions.flatMap((session) => session.exercises);

/** The sessions of a card, one line each: « jeu. 17 déc., 18 h 30 · Salle (60 min) ». */
function sessionLines(sessions: readonly TrainingPlannedSession[]): string[] {
  return sessions.map(
    (session) =>
      `- ${frenchWhen(session.day, session.time)} · ${session.title} (${String(session.plannedMinutes)} min)`,
  );
}

/** Refuses a session before today: a plan never fills the past. */
function requireNotPast(sessions: readonly TrainingPlannedSession[], today: string): void {
  if (sessions.some((session) => session.day < today)) {
    throw trainingProposalRefusal(SESSION_IN_PAST);
  }
}

/** The key the server arguments live under: the model never sends it. */
const TARGET_KEY = 'target';

/** What the model writes of the phases, in French (#470): what each works on, always. */
const PHASES_RULE =
  "Les phases dans l'ordre, sans chevauchement, une reprise en douceur d'abord. Pour chacune, " +
  `focus : ce que la phase travaille, en une phrase de ${String(MAX_TRAINING_PHASE_FOCUS_LENGTH)} ` +
  "caractères au plus ; le volume y figure s'il compte (« on monte le volume de course " +
  "d'environ 10 % par semaine ») ; ni séance, ni date.";

const programParameters = z.object({
  /**
   * The program active when the card was shown (null: none), frozen at the proposal: another one
   * active at confirmation, this card's own included, fails as changed, never a second program.
   */
  target: z.object({ activeProgramId: z.uuid().nullable() }).optional(),
  title: trainingTitleSchema.describe(
    'The title of the program: « Remise en forme → trail 25 km ».',
  ),
  goal: trainingGoalSchema.describe('The goal of the program, in a sentence.'),
  startDay: calendarDaySchema.describe(
    'The first day of the program, YYYY-MM-DD. The weeks run from Monday to Sunday: week 1 ' +
      'runs from it to the Sunday of the same week (4 to 7 days), or to the Sunday after when it ' +
      'is a Friday, a Saturday or a Sunday (8 to 10 days); every other week from Monday to Sunday.',
  ),
  weeks: trainingWeekNumberSchema.describe('How many weeks the program lasts, 52 at most.'),
  phases: z.array(trainingNewPhaseSchema).min(1).max(MAX_TRAINING_PHASES).describe(PHASES_RULE),
  profile: trainingProfileRequestSchema.describe(
    'The profile gathered with the owner: goal, level, equipment, availability, review day.',
  ),
  sessions: z
    .array(trainingPlannedSessionSchema)
    .min(1)
    .max(MAX_SESSIONS_PER_WEEK)
    .describe(
      'The sessions of the first week, none before today, two a day at most. An exercise of the ' +
        'catalog (exerciseId from exercise_search) once a session at most; exerciseId null for a ' +
        'free one. Run blocks for a run or a trail only.',
    ),
  painZones: z
    .array(trainingPainZoneSchema)
    .max(MAX_TRAINING_PAINS)
    .describe('The zones of the pains the program works on; a zone not followed yet is added.'),
});

type ProgramArgs = z.output<typeof programParameters>;

/** The program a card would write, as the store takes it. */
function programInput(args: ProgramArgs) {
  return {
    profile: args.profile,
    painZones: args.painZones,
    program: {
      title: args.title,
      goal: args.goal,
      startDay: args.startDay,
      weeks: args.weeks,
      phases: args.phases,
      sessions: args.sessions,
    },
  };
}

/** Why the program no longer fits the days, its first week or a session past; none when it does. */
function programPast(args: ProgramArgs, today: string): string | undefined {
  if (programWeekDays(args.startDay, 1).last < today) return FIRST_WEEK_PAST;
  if (args.sessions.some((session) => session.day < today)) return SESSION_IN_PAST;
  return undefined;
}

/** What confirming would write besides the program, as the trial gave it. */
interface ProgramPreview {
  /** The pains added: the zones named not followed yet. */
  createdPains: readonly { zone: string }[];
  /** The program archived by the new one, when there is one active. */
  archived: { title: string } | undefined;
  /** Whether a profile is there, which the new one replaces. */
  profileReplaced: boolean;
}

/** A word counted: « 1 semaine », « 12 semaines ». */
const counted = (count: number, word: string) => `${String(count)} ${word}${count > 1 ? 's' : ''}`;

/** The weeks of a phase: « semaine 1 », « semaines 1 à 3 ». */
const phaseWeeks = (phase: { startWeek: number; endWeek: number }) =>
  phase.startWeek === phase.endWeek
    ? `semaine ${String(phase.startWeek)}`
    : `semaines ${String(phase.startWeek)} à ${String(phase.endWeek)}`;

/** What the owner reads of the program before creating it: all that confirming writes. */
function programDetail(args: ProgramArgs, preview: ProgramPreview): string {
  const { profile } = args;
  const { availability } = profile;
  const phases = args.phases.map(
    (phase) => `- ${phase.name} (${phaseWeeks(phase)}) : ${phase.focus}`,
  );
  const excluded = availability.excludedWeekdays.map((weekday) => WEEKDAYS[weekday] ?? '');
  return [
    `« ${args.title} »`,
    `Objectif : ${args.goal}`,
    `${counted(args.weeks, 'semaine')} à partir du ${frenchDay(args.startDay)} · ${counted(args.phases.length, 'phase')} :`,
    // What each phase works on, under it.
    ...phases,
    `Semaine 1, du ${frenchDaySpan(args.startDay, programWeekDays(args.startDay, 1).last)} : ${counted(args.sessions.length, 'séance')}`,
    ...sessionLines(args.sessions),
    ...(args.painZones.length === 0 ? [] : [`Renfo ciblé : ${args.painZones.join(', ')}`]),
    ...(preview.createdPains.length === 0
      ? []
      : [
          `Douleurs suivies ajoutées : ${preview.createdPains.map((pain) => pain.zone).join(', ')}`,
        ]),
    `Bilan chaque ${WEEKDAYS[profile.reviewWeekday] ?? 'dimanche'} à ${frenchTime(profile.reviewTime)}`,
    `Objectif du profil : ${profile.goal}`,
    ...(profile.goalDay == null ? [] : [`Date visée : ${frenchFullDay(profile.goalDay)}`]),
    `Profil : niveau ${LEVELS[profile.level]} · ${counted(availability.sessionsPerWeek, 'séance')} par semaine · ${String(availability.maxWeekdayMinutes)} min au plus en semaine, ${String(availability.maxWeekendMinutes)} le week-end`,
    `Matériel : ${profile.equipment.length === 0 ? 'aucun' : profile.equipment.join(', ')}`,
    ...(excluded.length === 0 ? [] : [`Jours exclus : ${excluded.join(', ')}`]),
    preview.profileReplaced
      ? 'Le profil est enregistré à la place du précédent.'
      : 'Le profil est enregistré.',
    ...(preview.archived === undefined ? [] : [`« ${preview.archived.title} » sera archivé.`]),
  ].join('\n');
}

/**
 * The tool that proposes a new program: the profile gathered with the owner, the phases, the
 * first week, the zones of the pains to work on. A `write` tool: the card « Créer le programme »
 * shows it; confirmed, the profile, the pains not followed yet and the program are written
 * together (`startProgram`), the program before archived. Checked at the proposal against the
 * base, by the very write tried then rolled back, and again on confirmation.
 */
export function createTrainingProgramTool(): ToolDefinition<typeof programParameters> {
  return {
    name: TRAINING_PROGRAM_TOOL_NAME,
    description:
      'Propose a new training program to the owner, once the questions are asked one by one ' +
      '(goal, level, equipment, availability, pains) and the research done: its title, goal, ' +
      'phases (a gentle restart first), the profile gathered, the sessions of the first week ' +
      'and the zones of the pains it works on. Nothing is written: the owner reads it on a card ' +
      '« Créer le programme » and creates it. Never say it is done. A short week 1 (from a ' +
      'Tuesday to a Thursday) may hold no review day of the profile: week 2 then gets no ' +
      'sessions from a review. Tell the owner, and propose either a start that leaves a review ' +
      'day in week 1, or to prepare week 2 together.',
    parameters: programParameters,
    kind: 'write',
    labels: [],
    serverArgs: {
      key: TARGET_KEY,
      collect: ({ db }) =>
        guardedProposal(() => ({ activeProgramId: db.training.activeProgram()?.id ?? null })),
    },
    proposal: (rawArgs, { db }) =>
      guardedProposal(() => {
        const args = rawArgs as ProgramArgs;
        const past = programPast(args, trainingToday(db));
        if (past !== undefined) throw trainingProposalRefusal(past);
        requireCatalogEntries(db, catalogIds(args.sessions));
        requireDrawnEntries(db, exercisesOf(args.sessions));
        const archived = db.training.activeProgram();
        const { createdPains } = requireWritable(db, () =>
          db.training.startProgram(programInput(args)),
        );
        const profileReplaced = db.training.getProfile() !== undefined;
        return {
          title: 'Créer le programme',
          detail: programDetail(args, { createdPains, archived, profileReplaced }),
          // The card holds what the owner reads, never the program frozen by the server.
          training: {
            kind: 'program' as const,
            title: args.title,
            goal: args.goal,
            startDay: args.startDay,
            weeks: args.weeks,
            phases: args.phases,
            profile: args.profile,
            sessions: args.sessions,
            painZones: args.painZones,
            // What else confirming writes, as the trial found it: the app draws it too.
            ...(archived === undefined ? {} : { archivedTitle: archived.title }),
            addedPainZones: createdPains.map((pain) => pain.zone),
            profileReplaced,
          },
        };
      }),
    execute: (args, { db, actionId }) =>
      carryCardOut(db, actionId, PROGRAM_CREATED, () => {
        if (args.target === undefined) return NO_ACTION;
        const active = db.training.activeProgram()?.id ?? null;
        if (
          active !== args.target.activeProgramId ||
          !catalogHolds(db, catalogIds(args.sessions)) ||
          programPast(args, trainingToday(db)) !== undefined
        ) {
          return changedSince();
        }
        return trainingWrite(PROGRAM_CREATED, () => db.training.startProgram(programInput(args)));
      }),
  };
}

/** A session of the week as the card froze it: its version and its state. */
const weekPrintSchema = z.object({
  id: z.uuid(),
  updatedAt: z.string(),
  status: z.string(),
});

const weekParameters = z.object({
  /**
   * Frozen at the proposal: the program, the day the card starts from (today, or the first day of
   * a week to come), and every session of the week, its version and its state. Any of them moved
   * at confirmation — a session noted, adjusted, moved, another week card confirmed, a day passed —
   * fails as changed.
   */
  target: z
    .object({
      programId: z.uuid(),
      from: calendarDaySchema,
      week: z.array(weekPrintSchema).max(MAX_SESSIONS_READ_PER_WEEK),
    })
    .optional(),
  weekNumber: trainingWeekNumberSchema.describe('The week of the active program.'),
  sessions: z
    .array(trainingPlannedSessionSchema)
    .max(MAX_SESSIONS_PER_WEEK)
    .describe(
      'Every session planned of the week from today on, as it should stand, those kept included ' +
        '(same day, same title). None before today, two a day at most, an exercise of the ' +
        'catalog once a session at most.',
    ),
  postponed: z
    .array(z.uuid())
    .max(MAX_SESSIONS_PER_WEEK)
    .default([])
    .describe(
      'The ids (training_read) of sessions planned this week from today on to postpone to the ' +
        'same day of the week after, as they are. Every other session planned from today on that ' +
        'sessions does not keep is removed; the card lists both.',
    ),
  changes: z
    .array(trainingChangeSchema)
    .max(MAX_TRAINING_CARD_CHANGES)
    .default([])
    .describe(
      'What else changes in the sessions kept or added, one short line each (« Sortie longue : ' +
        '45 min → 1 h »): tone up for more, down for less, same otherwise. Never the sessions ' +
        'postponed or removed: the server lists them.',
    ),
});

type WeekArgs = z.output<typeof weekParameters>;

/** The day the card starts from: today in the week, or its first day when it is to come. */
function weekFrom(first: string, today: string): string {
  return first < today ? today : first;
}

/** The print of the sessions of a week, as the target freezes it. */
function weekPrint(db: Db, programId: string, weekNumber: number) {
  return db.training
    .week(programId, weekNumber)
    .map((session) => ({ id: session.id, updatedAt: session.updatedAt, status: session.status }));
}

/** An exercise planned as a line reads it: « 3 × 10 à 16 kg », « 3 × 45 s ». */
const workload = (exercise: TrainingSessionExercise | TrainingPlannedExercise) =>
  exercise.loadKg === null ? volume(exercise) : `${volume(exercise)} à ${kg(exercise.loadKg)}`;

/** What names an exercise across the two versions of a session: its entry, or its free name. */
const exerciseKey = (exercise: { exerciseId: string | null; name: string }) =>
  exercise.exerciseId ?? `free:${listNameKey(exercise.name)}`;

/** The blocks of a run, their fields only, to compare two versions. */
const blockPrint = (blocks: readonly TrainingRunBlock[]) =>
  JSON.stringify(
    blocks.map((block) => [
      block.label,
      block.durationSeconds,
      block.distanceMeters,
      block.repetitions,
      block.paceMinSecondsPerKm,
      block.paceMaxSecondsPerKm,
      block.expectedFeeling,
    ]),
  );

/**
 * What changes in a session kept (planned again, same day, same title), one line each: its hour,
 * its length, its exercises removed, added or changed (name, sets, repetitions, load, rest, tip),
 * its blocks of run. None for a session kept as it is.
 */
function keptChanges(before: TrainingSessionDetail, after: TrainingPlannedSession): string[] {
  const { title } = after;
  const hour = (time: string | null) => (time === null ? 'aucune' : frenchTime(time));
  const lines: string[] = [];
  if (before.time !== after.time) {
    lines.push(`${title} : heure ${hour(before.time)} → ${hour(after.time)}`);
  }
  if (before.plannedMinutes !== after.plannedMinutes) {
    lines.push(
      `${title} : ${String(before.plannedMinutes)} min → ${String(after.plannedMinutes)} min`,
    );
  }
  const added = new Map(after.exercises.map((exercise) => [exerciseKey(exercise), exercise]));
  const removed: string[] = [];
  for (const exercise of before.exercises) {
    const key = exerciseKey(exercise);
    const again = added.get(key);
    if (again === undefined) {
      removed.push(`${title} : ${exercise.name} retiré`);
      continue;
    }
    added.delete(key);
    if (again.name !== exercise.name) lines.push(`${exercise.name} → ${again.name}`);
    if (workload(again) !== workload(exercise)) {
      lines.push(`${again.name} : ${workload(exercise)} → ${workload(again)}`);
    }
    if (again.restSeconds !== exercise.restSeconds) {
      lines.push(
        `${again.name} : repos ${String(exercise.restSeconds)} s → ${String(again.restSeconds)} s`,
      );
    }
    if (again.painTip !== exercise.painTip) lines.push(`${again.name} : conseil revu`);
  }
  lines.push(...removed);
  for (const exercise of added.values()) {
    lines.push(`${title} : ${exercise.name} ajouté (${workload(exercise)})`);
  }
  if (blockPrint(before.runBlocks) !== blockPrint(after.runBlocks)) {
    const count = after.runBlocks.length;
    lines.push(`${title} : blocs de course revus (${String(count)} bloc${count > 1 ? 's' : ''})`);
  }
  return lines;
}

/** The lines of a card, each shortened, the last saying how many more past the cap. */
function cappedLines(lines: readonly string[]): string[] {
  const shown = lines.map((line) => shortened(line, MAX_TRAINING_CHANGE_LENGTH));
  if (shown.length <= MAX_TRAINING_CARD_CHANGES) return shown;
  const kept = shown.slice(0, MAX_TRAINING_CARD_CHANGES - 1);
  return [...kept, `Et ${String(shown.length - kept.length)} autres changements`];
}

/**
 * The sessions of the week a card replaces, sorted: postponed; kept (planned again, same day,
 * same title), with what changes in them; or removed. A session both postponed and planned again
 * is refused: it would be there twice.
 */
function weekFate(db: Db, program: { id: string }, args: WeekArgs, from: string) {
  const planned = db.training
    .week(program.id, args.weekNumber)
    .filter((session) => session.status === 'planned' && session.day >= from);
  const toPostpone = new Set(args.postponed);
  const unmatched = [...args.sessions];
  const takeAgain = (session: TrainingSessionDetail) => {
    const index = unmatched.findIndex(
      (again) => again.day === session.day && again.title === session.title,
    );
    return index === -1 ? undefined : unmatched.splice(index, 1)[0];
  };
  const removed: TrainingSessionDetail[] = [];
  const revised: string[] = [];
  for (const session of planned.filter((candidate) => !toPostpone.has(candidate.id))) {
    const again = takeAgain(session);
    if (again === undefined) removed.push(session);
    else revised.push(...keptChanges(session, again));
  }
  const postponed = planned.filter((session) => toPostpone.has(session.id));
  if (postponed.some((session) => takeAgain(session) !== undefined)) {
    throw trainingProposalRefusal(POSTPONED_AND_KEPT);
  }
  return {
    postponed: postponed.map(cardSession),
    removed: removed.map(cardSession),
    revised: cappedLines(revised),
  };
}

/** A session of the week as a line of the card: « Salle (jeu. 17 déc., 18 h 30) ». */
const sessionName = (session: { title: string; day: string; time: string | null }) =>
  `${session.title} (${frenchWhen(session.day, session.time)})`;

/** What the owner reads of the week before validating it. */
function weekDetail(
  args: WeekArgs,
  days: { from: string; to: string },
  fate: ReturnType<typeof weekFate>,
): string {
  return [
    `Du ${frenchDay(days.from)} au ${frenchDay(days.to)}`,
    ...args.changes.map((change) => `${TONES[change.tone]} ${change.text}`),
    ...fate.postponed.map(
      (session) => `→ ${sessionName(session)} : reportée en semaine ${String(args.weekNumber + 1)}`,
    ),
    ...fate.removed.map((session) => `− ${sessionName(session)} : retirée`),
    ...fate.revised.map((line) => `~ ${line}`),
    args.sessions.length === 0 ? 'Aucune séance prévue.' : 'Séances prévues :',
    ...sessionLines(args.sessions),
    `Les séances déjà faites ou sautées restent ; celles prévues à partir du ${frenchDay(days.from)} sont remplacées par celles-ci.`,
  ].join('\n');
}

/**
 * The tool that proposes a week: the next one, or the current one changed (a busy week keeps the
 * essential). A `write` tool: the card « Semaine N » lists the changes, the sessions it postpones
 * and those it removes — both found by the server — and the sessions planned; confirmed, those
 * named are postponed to the week after and the sessions still planned of the week from the day
 * the card starts on are replaced by those of the card, in one write, on the week as the card
 * froze it.
 */
export function createTrainingWeekTool(): ToolDefinition<typeof weekParameters> {
  return {
    name: TRAINING_WEEK_TOOL_NAME,
    description:
      'Propose a week of the active program: the next one after the weekly review, or the ' +
      'current one changed. Give every session planned of the week from today on as it should ' +
      'stand (those kept included, same day and title), the ids of the sessions to postpone to ' +
      'the same day of the week after (a busy week keeps the essential), and what else changes. ' +
      'Every other session planned from today on is removed. The server lists on the card « ' +
      'Semaine N » the sessions postponed and removed; nothing is written until the owner ' +
      'validates it. Read the week with training_read first. Never say it is done.',
    parameters: weekParameters,
    kind: 'write',
    labels: [],
    serverArgs: {
      key: TARGET_KEY,
      collect: ({ db }, modelArgs) =>
        guardedProposal(() => {
          const program = db.training.activeProgram();
          if (program === undefined) throw new ProposalGone(NO_PROGRAM, NO_PROGRAM_FOR_OWNER);
          const { weekNumber } = modelArgs as { weekNumber: number };
          const { first } = programWeekDays(program.startDay, weekNumber);
          return {
            programId: program.id,
            from: weekFrom(first, trainingToday(db)),
            week: weekNumber > program.weeks ? [] : weekPrint(db, program.id, weekNumber),
          };
        }),
    },
    proposal: (rawArgs, { db }) =>
      guardedProposal(() => {
        const args = rawArgs as WeekArgs;
        const program =
          args.target === undefined ? undefined : db.training.getProgram(args.target.programId);
        if (program?.status !== 'active') {
          throw new ProposalGone(NO_PROGRAM, NO_PROGRAM_FOR_OWNER);
        }
        if (args.weekNumber > program.weeks) throw trainingProposalRefusal(WEEK_NOT_FOUND);
        const today = trainingToday(db);
        const days = programWeekDays(program.startDay, args.weekNumber);
        if (days.last < today) throw trainingProposalRefusal(WEEK_PAST);
        const from = weekFrom(days.first, today);
        requireNotPast(args.sessions, today);
        requireCatalogEntries(db, catalogIds(args.sessions));
        // What the week already plans stays: only an exercise chosen anew needs its drawings.
        const planned = db.training
          .week(program.id, args.weekNumber)
          .flatMap((session) => session.exercises.flatMap((exercise) => exercise.exerciseId ?? []));
        requireDrawnEntries(db, exercisesOf(args.sessions), new Set(planned));
        const fate = weekFate(db, program, args, from);
        requireWritable(db, () =>
          db.training.replaceWeek(program.id, args.weekNumber, args.sessions, from, args.postponed),
        );
        if (
          args.changes.length +
            fate.postponed.length +
            fate.removed.length +
            fate.revised.length ===
          0
        ) {
          throw trainingProposalRefusal(WEEK_UNCHANGED);
        }
        return {
          title: `Semaine ${String(args.weekNumber)}`,
          detail: weekDetail(args, { from, to: days.last }, fate),
          training: {
            kind: 'week' as const,
            weekNumber: args.weekNumber,
            startDay: from,
            endDay: days.last,
            sessions: args.sessions,
            changes: args.changes,
            postponed: fate.postponed,
            removed: fate.removed,
            revised: fate.revised,
          },
        };
      }),
    execute: (args, { db, actionId }) =>
      carryCardOut(db, actionId, `Semaine ${String(args.weekNumber)} validée`, () => {
        const { target } = args;
        if (target === undefined) return NO_ACTION;
        const program = db.training.getProgram(target.programId);
        if (program === undefined) return goneSince();
        const { first } = programWeekDays(program.startDay, args.weekNumber);
        if (
          program.status !== 'active' ||
          !catalogHolds(db, catalogIds(args.sessions)) ||
          weekFrom(first, trainingToday(db)) !== target.from ||
          JSON.stringify(weekPrint(db, program.id, args.weekNumber)) !== JSON.stringify(target.week)
        ) {
          return changedSince();
        }
        return trainingWrite(`Semaine ${String(args.weekNumber)} validée`, () =>
          db.training.replaceWeek(
            program.id,
            args.weekNumber,
            args.sessions,
            target.from,
            args.postponed,
          ),
        );
      }),
  };
}
