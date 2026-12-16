import type { TrainingTurnRequest } from '@murphy/shared';
import type { Db } from '../db/client.js';
import { SESSION_NOT_FOUND } from '../db/trainingError.js';
import type { TrainingWeek } from '../db/trainingTurns.js';
import { conflict, notFound } from '../errors.js';
import { TRAINING_WEEK_TOOL_NAME } from '../tools/trainingPlan.js';
import { TRAINING_READ_TOOL_NAME } from '../tools/trainingRead.js';
import { TRAINING_SESSION_CHANGE_TOOL_NAME } from '../tools/trainingSession.js';

/*
 * The turns the app launches (#333): the review of the week and the turn after a session. The
 * app names the reason only; the server finds the week and writes the instruction, in French, that
 * the model reads as the turn ahead of its reply (`promptNote`). The owner never sees it, and it
 * holds no text the owner or a page wrote (the title of a session, a note): only numbers, a day
 * and an id. Nor any health data: the model reads the feeling with its tools.
 */

const NO_ACTIVE_PROGRAM = "Aucun programme d'entraînement en cours.";
const NOT_A_TRAINING_CONVERSATION =
  "Cette discussion n'est pas celle d'une semaine d'entraînement.";
const PROGRAM_NO_LONGER_ACTIVE =
  "Cette discussion est celle d'un programme qui n'est plus en cours.";
const SESSION_OF_ANOTHER_WEEK = "Cette séance n'est pas de la semaine de cette discussion.";
export const INVALID_TURN = 'Demande de tour invalide.';

/**
 * The week of a turn, in the active program: the current one (`today`, the server's day) for the
 * review, the week of the session for the turn after it. A French 404 without an active program,
 * or for a session that is not one of its sessions.
 */
export function trainingTurnWeek(
  db: Db,
  request: TrainingTurnRequest,
  today: string,
): TrainingWeek {
  const program = db.training.activeProgram();
  if (program === undefined) throw notFound(NO_ACTIVE_PROGRAM);
  if (request.reason === 'session-done') {
    const session = db.training.getSession(request.sessionId);
    if (session?.programId !== program.id) throw notFound(SESSION_NOT_FOUND);
    return { programId: program.id, weekNumber: session.weekNumber };
  }
  const weekNumber = db.training.currentWeek(today);
  if (weekNumber === undefined) throw notFound(NO_ACTIVE_PROGRAM);
  return { programId: program.id, weekNumber };
}

/**
 * The instruction of a turn in the conversation `conversationId`, which must be the one of a week
 * of the active program (French 409 otherwise), the session of the turn after a session in that very week.
 */
export function trainingTurnPrompt(
  db: Db,
  conversationId: string,
  request: TrainingTurnRequest,
): string {
  const week = db.training.conversationWeek(conversationId);
  if (week === undefined) throw conflict(NOT_A_TRAINING_CONVERSATION);
  // The tools read the active program: a week of an archived one would be read in another.
  if (db.training.activeProgram()?.id !== week.programId) {
    throw conflict(PROGRAM_NO_LONGER_ACTIVE);
  }
  const n = String(week.weekNumber);
  if (request.reason === 'week-review') {
    return [
      `Le propriétaire ouvre le bilan de la semaine ${n} de son programme : fais le bilan de la semaine ${n}.`,
      `Lis-la d'abord avec ${TRAINING_READ_TOOL_NAME} (part week, semaine ${n}), puis dis en quelques lignes ce qui a été fait, sauté ou reporté, et ce que disent les ressentis et les douleurs notés.`,
      `Si le programme a une semaine suivante, propose-la avec ${TRAINING_WEEK_TOOL_NAME}, ajustée selon ce bilan.`,
    ].join(' ');
  }
  const session = db.training.getSession(request.sessionId);
  if (session?.programId !== week.programId || session.weekNumber !== week.weekNumber) {
    throw conflict(SESSION_OF_ANOTHER_WEEK);
  }
  return [
    `Le propriétaire vient de noter la séance du ${session.day} (id ${session.id}), dans la semaine ${n}.`,
    `Lis-la avec ${TRAINING_READ_TOOL_NAME} (part week, semaine ${n}), puis réagis en quelques phrases à ce qu'il a fait et à son ressenti.`,
    `Seulement si ses réponses le justifient, propose un ajustement de la prochaine séance avec ${TRAINING_SESSION_CHANGE_TOOL_NAME}.`,
  ].join(' ');
}
