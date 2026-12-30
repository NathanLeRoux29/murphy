import { TODO_LIST_NAME } from '@murphy/shared';
import type { Db } from '../db/client.js';
import { conflict } from '../errors.js';
import { formatFrenchDate } from '../greetings/dates.js';
import { CALENDAR_EVENTS_TOOL_NAME } from '../tools/calendarEvents.js';
import { LISTS_TOOL_NAME } from '../tools/lists.js';
import { MEALS_TOOL_NAME } from '../tools/meals.js';
import { MEMORY_TOOL_NAME } from '../tools/memory.js';
import { PANTRY_TOOL_NAME } from '../tools/pantry.js';
import { REMINDERS_TOOL_NAME } from '../tools/reminders.js';
import { TRAINING_READ_TOOL_NAME } from '../tools/trainingRead.js';
import { WEB_SEARCH_TOOL_NAME } from '../tools/webSearch.js';

/*
 * The morning briefing (#384): the app launches the turn in the conversation of a day, and the
 * server writes the instruction, in French, that the model reads as the turn ahead of its reply
 * (`promptNote`). The owner never sees it, and it holds the day alone: no text of the owner nor
 * of a page. Murphy reads the rest with its tools, at that moment.
 */

const NOT_A_BRIEFING_CONVERSATION = "Cette discussion n'est pas celle d'un briefing du matin.";

/** The instruction of the briefing of `day` (`YYYY-MM-DD`): the same for the same day. */
export function briefingPrompt(day: string): string {
  return [
    `Le propriétaire ouvre son briefing du matin : rédige le briefing du ${formatFrenchDate(day)} (${day}), pour préparer sa journée.`,
    "Pour ce briefing, ces consignes priment sur les consignes générales (la forme de la réponse, ce qu'il faut lire d'abord) ; si un outil nommé ici ne t'est pas proposé, omets sa rubrique.",
    `Lis d'abord ses données de ce jour-là : son agenda avec ${CALENDAR_EVENTS_TOOL_NAME} (from et to ${day}), sa séance avec ${TRAINING_READ_TOOL_NAME} (part week), ses rappels avec ${REMINDERS_TOOL_NAME} (action list ; garde seulement ceux qui sonnent ce jour-là), sa liste « ${TODO_LIST_NAME} » avec ${LISTS_TOOL_NAME} (action read, list « ${TODO_LIST_NAME} » ; garde seulement ses éléments à faire, et ne lis aucune autre liste : elles ne vont pas dans le briefing), ses repas avec ${MEALS_TOOL_NAME} (action read, start et day ${day}) et son placard avec ${PANTRY_TOOL_NAME} (action read).`,
    `Cherche la météo de ce jour-là avec ${WEB_SEARCH_TOOL_NAME} pour la ville de sa fiche mémoire.`,
    'Écris une ligne par rubrique, son nom en gras (**Météo**, **Agenda**, **Séance**, **Repas**, **Rappels**, **Listes**), et omets les rubriques vides.',
    "La rubrique **Repas** donne le midi et le soir de ce jour-là, puis, s'il y en a, une phrase sur ce qui se prépare à l'avance pour ce jour-là ou le lendemain (advancePrep), sans rien inventer (« Pense à mettre les pois chiches à tremper ce soir pour demain midi. »).",
    "Juste après, s'il y en a, une ligne **À finir vite** donne les produits de expiringSoon, chacun avec son échéance (due) entre parenthèses (« **À finir vite** : yaourts nature (dépassé), courgettes (demain). ») ; rien quand expiringSoon est vide.",
    "Ajoute ensuite 1 ou 2 conseils en texte simple, seulement s'ils sont utiles (« Pluie à midi : ta course passe mieux ce soir. »).",
    `Si sa fiche mémoire ne donne pas sa ville, omets la météo et demande-la à la fin (« Dis-moi ta ville et je te donnerai la météo chaque matin. ») ; quand il te la donne, retiens-la avec ${MEMORY_TOOL_NAME}.`,
    "Si son agenda Google est déconnecté, omets la rubrique Agenda et dis-le en une phrase ; si la recherche web échoue, omets la météo. Aucune autre erreur n'empêche le briefing.",
  ].join(' ');
}

/**
 * The instruction of the turn in the conversation `conversationId`, which must be the one of the
 * briefing of a day (French 409 otherwise).
 */
export function briefingTurnPrompt(db: Db, conversationId: string): string {
  const day = db.briefing.conversationDay(conversationId);
  if (day === undefined) throw conflict(NOT_A_BRIEFING_CONVERSATION);
  return briefingPrompt(day);
}
