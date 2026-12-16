import { MAX_ACTIONS_PER_REPLY, type TrainingTurnRequest } from '@murphy/shared';
import type { Db } from '../db/client.js';
import { SESSION_NOT_FOUND } from '../db/trainingError.js';
import type { TrainingWeek } from '../db/trainingTurns.js';
import { conflict, invalidRequest, notFound } from '../errors.js';
import { CALENDAR_EVENTS_TOOL_NAME } from '../tools/calendarEvents.js';
import { CALENDAR_CREATE_TOOL_NAME, CALENDAR_UPDATE_TOOL_NAME } from '../tools/calendarWrite.js';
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
const NOT_A_VALIDATED_WEEK = "Cette carte n'est pas une semaine validée de cette discussion.";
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
  // The turn after a week validated runs in the conversation of its card: none to find.
  if (request.reason === 'week-validated') throw invalidRequest(INVALID_TURN);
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
 * The instruction of the turn after a week validated (#337): the card `actionId`, a week of the
 * active program carried out in this very conversation (French 409 otherwise). Murphy proposes the
 * events of its sessions in the agenda, as many cards as a reply holds, the rest later. The card's
 * id makes the instruction its own: a week validated again gets its turn too.
 */
function weekValidatedPrompt(db: Db, conversationId: string, actionId: string): string {
  const action = db.actions.get(actionId);
  if (
    action?.conversationId !== conversationId ||
    action.tool !== TRAINING_WEEK_TOOL_NAME ||
    action.state !== 'done'
  ) {
    throw conflict(NOT_A_VALIDATED_WEEK);
  }
  const { weekNumber, target } = action.args as {
    weekNumber?: unknown;
    target?: { programId?: unknown };
  };
  if (typeof weekNumber !== 'number' || db.training.activeProgram()?.id !== target?.programId) {
    throw conflict(PROGRAM_NO_LONGER_ACTIVE);
  }
  const n = String(weekNumber);
  const max = String(MAX_ACTIONS_PER_REPLY);
  return [
    `Le propriétaire vient de valider la semaine ${n} de son programme (carte ${actionId}) : propose ses séances dans son agenda Google.`,
    `Lis-la avec ${TRAINING_READ_TOOL_NAME} (part week, semaine ${n}), puis ces jours avec ${CALENDAR_EVENTS_TOOL_NAME}.`,
    `Pour chaque séance prévue à partir d'aujourd'hui sans événement (calendarEventId null), propose ${CALENDAR_CREATE_TOOL_NAME} avec son id dans trainingSessionId, son titre, son jour, son heure et sa durée prévue ; une séance sans heure prend la journée entière. Pour une séance dont l'événement n'est plus à son jour ou à son heure, propose ${CALENDAR_UPDATE_TOOL_NAME}.`,
    `Au plus ${max} cartes, dans l'ordre des jours : s'il en reste, dis combien, et que tu proposeras la suite quand il te le demandera.`,
    "Si tu n'as pas accès à l'agenda, dis seulement que la semaine est validée.",
  ].join(' ');
}

/**
 * The instruction of a turn in the conversation `conversationId`, which must be the one of a week
 * of the active program (French 409 otherwise), the session of the turn after a session in that
 * very week; or, for the turn after a week validated, the conversation of its card.
 */
export function trainingTurnPrompt(
  db: Db,
  conversationId: string,
  request: TrainingTurnRequest,
): string {
  if (request.reason === 'week-validated') {
    return weekValidatedPrompt(db, conversationId, request.actionId);
  }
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
