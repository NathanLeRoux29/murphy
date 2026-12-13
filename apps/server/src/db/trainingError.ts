import {
  MAX_ARCHIVED_TRAINING_PROGRAMS,
  MAX_SESSIONS_PER_DAY,
  MAX_SESSIONS_PER_WEEK,
  MAX_TRAINING_PAINS,
} from '@murphy/shared';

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
export const PAINS_FULL = `Tu as déjà ${String(MAX_TRAINING_PAINS)} douleurs enregistrées : la limite est atteinte.`;
export const INVALID_PROGRAM =
  'Programme invalide : ses phases, ses semaines ou ses séances ne tiennent pas.';
export const PROGRAM_NOT_FOUND = "Programme d'entraînement introuvable.";
export const ARCHIVES_FULL = `Tu as déjà ${String(MAX_ARCHIVED_TRAINING_PROGRAMS)} programmes archivés : un nouveau programme dépasserait la limite.`;
export const PROGRAM_ARCHIVED = 'Ce programme est archivé : ses séances ne changent plus.';
export const WEEK_NOT_FOUND = 'Semaine introuvable dans ce programme.';
export const INVALID_SESSIONS =
  'Séances invalides : chacune tombe dans les jours de sa semaine, avec des exercices valides.';
export const WEEK_FULL = `Une semaine compte ${String(MAX_SESSIONS_PER_WEEK)} séances au plus.`;
export const DAY_FULL = `Un jour compte ${String(MAX_SESSIONS_PER_DAY)} séances au plus.`;
export const SESSION_NOT_FOUND = 'Séance introuvable.';
export const SESSION_EXERCISE_NOT_FOUND = 'Exercice introuvable dans cette séance.';
export const SESSION_DONE =
  'Cette séance est déjà faite : elle ne se déplace pas, ne se reporte pas et ne se saute pas.';
export const SESSION_SKIPPED = 'Cette séance est sautée : elle ne se note pas.';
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

/** The days a move of a session may land on: those of its week. */
export function moveOutsideWeek(firstDay: string, lastDay: string): string {
  return `Une séance se déplace dans sa semaine, du ${firstDay} au ${lastDay}.`;
}
