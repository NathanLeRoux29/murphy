import {
  MAX_TRAINING_REPS,
  trainingLoadKgSchema,
  type TrainingSessionDetail,
} from '@murphy/shared';

import { formatClock, formatMinutes, longDate, weekdayOf } from './training';

/*
 * The texts of the session's screen (#331), as the mockup writes them
 * (`docs/superpowers/specs/maquettes/2026-12-13-entrainement.html`, sections 2 and 5). The days
 * are `YYYY-MM-DD`, read part by part: never converted through a time zone.
 */

type SessionExercise = TrainingSessionDetail['exercises'][number];

const WEEKDAYS_SHORT = ['Dim.', 'Lun.', 'Mar.', 'Mer.', 'Jeu.', 'Ven.', 'Sam.'] as const;
const MONTHS_SHORT = [
  'janv.',
  'févr.',
  'mars',
  'avr.',
  'mai',
  'juin',
  'juil.',
  'août',
  'sept.',
  'oct.',
  'nov.',
  'déc.',
] as const;

/** The longest set held, in seconds: an hour, as the server takes it. */
const MAX_SET_SECONDS = 3_600;

/** A day, short, at the start of a line: « Mer. 30 déc. », « Ven. 1er janv. ». */
function shortDay(day: string): string {
  const [, month = 1, date = 1] = day.split('-').map(Number);
  const ordinal = date === 1 ? '1er' : String(date);
  return `${WEEKDAYS_SHORT[weekdayOf(day)] ?? ''} ${ordinal} ${MONTHS_SHORT[month - 1] ?? ''}`;
}

/** The line under the session's title: its day, its hour, its exercises, its length. */
export function sessionHeading(session: TrainingSessionDetail): string {
  const count = session.exercises.length;
  return [
    shortDay(session.day),
    ...(session.time === null ? [] : [formatClock(session.time)]),
    ...(count === 0 ? [] : [`${String(count)} exercice${count > 1 ? 's' : ''}`]),
    formatMinutes(session.plannedMinutes),
  ].join(' · ');
}

/** A rest planned: « 1 min 30 », « 1 min », « 45 s ». */
export function formatRest(seconds: number): string {
  if (seconds < 60) return `${String(seconds)} s`;
  const minutes = `${String(Math.floor(seconds / 60))} min`;
  const rest = seconds % 60;
  return rest === 0 ? minutes : `${minutes} ${String(rest).padStart(2, '0')}`;
}

/** The rest left, as a stopwatch shows it: « 1:12 ». */
export function formatCountdown(seconds: number): string {
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;
}

/** What an exercise plans: « 3 × 10 · repos 1 min 30 », « 4 × 30 s ». */
export function exercisePlan(exercise: SessionExercise): string {
  const each =
    exercise.reps === null ? `${String(exercise.durationSeconds ?? 0)} s` : String(exercise.reps);
  const sets = `${String(exercise.sets)} × ${each}`;
  return exercise.restSeconds === 0 ? sets : `${sets} · repos ${formatRest(exercise.restSeconds)}`;
}

/**
 * The session to start today: the first one still planned, by its hour, those without an hour
 * last; `null` when none is left.
 */
export function todaysSession(
  sessions: readonly TrainingSessionDetail[],
  today: string,
): TrainingSessionDetail | null {
  const planned = sessions
    .filter((session) => session.day === today && session.status === 'planned')
    .sort((a, b) => (a.time ?? '24:00').localeCompare(b.time ?? '24:00'));
  return planned[0] ?? null;
}

/** A day the session may move to: its own day, a day gone, a day taken, or a free day. */
export interface MoveTarget {
  day: string;
  state: 'current' | 'past' | 'busy' | 'free';
}

/**
 * The days of the session's week, as « Déplacer à un autre jour » shows them (mockup, section
 * 5): its own day apart, the days gone and those already holding another session (not skipped)
 * greyed out.
 */
export function moveTargets(
  days: readonly string[],
  sessions: readonly TrainingSessionDetail[],
  session: TrainingSessionDetail,
  today: string,
): MoveTarget[] {
  return days.map((day) => {
    if (day === session.day) return { day, state: 'current' };
    if (day < today) return { day, state: 'past' };
    const taken = sessions.some(
      (other) => other.id !== session.id && other.day === day && other.status !== 'skipped',
    );
    return { day, state: taken ? 'busy' : 'free' };
  });
}

/** The button that moves: « Déplacer à jeudi 31 décembre, 18 h 30 ». */
export function moveButtonLabel(day: string, time: string | null): string {
  const target = longDate(day);
  return time === null ? `Déplacer à ${target}` : `Déplacer à ${target}, ${formatClock(time)}`;
}

/**
 * A count typed in a set: repetitions (0 for a set failed, 200 at most) or a duration in
 * seconds (one second to an hour); `undefined` when it cannot be read.
 */
export function parseSetCount(text: string, kind: 'reps' | 'duration'): number | undefined {
  const trimmed = text.trim();
  if (!/^\d{1,4}$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  const [min, max] = kind === 'reps' ? [0, MAX_TRAINING_REPS] : [1, MAX_SET_SECONDS];
  return value >= min && value <= max ? value : undefined;
}

/**
 * A load typed in a set, a comma or a point for the decimals: `null` when the field is empty (no
 * load), `undefined` when it cannot be read or the server would refuse it.
 */
export function parseLoad(text: string): number | null | undefined {
  const trimmed = text.trim().replace(',', '.');
  if (trimmed === '') return null;
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(trimmed)) return undefined;
  const parsed = trainingLoadKgSchema.safeParse(Number(trimmed));
  return parsed.success ? parsed.data : undefined;
}

/** A load as its field shows it: « 17,5 »; empty without load. */
export function loadText(loadKg: number | null): string {
  return loadKg === null ? '' : String(loadKg).replace('.', ',');
}
