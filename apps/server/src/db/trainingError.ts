import {
  MAX_EXERCISES_PER_SESSION,
  MAX_SETS_PER_EXERCISE,
  MAX_SESSIONS_PER_DAY,
  MAX_SESSIONS_PER_WEEK,
  MAX_TRAINING_PAINS,
  MAX_TRAINING_PHASE_FOCUS_LENGTH,
} from '@murphy/shared';
import { AppError, conflict, invalidRequest, notFound } from '../errors.js';

/**
 * Why the training refused a write: something its schemas refuse (`invalid`), something it does
 * not hold (`not_found`), a cap reached (`full`), or a state that forbids it (`conflict`: a
 * session done or skipped, a program archived, the last week of a program).
 */
export type TrainingRefusal = 'invalid' | 'not_found' | 'full' | 'conflict';

/**
 * A write the training refused, nothing written: its message is French, for the owner. It never
 * holds what the owner wrote: the pains and the feelings are health data, kept out of every
 * journal and every error message.
 */
export class TrainingError extends Error {
  constructor(
    readonly reason: TrainingRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'TrainingError';
  }
}

export const INVALID_PROFILE =
  "Profil d'entraînement invalide : objectif, niveau et disponibilités sont attendus.";
export const PROFILE_NOT_FOUND = "Aucun profil d'entraînement : crée-le d'abord.";
export const INVALID_PAIN = 'Douleur invalide : une zone est attendue, et des textes courts.';
export const PAIN_NOT_FOUND = 'Douleur introuvable.';
export const PAINS_FULL = `Tu suis déjà ${String(MAX_TRAINING_PAINS)} douleurs : ferme-en une d'abord.`;
export const INVALID_PROGRAM =
  'Programme invalide : ses phases, ses semaines ou ses séances ne tiennent pas.';
export const PROGRAM_NOT_FOUND = "Programme d'entraînement introuvable.";
export const PROGRAM_ARCHIVED = 'Ce programme est archivé : ses séances ne changent plus.';
export const WEEK_NOT_FOUND = 'Semaine introuvable dans ce programme.';
export const INVALID_PHASES = `Phrases des phases invalides : une phrase de ${String(MAX_TRAINING_PHASE_FOCUS_LENGTH)} caractères au plus est attendue pour chacune.`;
export const PHASE_UNKNOWN = "Une phase décrite n'est pas une phase du programme.";
export const PHASE_TWICE = 'Une phase du programme est décrite deux fois.';
export const PHASE_MISSING = "Une phase du programme n'est pas décrite : chacune a sa phrase.";
export const INVALID_SESSIONS =
  'Séances invalides : chacune doit tomber dans sa semaine, avec des exercices valides.';
export const WEEK_FULL = `Une semaine compte ${String(MAX_SESSIONS_PER_WEEK)} séances au plus.`;
export const DAY_FULL = `Un jour compte ${String(MAX_SESSIONS_PER_DAY)} séances au plus.`;
export const EXERCISES_FULL = `Une séance compte ${String(MAX_EXERCISES_PER_SESSION)} exercices au plus.`;
export const SETS_FULL = `Un exercice compte ${String(MAX_SETS_PER_EXERCISE)} séries au plus.`;
export const SAME_EXERCISE_TWICE =
  "Un exercice ne figure qu'une fois par séance : ajoute-lui plutôt des séries.";
export const SESSION_NOT_FOUND = 'Séance introuvable.';
export const SESSION_EXERCISE_NOT_FOUND = 'Exercice introuvable dans cette séance.';
export const SESSION_DONE =
  'Cette séance est déjà faite : elle ne se déplace pas, ne se reporte pas et ne se saute pas.';
export const SESSION_SKIPPED = 'Cette séance est sautée : elle ne se note pas.';
export const SESSION_NOT_DONE =
  "Cette séance n'est pas faite : la réponse du lendemain matin attend la fin de la séance.";
export const NO_PAIN_DURING =
  "Cette douleur n'a pas été notée pendant cette séance : rien à suivre le lendemain matin.";
export const NOT_A_RUN = "Cette séance n'est pas une sortie de course.";
export const LAST_WEEK =
  'Cette séance est dans la dernière semaine du programme : elle ne se reporte pas plus loin.';
export const INVALID_SET = 'Série invalide : des répétitions ou une durée sont attendues.';
export const INVALID_RUN = 'Sortie invalide : une durée est attendue, et des valeurs plausibles.';
export const INVALID_FEEDBACK =
  'Ressenti invalide : une difficulté de 1 à 10 et une forme sont attendues.';
