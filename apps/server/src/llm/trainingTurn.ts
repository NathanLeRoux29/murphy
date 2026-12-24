import {
  DEFAULT_TRAINING_REVIEW_WEEKDAY,
  MAX_ACTIONS_PER_REPLY,
  programReviewDay,
  programWeekDays,
  programWeekOf,
  type TrainingProgram,
  type TrainingSessionDetail,
  type TrainingTurnConversationResponse,
  type TrainingTurnRequest,
} from '@murphy/shared';
import type { Db } from '../db/client.js';
import { frenchLongDay, SESSION_NOT_FOUND } from '../db/trainingError.js';
import { conflict, invalidRequest, notFound } from '../errors.js';
import { CALENDAR_EVENTS_TOOL_NAME } from '../tools/calendarEvents.js';
import { CALENDAR_CREATE_TOOL_NAME, CALENDAR_UPDATE_TOOL_NAME } from '../tools/calendarWrite.js';
import { trainingToday } from '../tools/trainingCommon.js';
import { TRAINING_PHASES_TOOL_NAME } from '../tools/trainingPhases.js';
import { TRAINING_WEEK_TOOL_NAME } from '../tools/trainingPlan.js';
import { TRAINING_READ_TOOL_NAME } from '../tools/trainingRead.js';
import { TRAINING_SESSION_CHANGE_TOOL_NAME } from '../tools/trainingSession.js';

/*
 * The turns the app launches (#333): the review of the week, the turn after a session, and the
 * one of its pains the morning after (#528). The
 * app names the reason only; the server finds the conversation, of the week or of the session
 * (#449), and writes the instruction, in French, that the model reads as the turn ahead of its
 * reply (`promptNote`). The owner never sees it, and it holds no text the owner or a page wrote
 * (the title of a session, a note): only numbers, a day and an id. Nor any health data: the model
 * reads the feeling with its tools.
 */

const NO_ACTIVE_PROGRAM = "Aucun programme d'entraînement en cours.";
const NOT_A_TRAINING_CONVERSATION =
  "Cette discussion n'est pas celle d'une semaine d'entraînement.";
const PROGRAM_NO_LONGER_ACTIVE =
  "Cette discussion est celle d'un programme qui n'est plus en cours.";
const NOT_THE_SESSION_CONVERSATION = "Cette discussion n'est pas celle de cette séance.";
const NOT_A_VALIDATED_WEEK = "Cette carte n'est pas une semaine validée de cette discussion.";
const NOT_THE_SESSION_PAINS = "Ces douleurs n'ont pas été notées pendant cette séance.";
export const INVALID_TURN = 'Demande de tour invalide.';

/** The day of the week of the review, as the profile has it: Sunday without a profile. */
function reviewWeekday(db: Db): number {
  return db.training.getProfile()?.reviewWeekday ?? DEFAULT_TRAINING_REVIEW_WEEKDAY;
}

/**
 * The week a review opened on `today` speaks of: the last one whose review day has come — on
 * Monday morning still the week that just ended, not the one starting, empty yet. The first week
 * before its review day: the review is then a checkpoint (`checkpointPrompt`).
 */
function reviewedWeek(program: TrainingProgram, weekday: number, today: string): number {
  for (let week = programWeekOf(program.startDay, program.weeks, today); week > 1; week--) {
    const day = programReviewDay(program.startDay, week, weekday);
    if (day !== null && day <= today) return week;
  }
  return 1;
}

/**
 * The conversation of a turn, in the active program, and its week: for the review, the
 * conversation « Entraînement · semaine N » of the week it speaks of (`reviewedWeek`, `today` the
 * server's day); for the turn after a session, the conversation of that session (#449), « Séance
 * du jeudi 17 décembre », in its week. Created or found again. A French 404 without an active
 * program, or for a session that is not one of its sessions.
 */
