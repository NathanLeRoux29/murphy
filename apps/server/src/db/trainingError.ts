import {
  MAX_EXERCISES_PER_SESSION,
  MAX_SESSIONS_PER_DAY,
  MAX_SESSIONS_PER_WEEK,
  MAX_TRAINING_PAINS,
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
export const PAINS_FULL = `Tu suis déjà ${String(MAX_TRAINING_PAINS)} douleurs : clos-en une d'abord.`;
export const INVALID_PROGRAM =
  'Programme invalide : ses phases, ses semaines ou ses séances ne tiennent pas.';
export const PROGRAM_NOT_FOUND = "Programme d'entraînement introuvable.";
export const PROGRAM_ARCHIVED = 'Ce programme est archivé : ses séances ne changent plus.';
export const WEEK_NOT_FOUND = 'Semaine introuvable dans ce programme.';
export const INVALID_SESSIONS =
  'Séances invalides : chacune tombe dans les jours de sa semaine, avec des exercices valides.';
export const WEEK_FULL = `Une semaine compte ${String(MAX_SESSIONS_PER_WEEK)} séances au plus.`;
export const DAY_FULL = `Un jour compte ${String(MAX_SESSIONS_PER_DAY)} séances au plus.`;
export const EXERCISES_FULL = `Une séance compte ${String(MAX_EXERCISES_PER_SESSION)} exercices au plus.`;
export const SAME_EXERCISE_TWICE =
  "Un exercice ne figure qu'une fois par séance : ajoute-lui des séries plutôt.";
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
export const INVALID_NEXT_MORNING =
  'Réponse invalide : « better », « same » ou « worse » est attendu.';

/** A set past those an exercise plans. */
export function setBeyondPlan(planned: number, setNumber: number): string {
  return `Cet exercice prévoit ${String(planned)} séries : la série ${String(setNumber)} ne se note pas.`;
}

/** The days a move of a session may land on: those of its week. */
export function moveOutsideWeek(firstDay: string, lastDay: string): string {
  return `Une séance se déplace dans sa semaine, du ${firstDay} au ${lastDay}.`;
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