export const INVALID_RESCHEDULE = 'Changement de séance invalide.';
export const INVALID_CHECK = 'Relevé invalide : une douleur de 0 à 10 est attendue.';
export const PAIN_RESOLVED = 'Cette douleur est close : rouvre-la avant de noter un relevé.';
export const INVALID_ADJUST =
  'Ajustement invalide : des valeurs plausibles et un changement au moins sont attendus.';
export const SESSION_NOT_PLANNED = "Cette séance est faite ou sautée : elle ne s'ajuste plus.";
export const EXERCISE_STARTED = 'Cet exercice a déjà des séries notées : il ne se remplace plus.';
export const SESSION_IN_PAST = "Une séance proposée tombe avant aujourd'hui.";
export const POSTPONED_NOT_PLANNED =
  "Une séance à reporter n'est pas une séance prévue de cette semaine, à partir d'aujourd'hui.";
export const WEEK_STARTED =
  'Une séance de cette semaine a déjà des séries notées : elle ne se remplace pas.';
export const INVALID_NEXT_MORNING =
  'Réponse invalide : « mieux », « pareil » ou « moins bien » est attendu.';

/** A set past those an exercise plans. */
export function setBeyondPlan(planned: number, setNumber: number): string {
  return `Cet exercice prévoit ${String(planned)} séries : la série ${String(setNumber)} ne se note pas.`;
}

/** Fewer sets than those an exercise already has noted. */
export function setsBelowDone(done: number): string {
  return `Cet exercice a déjà ${String(done)} séries notées : il en garde au moins ${String(done)}.`;
}

/** The parts of a day `YYYY-MM-DD` in French: « lundi », « 14 », « décembre », « 2026 ». */
function frenchDay(day: string) {
  const parts = new Intl.DateTimeFormat('fr-FR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).formatToParts(new Date(`${day}T00:00:00Z`));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((candidate) => candidate.type === type)?.value ?? '';
  return {
    weekday: part('weekday'),
    // The first of the month is said « 1er ».
    day: part('day') === '1' ? '1er' : part('day'),
    month: part('month'),
    year: part('year'),
  };
}

/** A day as one reads it, without its year: « dimanche 27 décembre », « vendredi 1er janvier ». */
export function frenchLongDay(day: string): string {
  const { weekday, day: number, month } = frenchDay(day);
  return `${weekday} ${number} ${month}`;
}

/**
 * The days of a week as one reads them: « lundi 14 au dimanche 20 décembre »; the month of the
 * first day said when it differs, its year too.
 */
export function frenchDaySpan(firstDay: string, lastDay: string): string {
  const first = frenchDay(firstDay);
  const last = frenchDay(lastDay);
  const sameYear = first.year === last.year;
  const sameMonth = sameYear && first.month === last.month;
  const from = [
    first.weekday,
    first.day,
    ...(sameMonth ? [] : [first.month]),
    ...(sameYear ? [] : [first.year]),
  ].join(' ');
  const to = [last.weekday, last.day, last.month, ...(sameYear ? [] : [last.year])].join(' ');
  return `${from} au ${to}`;
}

/** The days a move of a session may land on, those of its week: « du lundi 14 au dimanche 20 décembre ». */
export function moveOutsideWeek(firstDay: string, lastDay: string): string {
  return `Une séance se déplace dans sa semaine, du ${frenchDaySpan(firstDay, lastDay)}.`;
}

/** A failure of the base, said without its own message: it may hold what the owner wrote. */
const TRAINING_FAILURE = "L'entraînement n'a pas pu être lu ou écrit.";

/** A refusal of the training as the HTTP error the app shows. */
function httpError(error: TrainingError): AppError {
  switch (error.reason) {
    case 'invalid':
      return invalidRequest(error.message);
    case 'not_found':
      return notFound(error.message);
    case 'full':
    case 'conflict':
      return conflict(error.message);
  }
}

/**
 * Runs a read or a write of the training, for a route or a tool: its refusal becomes the HTTP
 * error (its French message for the owner, or for Murphy); any other failure a plain error with
 * a fixed message, logged as such. The message of a failure of the base may quote the values it
 * was writing — health data, which no journal may hold.
 */
export function guarded<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof TrainingError) throw httpError(error);
    if (error instanceof AppError) throw error;
    // eslint-disable-next-line preserve-caught-error -- its cause may hold health data: no journal may.
    throw new Error(TRAINING_FAILURE);
  }
}