export function trainingTurnConversation(
  db: Db,
  request: TrainingTurnRequest,
  today: string,
): TrainingTurnConversationResponse {
  // The turn after a week validated runs in the conversation of its card: none to find.
  if (request.reason === 'week-validated') throw invalidRequest(INVALID_TURN);
  const program = db.training.activeProgram();
  if (program === undefined) throw notFound(NO_ACTIVE_PROGRAM);
  // The pains of the morning after a session (#528) are spoken of in the session's own.
  if (request.reason === 'session-done' || request.reason === 'pains-morning') {
    const session = db.training.getSession(request.sessionId);
    if (session?.programId !== program.id) throw notFound(SESSION_NOT_FOUND);
    return {
      conversationId: db.training.sessionConversation(session),
      weekNumber: session.weekNumber,
    };
  }
  const weekNumber = reviewedWeek(program, reviewWeekday(db), today);
  return {
    conversationId: db.training.weekConversation({ programId: program.id, weekNumber }),
    weekNumber,
  };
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
 * The instruction of the turn after a session (#449), in the conversation of that very session
 * (French 409 otherwise), of the active program. The conversation is new: Murphy reads with its
 * tools what a conversation of the week held before, the sessions before it and the pains.
 */
function sessionDonePrompt(db: Db, conversationId: string, sessionId: string): string {
  const session = sessionOfConversation(db, conversationId, sessionId);
  const n = String(session.weekNumber);
  return [
    `Le propriétaire vient de noter la séance du ${session.day} (id ${session.id}), dans la semaine ${n}.`,
    `Cette discussion est neuve, propre à cette séance : lis-la avec ${TRAINING_READ_TOOL_NAME} (part week, semaine ${n}), où sont aussi les séances précédentes de la semaine et leurs ressentis, et les douleurs suivies avec ${TRAINING_READ_TOOL_NAME} (part overview).`,
    "Puis réagis en quelques phrases à ce qu'il a fait et à son ressenti.",
    `Seulement si ses réponses le justifient, propose un ajustement de la prochaine séance avec ${TRAINING_SESSION_CHANGE_TOOL_NAME}.`,
  ].join(' ');
}

/**
 * The session `sessionId`, of the active program, whose conversation is `conversationId`: a
 * French 409 otherwise.
 */
function sessionOfConversation(
  db: Db,
  conversationId: string,
  sessionId: string,
): TrainingSessionDetail {
  if (db.training.conversationSession(conversationId) !== sessionId) {
    throw conflict(NOT_THE_SESSION_CONVERSATION);
  }
  const session = db.training.getSession(sessionId);
  // The tools read the active program: a session of an archived one would be read in another.
  if (session === undefined || db.training.activeProgram()?.id !== session.programId) {
    throw conflict(PROGRAM_NO_LONGER_ACTIVE);
  }
  return session;
}

/**
 * The instruction of the turn of the notification of the morning after a session (#528), in the
 * conversation of that session: Murphy asks how the pains noted during it are, naming them and
 * the session. Answered « Moins bien » (the answer handed to the phone's queue, maybe not synced
 * yet), Murphy knows it, never contradicts it from what it reads, and asks what is going on. The pains are named by their ids: their zones, written by the owner,
 * are read with the tools. A pain not noted during the session is a French 409.
 */
function painsMorningPrompt(
  db: Db,
  conversationId: string,
  request: Extract<TrainingTurnRequest, { reason: 'pains-morning' }>,
): string {
  const session = sessionOfConversation(db, conversationId, request.sessionId);
  const noted = new Set(session.painsDuring.map(({ painId }) => painId));
  const painIds = [...new Set(request.painIds)];
  if (!painIds.every((painId) => noted.has(painId))) throw conflict(NOT_THE_SESSION_PAINS);
  const several = painIds.length > 1;
  const n = String(session.weekNumber);
  const day = frenchLongDay(session.day);
  const them = several ? 'les' : 'la';
  const ask =
    request.answer === 'worse'
      ? `Il vient de répondre à la notification du matin que ${several ? 'ces douleurs vont' : 'cette douleur va'} moins bien (sa réponse arrive avec la prochaine synchronisation si elle n'est pas encore là : si le ressenti relu dit autre chose, ne la contredis pas) : en une ou deux phrases, nomme-${them}, rappelle que c'est après la séance du ${day}, et demande-lui ce qui se passe.`
      : `Il a touché la notification du matin qui lui demande comment ${several ? 'elles vont' : 'elle va'} : en une ou deux phrases, demande-lui comment ${several ? 'vont ces douleurs' : 'va cette douleur'} ce matin, en ${them} nommant, et rappelle que c'est après la séance du ${day}.`;
  return [
    `C'est le lendemain matin de la séance du ${day} (${session.day}, id ${session.id}), dans la semaine ${n}, pendant laquelle le propriétaire a noté ${several ? 'les douleurs suivies' : 'la douleur suivie'} ${painIds.join(', ')}.`,
    `Lis ${several ? 'ces douleurs' : 'cette douleur'} avec ${TRAINING_READ_TOOL_NAME} (part overview), et la séance avec ${TRAINING_READ_TOOL_NAME} (part week, semaine ${n}).`,
    ask,
  ].join(' ');
}

/**
 * The instruction of a review opened in the first week before its review day — the first Sunday of
 * a long first week (a program started on a Friday, a Saturday or a Sunday), or a short first week
 * that holds no review day: a checkpoint on these first days, without proposing a week, so that
 * week 2 is not proposed twice. `undefined` for a review of a week whose review day has come, or
 * that is over.
 */
function checkpointPrompt(db: Db, weekNumber: number): string | undefined {
  const program = db.training.activeProgram();
  if (weekNumber !== 1 || program === undefined) return undefined;
  const today = trainingToday(db);
  const { last } = programWeekDays(program.startDay, 1);
  const reviewDay = programReviewDay(program.startDay, 1, reviewWeekday(db));
  if (reviewDay === null ? today > last : today >= reviewDay) return undefined;
  const next =
    reviewDay === null
      ? 'la semaine 2 se prépare en discutant avec lui, la semaine 1 finie'
      : `la semaine 2 viendra au bilan du ${frenchLongDay(reviewDay)}`;
  return [
    `Le propriétaire ouvre le bilan de la semaine 1 de son programme avant son jour : c'est un point d'étape.`,
    `La semaine 1 continue jusqu'au ${frenchLongDay(last)} : lis-la avec ${TRAINING_READ_TOOL_NAME} (part week, semaine 1), puis fais un point rapide sur ces premiers jours, sans proposer de semaine ; ${next}.`,
  ].join(' ');
}

/**
 * The instruction of a turn in the conversation `conversationId`: for the review, the one of a
 * week of the active program (French 409 otherwise); for the turn after a session and the one of
 * its pains the morning after, the one of that session; for the turn after a week validated, the
 * conversation of its card.
 */
export function trainingTurnPrompt(
  db: Db,
  conversationId: string,
  request: TrainingTurnRequest,
): string {
  if (request.reason === 'week-validated') {
    return weekValidatedPrompt(db, conversationId, request.actionId);
  }
  if (request.reason === 'session-done') {
    return sessionDonePrompt(db, conversationId, request.sessionId);
  }
  if (request.reason === 'pains-morning') return painsMorningPrompt(db, conversationId, request);
  const week = db.training.conversationWeek(conversationId);
  if (week === undefined) throw conflict(NOT_A_TRAINING_CONVERSATION);
  // The tools read the active program: a week of an archived one would be read in another.
  if (db.training.activeProgram()?.id !== week.programId) {
    throw conflict(PROGRAM_NO_LONGER_ACTIVE);
  }
  const checkpoint = checkpointPrompt(db, week.weekNumber);
  if (checkpoint !== undefined) return checkpoint;
  const n = String(week.weekNumber);
  const review = [
    `Le propriétaire ouvre le bilan de la semaine ${n} de son programme : fais le bilan de la semaine ${n}.`,
    `Lis-la d'abord avec ${TRAINING_READ_TOOL_NAME} (part week, semaine ${n}), puis dis en quelques lignes ce qui a été fait, sauté ou reporté, et ce que disent les ressentis et les douleurs notés.`,
    `Si le programme a une semaine suivante, propose-la avec ${TRAINING_WEEK_TOOL_NAME}, ajustée selon ce bilan.`,
  ].join(' ');
  return withPhasesOffer(db, conversationId, week.programId, review);
}

/** What the review asks besides, once, of a program whose phases lack their sentence (#471). */
const PHASES_OFFER = `Après le bilan, propose aussi, en une phrase, de décrire les phases du programme (une seule fois ; s’il refuse, n’insiste pas) : la carte de ${TRAINING_PHASES_TOOL_NAME} viendra dans une réponse suivante, s’il accepte, pour garder une seule carte par réponse.`;

/**
 * The offer as the reviews made it before #519, with the card of the phases in the same reply as
 * that of the week: a review that made it keeps it, its turn never run a second time.
 */
const PHASES_OFFER_BEFORE_519 = `Après le bilan, propose aussi de décrire les phases du programme avec ${TRAINING_PHASES_TOOL_NAME} (une seule fois ; s’il refuse, n’insiste pas).`;

/**
 * The instruction of a review, with the offer to describe the phases of the program (#471) the
 * first time a review is opened while one of them has no sentence: noted as made at once
 * (`offerPhasesOnce`), the next reviews never make it again, whatever came of it. The review that
 * made it keeps it, and a review that already ran without it — before it existed — stays
 * without: opened again, its reply interrupted or already given, its instruction is the same, so
 * that the turn is regenerated or refused as answered, never run a second time.
 */
function withPhasesOffer(
  db: Db,
  conversationId: string,
  programId: string,
  review: string,
): string {
  const offered = `${review} ${PHASES_OFFER}`;
  const offeredBefore = `${review} ${PHASES_OFFER_BEFORE_519}`;
  const prompts = [...db.messages.prompts(conversationId).values()];
  if (prompts.includes(offered)) return offered;
  if (prompts.includes(offeredBefore)) return offeredBefore;
  if (prompts.includes(review)) return review;
  return db.training.offerPhasesOnce(programId) ? offered : review;
}
