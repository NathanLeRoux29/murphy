import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  addDays,
  GREETING_PERIODS,
  listNameKey,
  type GreetingPeriod,
  type TrainingExercise,
} from '@murphy/shared';
import { type McpTestServer, startMcpTestServer } from '@murphy/mcp-test-server';
import type { LogStream } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { DRAWINGS_FOLDER } from '../src/exercises/images.js';
import { GREETING_MARKER } from '../src/greetings/instructions.js';
import { SPOKEN_INSTRUCTIONS } from '../src/llm/chatInstructions.js';
import { MIGRATIONS_FOLDER } from '../src/migrations.js';
import { ACTION_PROPOSED } from '../src/tools/proposeAction.js';
import { startServer, type RunningServer } from '../src/start.js';
import { CALENDAR_EVENTS_TOOL_NAME } from '../src/tools/calendarEvents.js';
import {
  CALENDAR_CREATE_TOOL_NAME,
  CALENDAR_DELETE_TOOL_NAME,
  CALENDAR_UPDATE_TOOL_NAME,
} from '../src/tools/calendarWrite.js';
import { DATETIME_TOOL_NAME, localDateTime, serverTimeZone } from '../src/tools/date.js';
import { LISTS_TOOL_NAME } from '../src/tools/lists.js';
import { LISTS_DELETE_TOOL_NAME } from '../src/tools/listsDelete.js';
import { MEMORY_FULL, MEMORY_TOOL_NAME } from '../src/tools/memory.js';
import { REMINDERS_TOOL_NAME } from '../src/tools/reminders.js';
import { REPORT_ISSUE_SECRET, REPORT_ISSUE_TOOL_NAME } from '../src/tools/reportIssue.js';
import { SEARCH_CONVERSATIONS_TOOL_NAME } from '../src/tools/searchConversations.js';
import { SearchError, type SearchService } from '../src/tools/searxng.js';
import { TIMERS_TOOL_NAME } from '../src/tools/timers.js';
import { TRAINING_PHASES_TOOL_NAME } from '../src/tools/trainingPhases.js';
import { TRAINING_PROGRAM_TOOL_NAME } from '../src/tools/trainingPlan.js';
import { TRAINING_READ_TOOL_NAME } from '../src/tools/trainingRead.js';
import { WEB_SEARCH_TOOL_NAME } from '../src/tools/webSearch.js';
import {
  FAKE_GITHUB_OUTAGE_WORD,
  FAKE_GITHUB_REPO,
  FAKE_GITHUB_TOKEN,
  startFakeGithub,
  type FakeGithub,
} from './fakeGithub.js';
import {
  FAKE_GOOGLE_CALENDAR_SCOPE,
  FAKE_GOOGLE_CHANGED_WORD,
  FAKE_GOOGLE_CLIENT_ID,
  FAKE_GOOGLE_CLIENT_SECRET,
  FAKE_GOOGLE_GMAIL_SCOPE,
  FAKE_GOOGLE_OUTAGE_WORD,
  startFakeGoogle,
  type FakeGoogle,
} from './fakeGoogle.js';
import {
  lastUserDocuments,
  lastUserImages,
  startFakeLlm,
  type FakeLlm,
  type FakeLlmOptions,
  type StreamScenario,
} from './fakeLlm.js';
import { fakePageReader } from './fakePageReader.js';
import { fakeRecipeReader } from './fakeRecipeReader.js';
import { type FakeRunner, startFakeRunner } from './fakeRunner.js';
import { e2eAppUpdateRoutes } from './e2eAppUpdates.js';
import { gmailReadScenario, gmailWriteScenario, joinDevisPdf } from './e2eGmail.js';
import { E2E_MCP_HOST, e2eMcpRoutes, mcpScenario } from './e2eMcp.js';
import { e2eTrainingRoutes } from './e2eTraining.js';
import { mcpLocalNetwork } from './mcpLocalNetwork.js';
import {
  e2eMailRoutes,
  e2eTriageAnswer,
  isMailTriageRequest,
  mailTurnScenario,
} from './e2eMailAlerts.js';
import { fakeSearxng } from './fakeSearxng.js';
import { startFakeVoiceService, type FakeVoiceService } from './fakeVoice.js';
import {
  createTestWriteTool,
  TEST_CHANGED_WORD,
  TEST_DISCONNECTED_WORD,
  TEST_GONE_WORD,
  TEST_OUTAGE_WORD,
  TEST_SLOW_WORD,
  TEST_UNAVAILABLE_WORD,
  TEST_WRITE_TOOL_NAME,
} from './testWriteTool.js';

/** The models the fake voice services list, as the real ones would. */
const E2E_STT_MODEL = 'faux-whisper';
const E2E_TTS_MODEL = 'faux-qwen3-tts';

/** The access code the end-to-end flows type in Réglages: a test value, never a real code. */
export const E2E_ACCESS_TOKEN = 'code-de-test-bout-en-bout';

const REPLY_CHUNKS = ['Bonjour, ', 'ici Murphy. ', 'Ceci est une réponse de test.'];
/** Murphy's reply to every message: what the flows wait for on screen. */
export const E2E_REPLY = REPLY_CHUNKS.join('');
/** Slow enough for the reply to be seen streaming on the phone. */
const CHUNK_DELAY_MS = 150;

/**
 * The morning briefing of the day the fake model writes (#384), a few headings and a tip: no city
 * in its memory card, so no weather, and the question of the city at the end.
 */
const BRIEFING_CHUNKS = [
  '**Agenda** : réunion d’équipe à 10 h.\n\n',
  '**Séance** : footing de 40 minutes.\n\n',
  '**Listes** : 2 éléments dans « À faire ».\n\n',
  'Pars un peu plus tôt pour ta réunion.\n\n',
  'Dis-moi ta ville et je te donnerai la météo chaque matin.',
];
export const E2E_BRIEFING_REPLY = BRIEFING_CHUNKS.join('');
/** What the instruction of the briefing holds, read in a note of the server only. */
const BRIEFING_INSTRUCTION_MARK = 'rédige le briefing du';
const TITLE_WORDS = 3;

/**
 * Words that make the fake model search the web, wherever they stand in the message, whatever
 * their case: ASCII only, typed as is by the flows.
 */
export const E2E_SEARCH_TRIGGER = 'cherche sur internet';
const SEARCH_ARGUMENTS = JSON.stringify({ query: 'recette de crêpes' });
const SEARCH_REPLY_CHUNKS = ['Selon une recette fictive, ', 'la pâte repose une heure [1].'];
/**
 * Murphy's reply once the search results came: it cites the first of the two sources only, so
 * the app shows « 1 source ».
 */
export const E2E_SEARCH_REPLY = SEARCH_REPLY_CHUNKS.join('');

/**
 * How long each web search of the e2e server takes by default: the status line « Murphy feuillette
 * le web… » stays long enough for the flows to see it on a slow emulator.
 */
export const E2E_SEARCH_DELAY_MS = 6000;
/** A query holding this word makes the fake SearXNG of the e2e server break down. */
const SEARCH_OUTAGE_WORD = 'panne';
/**
 * Words that make the fake model search the web while the fake SearXNG is down, wherever they
 * stand in the message, whatever their case: ASCII only, typed as is by the flows. The step fails.
 */
export const E2E_SEARCH_OUTAGE_TRIGGER = 'cherche sur internet en panne';
const SEARCH_OUTAGE_ARGUMENTS = JSON.stringify({
  query: `recette de crêpes en ${SEARCH_OUTAGE_WORD}`,
});
/** Murphy's reply when the web search broke down: it cites nothing. */
export const E2E_SEARCH_FAILED_REPLY = "Je n'ai pas pu chercher sur internet, réessaie plus tard.";

/**
 * Words that make the fake model take two steps, wherever they stand in the message, whatever
 * their case: ASCII only, typed as is by the flows. It reads the clock (too quick for the status
 * line), then searches the web like `E2E_SEARCH_TRIGGER`, and gets `E2E_SEARCH_REPLY`. They come
 * before the search triggers: a message holding both reads the clock first.
 */
export const E2E_STEPS_TRIGGER = 'prends ton temps';

/**
 * Words that make the fake model search the earlier conversations for « crêpes », wherever they
 * stand in the message, whatever their case: ASCII only, typed as is by the flows.
 */
export const E2E_CONVERSATION_SEARCH_TRIGGER = 'cherche dans nos discussions';
const CONVERSATION_SEARCH_ARGUMENTS = JSON.stringify({ query: 'crêpes' });
const CONVERSATION_SEARCH_REPLY_CHUNKS = ['On en avait parlé : ', 'une recette de crêpes [1].'];
/** Murphy's reply once the search found an earlier conversation: it cites the first excerpt. */
export const E2E_CONVERSATION_SEARCH_REPLY = CONVERSATION_SEARCH_REPLY_CHUNKS.join('');
/** Murphy's reply when the search found nothing: it cites nothing. */
export const E2E_CONVERSATION_NOT_FOUND_REPLY = 'Je ne retrouve pas cette discussion.';

/**
 * Words that make the fake model remember `E2E_FACT`, wherever they stand in the message, whatever
 * their case: ASCII only, typed as is by the flows. On a full card, the memory refuses it: the
 * fake model then replaces the first fact of the card (`f1`) with it.
 */
export const E2E_REMEMBER_TRIGGER = 'retiens que';
/** The fact the fake model remembers. */
export const E2E_FACT = 'Aime les crêpes';
/** Words that make the fake model update the first fact of the card (`f1`) to `E2E_UPDATED_FACT`. */
export const E2E_UPDATE_TRIGGER = 'mets a jour';
export const E2E_UPDATED_FACT = 'Aime les crêpes au sucre';
/** Words that make the fake model forget the first fact of the card (`f1`). */
export const E2E_FORGET_TRIGGER = 'oublie ca';
/** Words that make the fake model try to remember a door code, which the memory refuses. */
export const E2E_SECRET_TRIGGER = 'retiens mon code';
const SECRET_FACT = 'Code de la porte : 4821';
export {
  E2E_GMAIL_DEVIS_REPLY,
  E2E_GMAIL_DEVIS_TRIGGER,
  E2E_GMAIL_DRAFT_BODY,
  E2E_GMAIL_DRAFT_TRIGGER,
  E2E_GMAIL_FAILED_REPLY,
  E2E_GMAIL_SEND_BODY,
  E2E_GMAIL_SEND_TRIGGER,
  E2E_GMAIL_UNREAD_REPLY,
  E2E_GMAIL_UNREAD_TRIGGER,
  E2E_GMAIL_WRITE_REPLY,
} from './e2eGmail.js';
export {
  E2E_IMPORTANT_MAIL,
  E2E_IMPORTANT_MAIL_ROUTE,
  E2E_MAIL_BATCH_ROUTE,
  E2E_MAIL_TURN_REPLY,
} from './e2eMailAlerts.js';

/** Murphy's reply once the memory took the change. */
export const E2E_MEMORY_REPLY = "C'est noté.";
/** Murphy's reply when the memory refused the fact. */
export const E2E_MEMORY_REFUSED_REPLY = "Je ne l'ai pas noté : je ne garde jamais de code.";

/**
 * Words that make the fake model read the agenda with `calendar_events`, wherever they stand in
 * the message, whatever their case: ASCII only, typed as is by the flows. The fake Google holds
 * its events on a fixed day, the one the call asks for.
 */
export const E2E_CALENDAR_TRIGGER = 'qu est ce que j ai demain';
/**
 * Words that make it read the agenda on a server whose connection Google no longer knows: the
 * tool fails as disconnected, and the step fails with it.
 */
export const E2E_CALENDAR_DISCONNECTED_TRIGGER = 'ton agenda marche encore';
/**
 * The day the fake Google holds the events of the reading on, and that the reading call asks for:
 * the creations of the scenarios write there too, on slots that only cross the musculation, the
 * overlap the creation card must say.
 */
const E2E_CALENDAR_DAY = '2026-01-15';
/**
 * The day of the event dedicated to the modification, and the day of the creation that breaks
 * down: each scenario of the agenda has its own events, on days that never cross, so that the
 * flows do not depend on the order they run in, nor on what their own previous pass left behind.
 */
const E2E_CALENDAR_UPDATE_DAY = '2026-01-22';
const E2E_CALENDAR_OUTAGE_DAY = '2026-01-21';
/** The day of the three creations proposed at once (#314), a Friday no other scenario writes on. */
const E2E_CALENDAR_SEVERAL_DAY = '2026-01-23';
/** Murphy's reply once the agenda was read: the events of the fixed day, agenda named. */
export const E2E_CALENDAR_REPLY =
  'Je vois ta journée : repas de famille toute la journée (Famille), rappel à 8 h (Famille), ' +
  'musculation à 9 h (Agenda principal), réunion de quartier à 18 h (Agenda principal).';
/** Murphy's reply when the agenda is disconnected: it sends the owner back to the PC. */
export const E2E_CALENDAR_DISCONNECTED_REPLY =
  "Je n'ai pas accès à ton agenda en ce moment : reconnecte-le depuis le PC.";
/** Murphy's reply when the agenda could not be read for another reason. */
const E2E_CALENDAR_FAILED_REPLY = "Je n'ai pas pu regarder ton agenda, réessaie plus tard.";

/**
 * Words that make the fake model propose an event to create, wherever they stand in the message,
 * whatever their case: ASCII only, typed as is by the flows. It reads the agenda of the fixed day
 * first (the card must say what the event would overlap), then proposes the creation. The longer
 * triggers come first: a shorter one holds inside a longer one.
 */
export const E2E_CALENDAR_CREATE_TRIGGER = 'ajoute un rendez vous';
/** The creation overlaps the musculation of the fixed day: the card says it. */
export const E2E_CALENDAR_CREATE_OVERLAP_TRIGGER = 'ajoute un rendez vous qui chevauche';
/**
 * Words that make the fake model propose the sport every Thursday from the fixed day on, 18 h –
 * 21 h 30, an event that repeats: the card says the repetition, and that its first occurrence
 * overlaps the meeting of the neighbourhood.
 */
export const E2E_CALENDAR_CREATE_REPEAT_TRIGGER = 'ajoute le sport chaque jeudi';
/**
 * Words that make the fake model propose three events at once on a Friday (#314), in one step of
 * three calls: the garagiste at 14 h, the dentist at 14 h 30 (its card cites the garagiste,
 * « proposition 1 »), the sport at 18 h. The day is read first.
 */
export const E2E_CALENDAR_CREATE_SEVERAL_TRIGGER = 'cale trois rendez vous';
/** The titles of the three events, forgotten before each pass: none of them is left behind. */
const E2E_SEVERAL_TITLES = ['Garagiste', 'Dentiste', 'Sport'] as const;
/** Murphy's reply once the three cards are proposed: how many, and what overlaps. */
export const E2E_CALENDAR_SEVERAL_REPLY =
  'Je te propose trois rendez-vous : le dentiste chevauche le garagiste, je l’ai signalé sur sa carte.';
/**
 * The title of the creation holds the word that makes the fake Google fail the first creation:
 * « Réessayer » then creates it, once.
 */
export const E2E_CALENDAR_CREATE_OUTAGE_TRIGGER = 'ajoute un rendez vous en panne';
/**
 * Words that make the fake model propose to move the natation later, the event dedicated to the
 * modification, on its own day. With `E2E_CALENDAR_CHANGED_WORD` in the message, the new title
 * holds the word that makes the fake Google change the event elsewhere before the first attempt:
 * « Revoir » then reopens the card.
 */
export const E2E_CALENDAR_UPDATE_TRIGGER = 'avance la natation';
/** The word the flows put in the message to make the change refused once, changed elsewhere. */
export const E2E_CALENDAR_CHANGED_WORD = 'change42';
/**
 * Words that make the fake model propose to delete the holidays of the fixed days (a plain
 * event), then one occurrence of the workshop (an event that repeats).
 */
export const E2E_CALENDAR_DELETE_TRIGGER = 'supprime les vacances';
export const E2E_CALENDAR_DELETE_OCCURRENCE_TRIGGER = 'supprime un atelier';
/** Murphy's reply once a write of the agenda was proposed: nothing is done yet. */
export const E2E_CALENDAR_WRITE_REPLY =
  'Je te propose cette écriture dans ton agenda : relis-la sur la carte, puis confirme-la ou annule-la.';
/** Murphy's reply when the write could not be proposed. */
const E2E_CALENDAR_WRITE_REFUSED_REPLY = 'Je ne peux pas te proposer cette écriture.';

/**
 * Words that make the fake model add two items to the Courses list, wherever they stand in the
 * message, whatever their case: ASCII only, typed as is by the flows. It reads the lists first,
 * then creates the Courses list if no run left one, then adds: the scenario stays the same
 * whatever the passes left behind.
 */
export const E2E_LISTS_ADD_TRIGGER = 'ajoute du lait a ma liste';
const LISTS_LIST_ARGUMENTS = JSON.stringify({ action: 'list' });
const LISTS_CREATE_ARGUMENTS = JSON.stringify({ action: 'create', list: 'Courses' });
const LISTS_ADD_ARGUMENTS = JSON.stringify({
  action: 'add',
  list: 'Courses',
  items: ['Lait', 'Beurre'],
});
/** Murphy's reply once the items were added: the card of the action says the rest. */
export const E2E_LISTS_ADD_REPLY = 'C’est noté, ta liste de courses est à jour.';
/** Murphy's reply when an action on the lists was refused. */
const E2E_LISTS_REFUSED_REPLY = 'Je n’ai pas pu toucher à ta liste.';

/**
 * Words that make the fake model propose to delete the whole Courses list, its items with it:
 * the owner confirms it on the card.
 */
export const E2E_LISTS_DELETE_TRIGGER = 'supprime ma liste de courses';
const LISTS_DELETE_ARGUMENTS = JSON.stringify({ list: 'Courses' });
/** Murphy's reply once the deletion was proposed: the card asks the owner. */
export const E2E_LISTS_DELETE_REPLY = 'Je te propose de la supprimer : confirme sur la carte.';

/**
 * Words that make the fake model create a reminder « Prendre les vitamines » every day at 08:00,
 * from tomorrow on, in the time zone of the server: never a day gone by, whatever the hour of the
 * run. A pass may leave one more: reminders may share a text.
 */
export const E2E_REMINDER_REPEAT_TRIGGER = 'rappelle moi chaque matin';
/** Murphy's reply once the reminder was created: the card says the rest. */
export const E2E_REMINDER_REPEAT_REPLY = 'C’est noté, je te le rappellerai chaque matin.';
/** Words that make the fake model launch a ten-minute timer for the pasta. */
export const E2E_TIMER_TRIGGER = 'lance un minuteur';
const TIMER_ARGUMENTS = JSON.stringify({ action: 'start', minutes: 10, label: 'Pâtes' });
/** Murphy's reply once the timer runs: the card counts down. */
export const E2E_TIMER_REPLY = 'C’est parti pour dix minutes.';
/** Words of a reminder without an hour: the fake model asks for it, and creates nothing. */
export const E2E_REMINDER_VAGUE_TRIGGER = 'rappelle moi d appeler le garage';
/** Murphy's question when the hour of a reminder is missing. */
export const E2E_REMINDER_HOUR_QUESTION = 'À quelle heure veux-tu que je te le rappelle ?';
/** Murphy's reply when the reminders or the timers refused. */
const E2E_REMINDERS_REFUSED_REPLY = 'Je n’ai pas pu toucher à tes rappels.';

/** The creation of the reminder of every morning, from tomorrow on, on the server's day. */
function reminderRepeatArguments(): string {
  const tomorrow = addDays(localDateTime(new Date(), serverTimeZone()).day, 1);
  return JSON.stringify({
    action: 'create',
    text: 'Prendre les vitamines',
    day: tomorrow,
    time: '08:00',
    repeat: 'daily',
  });
}

/**
 * Words that make the fake model propose a training program on the card « Créer le programme »,
 * wherever they stand in the message, whatever their case: ASCII only, typed as is by the flows.
 * The program starts today, on the server's day, its sessions in its first week: the card is
 * never refused for a day past, whatever the day of the run. Proposed again, it archives the one
 * a previous pass created, which the card says: the scenario never fails on what passes left.
 */
export const E2E_TRAINING_PROGRAM_TRIGGER = 'construis mon programme';
/** Murphy's reply once the program was proposed: the card says the rest. */
export const E2E_TRAINING_PROGRAM_REPLY =
  'Voici ce que je te propose. On commence doucement : 3 semaines de reprise avant d’augmenter.';
/**
 * What each phase of the program of the fake model works on (#470): a program proposed always
 * says it; the app shows it under each phase.
 */
export const E2E_TRAINING_PHASE_FOCUS = {
  reprise: 'Courir sans douleur trois fois par semaine et renforcer le genou.',
  developpement:
    'On monte le volume de course d’environ 10 % par semaine, une semaine plus légère sur quatre.',
  affutage: 'On baisse le volume avant le trail, en gardant un peu d’intensité.',
} as const;
/** Murphy's reply when the program was refused. */
const E2E_TRAINING_REFUSED_REPLY = 'Je n’ai pas pu te proposer de programme.';

/**
 * Words that make the fake model propose `training_phases_describe` (#471), on the card
 * « Compléter le programme », wherever they stand in the message, whatever their case and their
 * accents: typed as is by the flows, or « Décris les phases… » as the button of the app sends it
 * (`TRAINING_DESCRIBE_PHASES_MESSAGE`). It describes the phases of the program of the fake model
 * (weeks 1, 4 and 11) with other sentences than its own: refused for any other program.
 */
export const E2E_TRAINING_PHASES_TRIGGER = 'decris les phases';
/** The other sentences of the phases, which the card shows, then the program once validated. */
export const E2E_TRAINING_PHASES_FOCUS = {
  reprise: 'On réhabitue le corps : course facile avec un peu de marche, renfo léger du genou.',
  developpement:
    'On monte le volume de course d’environ 10 % par semaine, avec du fractionné court.',
  affutage:
    'On baisse le volume pour arriver frais, en gardant quelques passages à l’allure visée.',
} as const;
/** Murphy's reply once the card was proposed: the card says the rest. */
export const E2E_TRAINING_PHASES_REPLY =
  'Voici ce que chaque phase travaille, d’après ton objectif et ce qu’on a fait jusqu’ici.';
/** Murphy's reply when the card was refused: no program, or another one. */
export const E2E_TRAINING_PHASES_REFUSED_REPLY = 'Je n’ai pas pu décrire les phases du programme.';

/** The arguments of `training_phases_describe` the fake model sends. */
const TRAINING_PHASES_ARGUMENTS = JSON.stringify({
  phases: [
    { startWeek: 1, focus: E2E_TRAINING_PHASES_FOCUS.reprise },
    { startWeek: 4, focus: E2E_TRAINING_PHASES_FOCUS.developpement },
    { startWeek: 11, focus: E2E_TRAINING_PHASES_FOCUS.affutage },
  ],
});

/** Whether the last message of the owner asks for the phases described, whatever its accents. */
const asksForPhases = (body: unknown) =>
  listNameKey(lastUserText(body)).includes(E2E_TRAINING_PHASES_TRIGGER);

/**
 * The one entry of the catalog of the e2e server: the squat of the program the fake model
 * proposes points to it, so that the session's screen opens its sheet. Murphy plans only entries
 * with their drawings (#394): it has two, drawn here (`E2E_SQUAT_DRAWINGS`), nothing downloaded.
 */
export const E2E_SQUAT_EXERCISE_ID = '6b0e3c1a-2f4d-4e8b-9a7c-5d1e2f3a4b5c';
const E2E_SQUAT_START = `${DRAWINGS_FOLDER}/squat-avec-halteres-start.svg`;
const E2E_SQUAT_END = `${DRAWINGS_FOLDER}/squat-avec-halteres-end.svg`;
const E2E_SQUAT_EXERCISE: TrainingExercise = {
  id: E2E_SQUAT_EXERCISE_ID,
  slug: 'squat-avec-halteres',
  name: 'Squat avec haltères',
  translated: true,
  primaryMuscles: ['quadriceps'],
  secondaryMuscles: ['fessiers'],
  equipment: ['haltères'],
  level: 'beginner',
  source: 'everkinetic',
  steps: [
    'Debout, pieds écartés de la largeur des hanches, un haltère dans chaque main.',
    'Descends en poussant les hanches vers l’arrière, le dos droit.',
    'Remonte en poussant dans les talons.',
  ],
  mistakes: ['Laisser les genoux rentrer vers l’intérieur.'],
  images: { start: E2E_SQUAT_START, end: E2E_SQUAT_END },
  license: 'CC BY-SA 4.0',
};

/** A drawing as the catalog serves it: the white sheet, the figure in grey, `height` tall. */
function e2eDrawing(height: number): string {
  return (
    '<svg width="194pt" height="300pt" viewBox="0 0 194 300" xmlns="http://www.w3.org/2000/svg">' +
    '<g fill="#FFF"><path d="M0 0h194v300H0V0"/></g>' +
    `<g fill="#333"><path d="M82 ${String(280 - height)}h30v${String(height)}H82z"/></g>` +
    '</svg>'
  );
}

/** The two drawings of the squat, by their path in the data folder: standing, then down. */
const E2E_SQUAT_DRAWINGS: readonly (readonly [string, string])[] = [
  [E2E_SQUAT_START, e2eDrawing(240)],
  [E2E_SQUAT_END, e2eDrawing(150)],
];

/** The arguments of the program the fake model proposes, from `today` (`YYYY-MM-DD`). */
function trainingProgramArguments(today: string): string {
  return JSON.stringify({
    title: 'Remise en forme → trail 25 km',
    goal: 'Courir un trail de 25 km',
    startDay: today,
    weeks: 12,
    phases: [
      { name: 'Reprise', startWeek: 1, endWeek: 3, focus: E2E_TRAINING_PHASE_FOCUS.reprise },
      {
        name: 'Développement',
        startWeek: 4,
        endWeek: 10,
        focus: E2E_TRAINING_PHASE_FOCUS.developpement,
      },
      { name: 'Affûtage', startWeek: 11, endWeek: 12, focus: E2E_TRAINING_PHASE_FOCUS.affutage },
    ],
    profile: {
      goal: 'Courir un trail de 25 km',
      goalDay: null,
      level: 'beginner',
      equipment: ['salle', 'haltères'],
      availability: {
        sessionsPerWeek: 3,
        maxWeekdayMinutes: 60,
        maxWeekendMinutes: 90,
        excludedWeekdays: [3],
      },
      reviewWeekday: 0,
      reviewTime: '19:00',
    },
    sessions: [
      {
        type: 'gym',
        title: 'Salle · bas du corps',
        day: addDays(today, 1),
        time: '18:30',
        plannedMinutes: 60,
        why: 'Le renfo du genou.',
        exercises: [
          {
            exerciseId: E2E_SQUAT_EXERCISE_ID,
            name: 'Squat avec haltères',
            sets: 3,
            reps: 10,
            durationSeconds: null,
            loadKg: 12,
            restSeconds: 90,
            painTip: 'Descends tant que le genou reste sous 3/10.',
          },
        ],
        runBlocks: [],
      },
      {
        type: 'run',
        title: 'Footing',
        day: addDays(today, 3),
        time: null,
        plannedMinutes: 40,
        why: null,
        exercises: [],
        runBlocks: [
          {
            label: 'Footing',
            durationSeconds: 2400,
            distanceMeters: null,
            repetitions: null,
            paceMinSecondsPerKm: 390,
            paceMaxSecondsPerKm: 420,
            expectedFeeling: 'Tu peux parler',
          },
        ],
      },
    ],
    painZones: ['Genou droit'],
  });
}

/**
 * How long each listing of the events of the fake Google takes: every read of the agenda goes
 * through it, so the status line « Murphy regarde ton agenda… » stays long enough for the flows
 * to see it before the reply comes. Three seconds: the line shows for that long, with a margin
 * for a slow emulator.
 */
export const E2E_CALENDAR_DELAY_MS = 3000;

/**
 * Murphy's reply to a message said aloud (`spoken: true`, #412), short and plain: what the flows
 * of the hands-free mode wait for, instead of `E2E_REPLY`. A written message after it gets
 * `E2E_REPLY` again.
 */
export const E2E_SPOKEN_REPLY = 'Bonjour, ici Murphy, je te réponds à voix haute.';

/**
 * Murphy's reply said aloud after it proposed a card (any card): one sentence that sums it up,
 * then « Je confirme ? », as the rules of a reply to be heard ask.
 */
export const E2E_SPOKEN_CARD_REPLY = 'Je te propose une carte de test. Je confirme ?';

/**
 * Words that make the fake model propose `E2E_NOTE` through the test write tool, wherever they
 * stand in the message, whatever their case: ASCII only, typed as is by the flows.
 */
export const E2E_ACTION_TRIGGER = 'propose une note';
/**
 * Words that make it propose the same note, its title naming what the test tool does with it:
 * a breakdown at the first confirmation (`E2E_ACTION_OUTAGE_TRIGGER`), an access withdrawn
 * (`…_DISCONNECTED_TRIGGER`), a change made elsewhere (`…_CHANGED_TRIGGER`, whose review the
 * owner may ask for), a note no longer there (`…_GONE_TRIGGER`), a card the service cannot
 * build (`…_UNAVAILABLE_TRIGGER`, nothing proposed), a card that takes its time
 * (`…_ASYNC_TRIGGER`).
 */
export const E2E_ACTION_OUTAGE_TRIGGER = 'propose une note en panne';
export const E2E_ACTION_DISCONNECTED_TRIGGER = 'propose une note deconnectee';
export const E2E_ACTION_CHANGED_TRIGGER = 'propose une note change';
export const E2E_ACTION_GONE_TRIGGER = 'propose une note disparue';
export const E2E_ACTION_UNAVAILABLE_TRIGGER = 'propose une note indisponible';
export const E2E_ACTION_ASYNC_TRIGGER = 'propose une note lente';
/** A card the owner may review, whose target is no longer there when they ask for the review. */
export const E2E_ACTION_REVIEW_GONE_TRIGGER = 'propose une note change disparue';
/** The note the fake model proposes. */
export const E2E_NOTE = { title: 'Courses', body: 'Lait, beurre et farine.' };
/** Murphy's reply once the note is proposed: nothing is done yet. */
export const E2E_ACTION_REPLY = 'Je te propose cette note : confirme-la ou annule-la.';
/** Murphy's reply when the note could not be proposed. */
const ACTION_REFUSED_REPLY = 'Je ne peux pas te proposer de note.';

/**
 * Words that make the fake model propose `E2E_BUG` through `report_issue`, wherever they stand in
 * the message, whatever their case: ASCII only, typed as is by the flows.
 */
export const E2E_BUG_TRIGGER = 'signale un bug';
/**
 * Words that make it propose the same bug, its title naming a breakdown: the fake GitHub fails
 * the first creation (`FAKE_GITHUB_OUTAGE_WORD`), then « Réessayer » creates it, once.
 */
export const E2E_BUG_OUTAGE_TRIGGER = 'signale un bug en panne';
/** Words that make it propose a bug whose text holds a door code: the proposal is refused. */
export const E2E_ISSUE_SECRET_TRIGGER = 'signale un bug avec mon code';
/** Words that make it propose `E2E_IDEA` through `report_issue`. */
export const E2E_IDEA_TRIGGER = 'propose une idee';
/** The bug the fake model proposes. */
export const E2E_BUG = {
  kind: 'bug',
  title: 'fix(mobile): le bouton Envoyer reste grisé',
  body: "Le bouton Envoyer reste grisé après l'envoi d'un message.\nAttendu : il redevient actif dès la réponse.",
  scope: 'mobile',
};
/** The idea the fake model proposes. */
export const E2E_IDEA = {
  kind: 'feature',
  title: 'feat(server): un rappel le matin',
  body: 'Murphy pourrait rappeler le matin ce qui est prévu dans la journée.',
  scope: 'server',
};
/** Murphy's reply once the issue is proposed: nothing is created yet. */
export const E2E_ISSUE_REPLY = 'Je te propose cette issue : relis-la, puis crée-la ou annule-la.';
/** Murphy's reply when the issue was refused for a secret. */
export const E2E_ISSUE_REFUSED_REPLY =
  'Je ne peux pas proposer cette issue : elle contient ce qui ressemble à un code, et le dépôt est public.';

/** The call of `report_issue` a message asks for, if any. */
function issueRequest(body: unknown): StreamScenario | undefined {
  let issue;
  if (asksFor(body, E2E_ISSUE_SECRET_TRIGGER)) {
    issue = { ...E2E_BUG, body: `${E2E_BUG.body}\nLe code de la porte : 4821.` };
  } else if (asksFor(body, E2E_BUG_OUTAGE_TRIGGER)) {
    issue = { ...E2E_BUG, title: `fix(mobile): ${FAKE_GITHUB_OUTAGE_WORD} du bouton Envoyer` };
  } else if (asksFor(body, E2E_BUG_TRIGGER)) {
    issue = E2E_BUG;
  } else if (asksFor(body, E2E_IDEA_TRIGGER)) {
    issue = E2E_IDEA;
  } else {
    return undefined;
  }
  return {
    kind: 'toolCalls',
    calls: [{ name: REPORT_ISSUE_TOOL_NAME, arguments: JSON.stringify(issue) }],
  };
}

/** The answer after `report_issue`: the issue proposed, refused for a secret, or not proposed. */
function afterIssue(result: unknown): StreamScenario {
  const { ok, error } = (typeof result === 'object' && result !== null ? result : {}) as {
    ok?: unknown;
    error?: unknown;
  };
  if (ok === true) return { kind: 'stream', chunks: [E2E_ISSUE_REPLY] };
  if (error === REPORT_ISSUE_SECRET) return { kind: 'stream', chunks: [E2E_ISSUE_REFUSED_REPLY] };
  return { kind: 'stream', chunks: [ACTION_REFUSED_REPLY] };
}

/** The call of the test write tool a message asks for, if any. */
function actionRequest(body: unknown): StreamScenario | undefined {
  if (!asksFor(body, E2E_ACTION_TRIGGER)) return undefined;
  // The longest trigger first: a shorter one holds inside a longer one.
  const title = asksFor(body, E2E_ACTION_REVIEW_GONE_TRIGGER)
    ? `${E2E_NOTE.title} ${TEST_CHANGED_WORD} ${TEST_GONE_WORD}`
    : asksFor(body, E2E_ACTION_OUTAGE_TRIGGER)
      ? `${E2E_NOTE.title} en ${TEST_OUTAGE_WORD}`
      : asksFor(body, E2E_ACTION_DISCONNECTED_TRIGGER)
        ? `${E2E_NOTE.title} ${TEST_DISCONNECTED_WORD}`
        : asksFor(body, E2E_ACTION_CHANGED_TRIGGER)
          ? `${E2E_NOTE.title} ${TEST_CHANGED_WORD}`
          : asksFor(body, E2E_ACTION_GONE_TRIGGER)
            ? `${E2E_NOTE.title} ${TEST_GONE_WORD}`
            : asksFor(body, E2E_ACTION_UNAVAILABLE_TRIGGER)
              ? `${E2E_NOTE.title} ${TEST_UNAVAILABLE_WORD}`
              : asksFor(body, E2E_ACTION_ASYNC_TRIGGER)
                ? `${E2E_NOTE.title} ${TEST_SLOW_WORD}`
                : E2E_NOTE.title;
  const note = { ...E2E_NOTE, title };
  return {
    kind: 'toolCalls',
    calls: [{ name: TEST_WRITE_TOOL_NAME, arguments: JSON.stringify(note) }],
  };
}

/** A call of the lists tool, its arguments as the model writes them. */
function listsCall(args: string): StreamScenario {
  return { kind: 'toolCalls', calls: [{ name: LISTS_TOOL_NAME, arguments: args }] };
}

/** The answer after a result of the lists tool: the next step of the adding, or refused. */
function afterLists(result: unknown): StreamScenario {
  const { ok, value } = (typeof result === 'object' && result !== null ? result : {}) as {
    ok?: unknown;
    value?: { action?: unknown; lists?: { untrustedName?: unknown }[] };
  };
  if (ok !== true) return { kind: 'stream', chunks: [E2E_LISTS_REFUSED_REPLY] };
  // The names come under `untrusted…` keys, as the model reads them.
  if (value?.action === 'listed') {
    const courses = (value.lists ?? []).some((list) => list.untrustedName === 'Courses');
    return listsCall(courses ? LISTS_ADD_ARGUMENTS : LISTS_CREATE_ARGUMENTS);
  }
  if (value?.action === 'created') return listsCall(LISTS_ADD_ARGUMENTS);
  if (value?.action === 'added') return { kind: 'stream', chunks: [E2E_LISTS_ADD_REPLY] };
  return { kind: 'stream', chunks: [E2E_LISTS_REFUSED_REPLY] };
}

/** The answer after the test write tool: the note proposed, or not. */
function afterAction(result: unknown): StreamScenario {
  const { ok } = (typeof result === 'object' && result !== null ? result : {}) as { ok?: unknown };
  return { kind: 'stream', chunks: [ok === true ? E2E_ACTION_REPLY : ACTION_REFUSED_REPLY] };
}

/** The answer after a result of `calendar_events`: the agenda read, disconnected, or broken. */
function afterCalendar(result: unknown): StreamScenario {
  const { ok, error } = (typeof result === 'object' && result !== null ? result : {}) as {
    ok?: unknown;
    error?: unknown;
  };
  if (ok === true) return { kind: 'stream', chunks: [E2E_CALENDAR_REPLY] };
  if (typeof error === 'string' && error.includes('disconnected')) {
    return { kind: 'stream', chunks: [E2E_CALENDAR_DISCONNECTED_REPLY] };
  }
  return { kind: 'stream', chunks: [E2E_CALENDAR_FAILED_REPLY] };
}

/** A call of `calendar_events`, on the day the scenario asks for. */
function calendarCall(day: string = E2E_CALENDAR_DAY): StreamScenario {
  return {
    kind: 'toolCalls',
    calls: [{ name: CALENDAR_EVENTS_TOOL_NAME, arguments: JSON.stringify({ from: day, to: day }) }],
  };
}

/** The same, over the fixed days: a deletion may name an event of the days after. */
function calendarDaysCall(): StreamScenario {
  return {
    kind: 'toolCalls',
    calls: [
      {
        name: CALENDAR_EVENTS_TOOL_NAME,
        arguments: JSON.stringify({ from: '2026-01-15', to: '2026-01-18' }),
      },
    ],
  };
}

/** What the result of a reading gave: the calendars with their references, and the events. */
interface CalendarRead {
  calendars?: { ref: string; primary: boolean }[];
  events?: { untrustedTitle?: string; eventId: string; recurring?: boolean }[];
}

/** The reference of the primary calendar of a reading; `undefined` without. */
function primaryRefOf(read: CalendarRead): string | undefined {
  return read.calendars?.find(({ primary }) => primary)?.ref;
}

/** The event of a reading that a title names; `undefined` without. */
function eventOf(read: CalendarRead, title: string): { eventId: string } | undefined {
  return read.events?.find(({ untrustedTitle }) => untrustedTitle === title);
}

/**
 * The write of the agenda a message asks for, built from what the reading of the agenda just
 * gave: the reference of the primary calendar, and the identifier of the event it names.
 * `undefined` when the message asks for no write, or the reading gave nothing usable.
 */
function calendarWriteCall(text: string, result: unknown): StreamScenario | undefined {
  const { value } = (typeof result === 'object' && result !== null ? result : {}) as {
    value?: CalendarRead;
  };
  const ref = value === undefined ? undefined : primaryRefOf(value);
  if (ref === undefined) return undefined;
  const lowered = text.toLowerCase();
  // The longer triggers first: a shorter one holds inside a longer one. Each scenario writes on
  // its own day, the one its reading just gave.
  if (lowered.includes(E2E_CALENDAR_CREATE_OUTAGE_TRIGGER)) {
    return createCall({
      title: `Garage en ${FAKE_GOOGLE_OUTAGE_WORD}`,
      start: `${E2E_CALENDAR_OUTAGE_DAY}T10:30`,
      end: `${E2E_CALENDAR_OUTAGE_DAY}T11:30`,
    });
  }
  if (lowered.includes(E2E_CALENDAR_CREATE_OVERLAP_TRIGGER)) {
    return createCall({ title: 'Garagiste', start: '2026-01-15T09:30', end: '2026-01-15T10:30' });
  }
  if (lowered.includes(E2E_CALENDAR_CREATE_SEVERAL_TRIGGER)) {
    const [garagiste, dentiste, sport] = E2E_SEVERAL_TITLES;
    const on = (title: string, start: string, end: string) =>
      createCall({
        title,
        start: `${E2E_CALENDAR_SEVERAL_DAY}T${start}`,
        end: `${E2E_CALENDAR_SEVERAL_DAY}T${end}`,
      }).calls[0];
    return {
      kind: 'toolCalls',
      calls: [
        on(garagiste, '14:00', '15:00'),
        on(dentiste, '14:30', '15:30'),
        on(sport, '18:00', '19:00'),
      ],
    };
  }
  if (lowered.includes(E2E_CALENDAR_CREATE_REPEAT_TRIGGER)) {
    return createCall({
      title: 'Sport',
      start: `${E2E_CALENDAR_DAY}T18:00`,
      end: `${E2E_CALENDAR_DAY}T21:30`,
      repeat: { frequency: 'weekly' },
    });
  }
  if (lowered.includes(E2E_CALENDAR_CREATE_TRIGGER)) {
    return createCall({ title: 'Garagiste', start: '2026-01-15T10:30', end: '2026-01-15T11:30' });
  }
  if (lowered.includes(E2E_CALENDAR_UPDATE_TRIGGER)) {
    const natation = eventOf(value ?? {}, 'Natation');
    if (natation === undefined) return undefined;
    const title = lowered.includes(E2E_CALENDAR_CHANGED_WORD)
      ? `Natation ${FAKE_GOOGLE_CHANGED_WORD}`
      : undefined;
    return {
      kind: 'toolCalls',
      calls: [
        {
          name: CALENDAR_UPDATE_TOOL_NAME,
          arguments: JSON.stringify({
            calendar: ref,
            eventId: natation.eventId,
            start: `${E2E_CALENDAR_UPDATE_DAY}T11:00`,
            end: `${E2E_CALENDAR_UPDATE_DAY}T12:00`,
            ...(title === undefined ? {} : { title }),
          }),
        },
      ],
    };
  }
  if (lowered.includes(E2E_CALENDAR_DELETE_TRIGGER)) {
    const holidays = eventOf(value ?? {}, 'Vacances à la mer');
    if (holidays === undefined) return undefined;
    return deleteCall(holidays.eventId, ref, undefined);
  }
  if (lowered.includes(E2E_CALENDAR_DELETE_OCCURRENCE_TRIGGER)) {
    const workshop = eventOf(value ?? {}, 'Atelier');
    if (workshop === undefined) return undefined;
    return deleteCall(workshop.eventId, ref, 'one');
  }
  return undefined;
}

/** A call of `calendar_create_event`, its times on the fixed day. */
function createCall({
  title,
  start = '2026-01-15T10:30',
  end = '2026-01-15T11:30',
  repeat,
}: {
  title: string;
  start?: string;
  end?: string;
  /** The settings of an event that repeats, as the model gives them. */
  repeat?: { frequency: string };
}): Extract<StreamScenario, { kind: 'toolCalls' }> {
  return {
    kind: 'toolCalls',
    calls: [
      {
        name: CALENDAR_CREATE_TOOL_NAME,
        arguments: JSON.stringify({
          title,
          start,
          end,
          allDay: false,
          ...(repeat === undefined ? {} : { repeat }),
        }),
      },
    ],
  };
}

/** A call of `calendar_delete_event`, on the event a reading named. */
function deleteCall(eventId: string, ref: string, scope: 'one' | undefined): StreamScenario {
  return {
    kind: 'toolCalls',
    calls: [
      {
        name: CALENDAR_DELETE_TOOL_NAME,
        arguments: JSON.stringify({
          calendar: ref,
          eventId,
          ...(scope === undefined ? {} : { scope }),
        }),
      },
    ],
  };
}

/** The answer after a write of the agenda: proposed, or not. */
function afterCalendarWrite(result: unknown): StreamScenario {
  const { ok } = (typeof result === 'object' && result !== null ? result : {}) as { ok?: unknown };
  return {
    kind: 'stream',
    chunks: [ok === true ? E2E_CALENDAR_WRITE_REPLY : E2E_CALENDAR_WRITE_REFUSED_REPLY],
  };
}

/** A call of the memory tool, its arguments as the model writes them. */
function memoryCall(args: Record<string, string>): StreamScenario {
  return {
    kind: 'toolCalls',
    calls: [{ name: MEMORY_TOOL_NAME, arguments: JSON.stringify(args) }],
  };
}

/** The messages of a chat completion request, `[]` if there are none. */
function messagesOf(body: unknown): unknown[] {
  const { messages } = (typeof body === 'object' && body !== null ? body : {}) as {
    messages?: unknown;
  };
  return Array.isArray(messages) ? (messages as unknown[]) : [];
}

/** The text of the last message of the owner, wherever the tools went since. */
function userTextOf(body: unknown): string {
  const last: unknown = messagesOf(body).findLast((message) => roleOf(message) === 'user');
  const { content } = (last ?? {}) as { content?: unknown };
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as unknown[])
    .flatMap((part) => {
      const { type, text } = (typeof part === 'object' && part !== null ? part : {}) as {
        type?: unknown;
        text?: unknown;
      };
      return type === 'text' && typeof text === 'string' ? [text] : [];
    })
    .join('\n');
}

function roleOf(message: unknown): unknown {
  return typeof message === 'object' && message !== null
    ? (message as { role?: unknown }).role
    : undefined;
}

/**
 * The text of the last user message of a chat completion request, or '' if there is none: its
 * text parts, line by line, for a message that carries photos.
 */
function lastUserText(body: unknown): string {
  const last: unknown = messagesOf(body).findLast((message) => roleOf(message) === 'user');
  // The server sends the title prompt as plain text.
  const { content } = (last ?? {}) as { content?: unknown };
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as unknown[])
    .flatMap((part) => {
      const { type, text } = (typeof part === 'object' && part !== null ? part : {}) as {
        type?: unknown;
        text?: unknown;
      };
      return type === 'text' && typeof text === 'string' ? [text] : [];
    })
    .join('\n');
}

/**
 * What the fake model answers to a message that carries documents, whatever its text and its
 * photos: the names of the documents it got.
 */
export function e2eDocumentReply(names: readonly string[]): string {
  return `J’ai lu ${names.join(', ')}`;
}

/** What the fake model answers to a message that carries `count` photos, whatever its text. */
export function e2ePhotoReply(count: number): string {
  return `Je vois ${String(count)} ${count > 1 ? 'photos' : 'photo'}`;
}

/**
 * The result of the tool the request ends with, if the fake model called `name` just before;
 * `undefined` otherwise. After a step of several calls, the result of the first one.
 */
function endingResultOf(body: unknown, name: string): unknown {
  const messages = messagesOf(body);
  // The results of the calls of one step follow their assistant message, one by one.
  let at = messages.length - 1;
  while (at > 0 && roleOf(messages[at]) === 'tool' && roleOf(messages[at - 1]) === 'tool') at -= 1;
  const call = messages[at - 1] as { tool_calls?: unknown } | undefined;
  const result = messages[at] as { content?: unknown } | undefined;
  if (roleOf(result) !== 'tool' || roleOf(call) !== 'assistant') return undefined;
  const calls = Array.isArray(call?.tool_calls) ? (call.tool_calls as unknown[]) : [];
  const called = calls.some(
    (toolCall) => (toolCall as { function?: { name?: unknown } } | null)?.function?.name === name,
  );
  if (!called) return undefined;
  try {
    return typeof result?.content === 'string' ? (JSON.parse(result.content) as unknown) : null;
  } catch {
    return null;
  }
}

/** Whether a result of `search_conversations` holds an excerpt at least. */
function foundExcerpts(result: unknown): boolean {
  const { value } = (typeof result === 'object' && result !== null ? result : {}) as {
    value?: { excerpts?: unknown };
  };
  return Array.isArray(value?.excerpts) && value.excerpts.length > 0;
}

/**
 * The answer after a result of the memory tool: the change taken, a full card (replace the first
 * fact), or a refusal.
 */
function afterMemory(result: unknown): StreamScenario {
  const { ok, error } = (typeof result === 'object' && result !== null ? result : {}) as {
    ok?: unknown;
    error?: unknown;
  };
  if (ok === true) return { kind: 'stream', chunks: [E2E_MEMORY_REPLY] };
  if (error === MEMORY_FULL) {
    return memoryCall({ action: 'remember', text: E2E_FACT, origin: 'said', replaces: 'f1' });
  }
  return { kind: 'stream', chunks: [E2E_MEMORY_REFUSED_REPLY] };
}

/** The call of the memory tool a message asks for, if any. */
function memoryRequest(body: unknown): StreamScenario | undefined {
  if (asksFor(body, E2E_SECRET_TRIGGER)) {
    return memoryCall({ action: 'remember', text: SECRET_FACT, origin: 'said' });
  }
  if (asksFor(body, E2E_REMEMBER_TRIGGER)) {
    return memoryCall({ action: 'remember', text: E2E_FACT, origin: 'said' });
  }
  if (asksFor(body, E2E_UPDATE_TRIGGER)) {
    return memoryCall({ action: 'update', ref: 'f1', text: E2E_UPDATED_FACT, origin: 'said' });
  }
  if (asksFor(body, E2E_FORGET_TRIGGER)) return memoryCall({ action: 'forget', ref: 'f1' });
  return undefined;
}

/** Whether the last message is the owner's, and holds `trigger`, whatever its case. */
function asksFor(body: unknown, trigger: string): boolean {
  return (
    roleOf(messagesOf(body).at(-1)) === 'user' && lastUserText(body).toLowerCase().includes(trigger)
  );
}

/** Whether the request answers the instruction of the morning briefing, a note of the server. */
function isBriefingTurn(body: unknown): boolean {
  const text = lastUserText(body);
  return (
    roleOf(messagesOf(body).at(-1)) === 'user' &&
    text.startsWith('[Server note') &&
    text.includes(BRIEFING_INSTRUCTION_MARK)
  );
}

/** Whether the reply answers a message said aloud: its instructions end with those of #412. */
function isSpokenTurn(body: unknown): boolean {
  const system = messagesOf(body).find((message) => roleOf(message) === 'system') as
    { content?: unknown } | undefined;
  return typeof system?.content === 'string' && system.content.includes(SPOKEN_INSTRUCTIONS);
}

/** Whether a tool of the step that just ended proposed a card to the owner. */
function endingStepProposed(body: unknown): boolean {
  const messages = messagesOf(body);
  let at = messages.length - 1;
  let proposed = false;
  for (; at >= 0 && roleOf(messages[at]) === 'tool'; at -= 1) {
    const { content } = messages[at] as { content?: unknown };
    if (typeof content === 'string' && content.includes(ACTION_PROPOSED)) proposed = true;
  }
  return proposed;
}

/**
 * The reply to a message said aloud: `E2E_SPOKEN_CARD_REPLY` once a card is proposed,
 * `E2E_SPOKEN_REPLY` instead of the usual reply; the calls of tools and the other scenarios
 * unchanged. A written message gets `scenario` as it is.
 */
function spokenReply(body: unknown, scenario: StreamScenario): StreamScenario {
  if (!isSpokenTurn(body) || scenario.kind !== 'stream') return scenario;
  if (endingStepProposed(body)) return { kind: 'stream', chunks: [E2E_SPOKEN_CARD_REPLY] };
  if (scenario.chunks.join('') === E2E_REPLY) return { kind: 'stream', chunks: [E2E_SPOKEN_REPLY] };
  return scenario;
}

/** A call of `web_search`, its arguments as the model writes them. */
function webSearchCall(args: string): StreamScenario {
  return { kind: 'toolCalls', calls: [{ name: WEB_SEARCH_TOOL_NAME, arguments: args }] };
}

/** The answer after a web search: a text citing the first source, or the breakdown. */
function afterSearch(result: unknown): StreamScenario {
  const { ok } = (typeof result === 'object' && result !== null ? result : {}) as { ok?: unknown };
  return ok === true
    ? { kind: 'stream', chunks: SEARCH_REPLY_CHUNKS, chunkDelayMs: CHUNK_DELAY_MS }
    : { kind: 'stream', chunks: [E2E_SEARCH_FAILED_REPLY] };
}

/** The names of the tools the request offers. */
function offeredTools(body: unknown): string[] {
  const tools = (body as { tools?: unknown } | null)?.tools;
  return (Array.isArray(tools) ? tools : []).flatMap((tool) => {
    const name = (tool as { function?: { name?: unknown } } | null)?.function?.name;
    return typeof name === 'string' ? [name] : [];
  });
}

/**
 * A call to a write of the training when the request offers it; otherwise, outside a conversation
 * of the training, the reading that brings it (#524).
 */
function trainingWrite(body: unknown, call: { name: string; arguments: string }): StreamScenario {
  if (offeredTools(body).includes(call.name)) return { kind: 'toolCalls', calls: [call] };
  return {
    kind: 'toolCalls',
    calls: [{ name: TRAINING_READ_TOOL_NAME, arguments: '{"part":"overview"}' }],
  };
}

/**
 * The answer of the fake model to a reply's request: after the results of a web search,
 * `afterSearch`; after the clock read for `E2E_STEPS_TRIGGER`, a call to `web_search`; after a
 * result of the lists tool, the next step of the adding (`afterLists`); after a result of
 * `lists_delete`, the proposal said; after a result of `reminders` or `timers`, the reply that
 * says it done; after a result of `training_program_propose` or of `training_phases_describe`,
 * the reply that presents it; after a search in the conversations, a text citing the first
 * excerpt, or saying nothing was found;
 * after a result of the memory tool, `afterMemory`; after a result of the test write tool,
 * `afterAction`; after a result of `report_issue`, `afterIssue`; to a message that carries
 * documents, `e2eDocumentReply`, whatever its text and photos; to a message that carries photos,
 * `e2ePhotoReply`, whatever its text; to a message asking to take its time, a call to `datetime`;
 * to the instruction of the morning briefing, its briefing (`BRIEFING_CHUNKS`);
 * to one asking for a search, a call to `web_search` or to `search_conversations`; to one asking
 * to remember, update or forget, a call to `memory`; to one asking for a reminder every morning or
 * a timer, a call to `reminders` or `timers`, and to a reminder without an hour, the question of
 * the hour; to one asking to build the program, a call to
 * `training_program_propose`; to one asking for the phases described, a call to
 * `training_phases_describe` (each after a reading of the training, when not offered yet: #524); to one asking for a note, a call to the test
 * write tool; to one reporting a bug or an idea, a call to `report_issue` (`issueRequest`);
 * otherwise `E2E_REPLY`.
 */
function e2eReply(body: unknown): StreamScenario {
  const memory = endingResultOf(body, MEMORY_TOOL_NAME);
  if (memory !== undefined) return afterMemory(memory);
  const action = endingResultOf(body, TEST_WRITE_TOOL_NAME);
  if (action !== undefined) return afterAction(action);
  const issue = endingResultOf(body, REPORT_ISSUE_TOOL_NAME);
  if (issue !== undefined) return afterIssue(issue);
  const search = endingResultOf(body, WEB_SEARCH_TOOL_NAME);
  if (search !== undefined) return afterSearch(search);
  // The turn of a notification of important mails (#440): its readings, its card, its reply.
  const mailTurn = mailTurnScenario(body, { endingResultOf, userTextOf, asksFor });
  if (mailTurn !== undefined) return mailTurn;
  // The reading of Gmail (#438): its search, its thread, its attachment, its card.
  const mails = gmailReadScenario(body, { endingResultOf, userTextOf, asksFor });
  if (mails !== undefined) return mails;
  // The writes of Gmail (#444): the card of an answer to the quote, or of a draft for Claire.
  const mailWrite = gmailWriteScenario(body, { endingResultOf, userTextOf, asksFor });
  if (mailWrite !== undefined) return mailWrite;
  // The tools of « Notes de test » (#477), once the flows added it: a search, a card.
  const notes = mcpScenario(body, { endingResultOf, userTextOf, asksFor });
  if (notes !== undefined) return notes;
  const agenda = endingResultOf(body, CALENDAR_EVENTS_TOOL_NAME);
  if (agenda !== undefined) {
    const write = calendarWriteCall(userTextOf(body), agenda);
    if (write !== undefined) return write;
    return afterCalendar(agenda);
  }
  for (const name of [
    CALENDAR_CREATE_TOOL_NAME,
    CALENDAR_UPDATE_TOOL_NAME,
    CALENDAR_DELETE_TOOL_NAME,
  ]) {
    const written = endingResultOf(body, name);
    if (written === undefined) continue;
    if (userTextOf(body).toLowerCase().includes(E2E_CALENDAR_CREATE_SEVERAL_TRIGGER)) {
      return { kind: 'stream', chunks: [E2E_CALENDAR_SEVERAL_REPLY] };
    }
    return afterCalendarWrite(written);
  }
  // Only the replies the triggers started: another scenario's stream, enqueued by a test, that
  // ends on a result of the lists tool keeps the usual answer.
  const listAction = endingResultOf(body, LISTS_TOOL_NAME);
  if (
    listAction !== undefined &&
    lastUserText(body).toLowerCase().includes(E2E_LISTS_ADD_TRIGGER)
  ) {
    return afterLists(listAction);
  }
  if (
    endingResultOf(body, LISTS_DELETE_TOOL_NAME) !== undefined &&
    lastUserText(body).toLowerCase().includes(E2E_LISTS_DELETE_TRIGGER)
  ) {
    return { kind: 'stream', chunks: [E2E_LISTS_DELETE_REPLY] };
  }
  for (const [tool, trigger, reply] of [
    [REMINDERS_TOOL_NAME, E2E_REMINDER_REPEAT_TRIGGER, E2E_REMINDER_REPEAT_REPLY],
    [TIMERS_TOOL_NAME, E2E_TIMER_TRIGGER, E2E_TIMER_REPLY],
  ] as const) {
    const result = endingResultOf(body, tool);
    if (result === undefined || !lastUserText(body).toLowerCase().includes(trigger)) continue;
    const { ok } = (typeof result === 'object' && result !== null ? result : {}) as {
      ok?: unknown;
    };
    return { kind: 'stream', chunks: [ok === true ? reply : E2E_REMINDERS_REFUSED_REPLY] };
  }
  const program = endingResultOf(body, TRAINING_PROGRAM_TOOL_NAME);
  if (
    program !== undefined &&
    lastUserText(body).toLowerCase().includes(E2E_TRAINING_PROGRAM_TRIGGER)
  ) {
    const { ok } = (typeof program === 'object' && program !== null ? program : {}) as {
      ok?: unknown;
    };
    return {
      kind: 'stream',
      chunks: [ok === true ? E2E_TRAINING_PROGRAM_REPLY : E2E_TRAINING_REFUSED_REPLY],
    };
  }
  const phases = endingResultOf(body, TRAINING_PHASES_TOOL_NAME);
  if (phases !== undefined && asksForPhases(body)) {
    const { ok } = (typeof phases === 'object' && phases !== null ? phases : {}) as {
      ok?: unknown;
    };
    return {
      kind: 'stream',
      chunks: [ok === true ? E2E_TRAINING_PHASES_REPLY : E2E_TRAINING_PHASES_REFUSED_REPLY],
    };
  }
  if (
    endingResultOf(body, DATETIME_TOOL_NAME) !== undefined &&
    lastUserText(body).toLowerCase().includes(E2E_STEPS_TRIGGER)
  ) {
    return webSearchCall(SEARCH_ARGUMENTS);
  }
  const conversations = endingResultOf(body, SEARCH_CONVERSATIONS_TOOL_NAME);
  if (conversations !== undefined) {
    return foundExcerpts(conversations)
      ? { kind: 'stream', chunks: CONVERSATION_SEARCH_REPLY_CHUNKS, chunkDelayMs: CHUNK_DELAY_MS }
      : { kind: 'stream', chunks: [E2E_CONVERSATION_NOT_FOUND_REPLY] };
  }
  const documents = lastUserDocuments(body);
  if (roleOf(messagesOf(body).at(-1)) === 'user' && documents.length > 0) {
    return { kind: 'stream', chunks: [e2eDocumentReply(documents)] };
  }
  const photos = lastUserImages(body);
  if (roleOf(messagesOf(body).at(-1)) === 'user' && photos > 0) {
    return { kind: 'stream', chunks: [e2ePhotoReply(photos)] };
  }
  if (isBriefingTurn(body)) {
    return { kind: 'stream', chunks: BRIEFING_CHUNKS, chunkDelayMs: CHUNK_DELAY_MS };
  }
  if (asksFor(body, E2E_STEPS_TRIGGER)) {
    return { kind: 'toolCalls', calls: [{ name: DATETIME_TOOL_NAME, arguments: '{}' }] };
  }
  if (asksFor(body, E2E_SEARCH_OUTAGE_TRIGGER)) return webSearchCall(SEARCH_OUTAGE_ARGUMENTS);
  if (asksFor(body, E2E_SEARCH_TRIGGER)) return webSearchCall(SEARCH_ARGUMENTS);
  if (asksFor(body, E2E_CALENDAR_TRIGGER)) return calendarCall();
  if (asksFor(body, E2E_CALENDAR_DISCONNECTED_TRIGGER)) return calendarCall();
  // A write of the agenda starts by reading its own day: the card must say what it would
  // overlap, and the modification needs the identifier of its dedicated event. The longer
  // triggers first: a shorter one holds inside a longer one.
  if (asksFor(body, E2E_CALENDAR_CREATE_OUTAGE_TRIGGER)) {
    return calendarCall(E2E_CALENDAR_OUTAGE_DAY);
  }
  if (asksFor(body, E2E_CALENDAR_CREATE_OVERLAP_TRIGGER)) return calendarCall();
  if (asksFor(body, E2E_CALENDAR_CREATE_TRIGGER)) return calendarCall();
  if (asksFor(body, E2E_CALENDAR_CREATE_REPEAT_TRIGGER)) return calendarCall();
  if (asksFor(body, E2E_CALENDAR_CREATE_SEVERAL_TRIGGER)) {
    return calendarCall(E2E_CALENDAR_SEVERAL_DAY);
  }
  if (asksFor(body, E2E_CALENDAR_UPDATE_TRIGGER)) return calendarCall(E2E_CALENDAR_UPDATE_DAY);
  for (const trigger of [E2E_CALENDAR_DELETE_TRIGGER, E2E_CALENDAR_DELETE_OCCURRENCE_TRIGGER]) {
    if (asksFor(body, trigger)) return calendarDaysCall();
  }
  if (asksFor(body, E2E_LISTS_ADD_TRIGGER)) return listsCall(LISTS_LIST_ARGUMENTS);
  if (asksFor(body, E2E_LISTS_DELETE_TRIGGER)) {
    return {
      kind: 'toolCalls',
      calls: [{ name: LISTS_DELETE_TOOL_NAME, arguments: LISTS_DELETE_ARGUMENTS }],
    };
  }
  if (asksFor(body, E2E_REMINDER_REPEAT_TRIGGER)) {
    return {
      kind: 'toolCalls',
      calls: [{ name: REMINDERS_TOOL_NAME, arguments: reminderRepeatArguments() }],
    };
  }
  if (asksFor(body, E2E_TIMER_TRIGGER)) {
    return { kind: 'toolCalls', calls: [{ name: TIMERS_TOOL_NAME, arguments: TIMER_ARGUMENTS }] };
  }
  if (asksFor(body, E2E_REMINDER_VAGUE_TRIGGER)) {
    return { kind: 'stream', chunks: [E2E_REMINDER_HOUR_QUESTION] };
  }
  // The writes of the training come once the reply has read it (#524): the reading first, then,
  // on its result, the write the message asks for.
  const read = endingResultOf(body, TRAINING_READ_TOOL_NAME) !== undefined;
  if (
    asksFor(body, E2E_TRAINING_PROGRAM_TRIGGER) ||
    (read && lastUserText(body).toLowerCase().includes(E2E_TRAINING_PROGRAM_TRIGGER))
  ) {
    const today = localDateTime(new Date(), serverTimeZone()).day;
    return trainingWrite(body, {
      name: TRAINING_PROGRAM_TOOL_NAME,
      arguments: trainingProgramArguments(today),
    });
  }
  if ((read || roleOf(messagesOf(body).at(-1)) === 'user') && asksForPhases(body)) {
    return trainingWrite(body, {
      name: TRAINING_PHASES_TOOL_NAME,
      arguments: TRAINING_PHASES_ARGUMENTS,
    });
  }
  if (asksFor(body, E2E_CONVERSATION_SEARCH_TRIGGER)) {
    return {
      kind: 'toolCalls',
      calls: [{ name: SEARCH_CONVERSATIONS_TOOL_NAME, arguments: CONVERSATION_SEARCH_ARGUMENTS }],
    };
  }
  return (
    memoryRequest(body) ??
    actionRequest(body) ??
    issueRequest(body) ?? { kind: 'stream', chunks: REPLY_CHUNKS, chunkDelayMs: CHUNK_DELAY_MS }
  );
}

/**
 * The fake SearXNG of the e2e server: its results after `delayMs`, or a breakdown for a query
 * holding `SEARCH_OUTAGE_WORD`.
 */
function e2eSearch(delayMs: number): SearchService {
  const results = fakeSearxng().service;
  const down = fakeSearxng(new SearchError('unavailable')).service;
  return {
    search: async (query, signal) => {
      // An aborted reply stops the wait at once, as it would a real search.
      if (delayMs > 0) await sleep(delayMs, undefined, { signal });
      return (query.includes(SEARCH_OUTAGE_WORD) ? down : results).search(query, signal);
    },
  };
}

/** « Sujet : » and the first words of the message: a title each flow can find in the menu. */
export function e2eTitle(body: unknown): string {
  const words = lastUserText(body).trim().split(/\s+/).slice(0, TITLE_WORDS);
  return `Sujet : ${words.join(' ')}`;
}

/**
 * The greetings the fake model prepares: three pairs per period, in French, deterministic, so
 * that the flows can wait for them on screen. Never depends on the prompt.
 */
export const E2E_GREETINGS: readonly (readonly [GreetingPeriod, string, string])[] = [
  ['morning', 'Bonjour !', 'Bien dormi ?'],
  ['morning', 'Salut, belle journée !', 'On commence par quoi ?'],
  ['morning', 'Coucou !', 'Café d’abord, ou on attaque direct ?'],
  ['midday', 'Bon appétit !', 'Une question entre deux bouchées ?'],
  ['midday', 'Midi !', 'On parle de quoi en mangeant ?'],
  ['midday', 'Une matinée de faite !', 'Comment ça avance ?'],
  ['afternoon', 'Bon après-midi !', 'Besoin d’une pause ?'],
  ['afternoon', 'Salut !', 'On avance sur quelque chose ?'],
  ['afternoon', 'Un café virtuel ?', 'Dis-moi où tu en es.'],
  ['evening', 'Bonsoir !', 'Ta journée s’est bien passée ?'],
  ['evening', 'Soirée tranquille ?', 'Un film ou une discussion ?'],
  ['evening', 'Me voilà !', 'On raconte la journée ?'],
  ['night', 'Encore debout ?', 'Je suis là, dis-moi tout.'],
  ['night', 'Bonne nuit quand tu veux.', 'Je veille.'],
  ['night', 'Pas dormi ?', 'On parle un peu, si tu veux.'],
];

/** Whether the request asks for a batch of greetings: only their instructions hold the marker. */
function isGreetingRequest(body: unknown): boolean {
  return JSON.stringify(body).includes(GREETING_MARKER);
}

/** The batch of greetings as the fake model answers it, always the same. */
export function e2eGreetingsBatch(): string {
  const byPeriod = new Map(GREETING_PERIODS.map((period) => [period, [] as string[][]]));
  for (const [period, title, subtitle] of E2E_GREETINGS) {
    byPeriod.get(period)?.push([title, subtitle]);
  }
  return JSON.stringify({
    greetings: GREETING_PERIODS.flatMap((period) =>
      (byPeriod.get(period) ?? []).map(([title, subtitle]) => ({ period, title, subtitle })),
    ),
  });
}

/** The first word of the titles the creation scenarios leave behind once carried out. */
const E2E_CREATE_LEFTOVER_PREFIX = 'Garage';
/** The title the creation of an event that repeats leaves behind. */
const E2E_REPEAT_LEFTOVER_PREFIX = 'Sport';

/**
 * The scenarios of the agenda each restart from their own fixtures, so that the flows do not
 * depend on the order they run in, nor on what their own previous pass left on the same server:
 * the modification finds its dedicated event as it started, the change refused once armed again;
 * the creations find their day without the events of the passes before, and the first creation
 * of the outage scenario breaks down again.
 */
function resetAgendaScenarios(google: FakeGoogle, body: unknown): void {
  if (asksFor(body, E2E_CALENDAR_UPDATE_TRIGGER)) {
    google.restoreEvent('evt-natation', {
      summary: 'Natation',
      starts: new Date(`${E2E_CALENDAR_UPDATE_DAY}T09:00:00+01:00`),
      ends: new Date(`${E2E_CALENDAR_UPDATE_DAY}T10:00:00+01:00`),
    });
  }
  if (asksFor(body, E2E_CALENDAR_CREATE_TRIGGER)) {
    google.forgetEvents(E2E_CREATE_LEFTOVER_PREFIX);
  }
  if (asksFor(body, E2E_CALENDAR_CREATE_REPEAT_TRIGGER)) {
    google.forgetEvents(E2E_REPEAT_LEFTOVER_PREFIX);
  }
  if (asksFor(body, E2E_CALENDAR_CREATE_SEVERAL_TRIGGER)) {
    for (const title of E2E_SEVERAL_TITLES) google.forgetEvents(title);
  }
}

export interface E2eServerOptions {
  port?: number;
  /** `127.0.0.1` by default: the emulator reaches the host loopback at 10.0.2.2. */
  host?: string;
  loggerStream?: LogStream;
  /** Test seam: starts the fake model. */
  startFake?: (options: FakeLlmOptions) => Promise<FakeLlm>;
  /** How long each web search takes: `E2E_SEARCH_DELAY_MS` by default. */
  searchDelayMs?: number;
  /** How long each listing of the events takes: `E2E_CALENDAR_DELAY_MS` by default. */
  calendarDelayMs?: number;
  /**
   * Starts with an agenda Google no longer knows: the stored refresh token is not one of the fake
   * Google's, so reading the agenda fails as disconnected. Connected by default.
   */
  googleDisconnected?: boolean;
}

export interface E2eServer extends RunningServer {
  /** The temporary folder of the database, removed by `stop`. */
  dataDir: string;
}

/**
 * The real server, wired to an in-process fake model that answers every message with
 * `E2E_REPLY` (a message holding `E2E_SEARCH_TRIGGER` searches the web first, then gets
 * `E2E_SEARCH_REPLY`, or `E2E_SEARCH_FAILED_REPLY` when the search broke down
 * (`E2E_SEARCH_OUTAGE_TRIGGER`); one holding `E2E_STEPS_TRIGGER` reads the clock before the
 * search; one holding `E2E_CONVERSATION_SEARCH_TRIGGER` searches the earlier conversations for
 * « crêpes », then gets `E2E_CONVERSATION_SEARCH_REPLY`, or
 * `E2E_CONVERSATION_NOT_FOUND_REPLY` when nothing was found; one holding a memory trigger makes
 * it remember, update or forget a fact, see `memoryRequest`; one holding `E2E_ACTION_TRIGGER`
 * makes it propose a note through the test write tool, its title naming what the tool does with
 * it (a breakdown, an access withdrawn, a change made elsewhere, a note no longer there, a card
 * the service cannot build, a card that takes its time), see `actionRequest`; one holding a
 * trigger of `report_issue` makes it propose a bug or an idea, see `issueRequest`; one holding
 * `E2E_CALENDAR_TRIGGER` makes it read the agenda with `calendar_events` on the fixed day of the
 * fake Google, then gets `E2E_CALENDAR_REPLY` (`E2E_CALENDAR_DISCONNECTED_TRIGGER` on a server
 * whose agenda is disconnected: `E2E_CALENDAR_DISCONNECTED_REPLY`); one holding
 * `E2E_GMAIL_DEVIS_TRIGGER` or `E2E_GMAIL_UNREAD_TRIGGER` reads the fake Gmail, then shows the
 * mails on a card (`gmailReadScenario`); one holding `E2E_GMAIL_SEND_TRIGGER` or
 * `E2E_GMAIL_DRAFT_TRIGGER` proposes the card of an answer to the quote or of a draft for Claire
 * (`gmailWriteScenario`); the turn of a notification of important mails reads
 * them and shows them on a card (`mailTurnScenario`), and the judgement of new mails calls
 * important those whose subject says « urgent » (`e2eTriageAnswer`): the test route
 * `E2E_IMPORTANT_MAIL_ROUTE` drops one in the fake Gmail and reads the inbox at once, and
 * `E2E_MAIL_BATCH_ROUTE` gives the batch last claimed; one that
 * carries documents
 * gets « J’ai lu contrat.pdf », see `e2eDocumentReply`; one that
 * carries photos gets « Je vois 1 photo », « Je vois 2 photos », see `e2ePhotoReply`; one said
 * aloud gets `E2E_SPOKEN_REPLY`, or `E2E_SPOKEN_CARD_REPLY` once a card is proposed) and titles
 * each conversation, and to a fake SearXNG (each search takes `searchDelayMs`), a fake page
 * reader, fake voice services (`startFakeVoiceService`), a fake GitHub (`startFakeGithub`) and a
 * fake Google (`startFakeGoogle`), whose connection is stored in the base, connected or lost
 * (`googleDisconnected`) and whose listings of events take `calendarDelayMs`, so that the flows
 * see the reading at work. Each scenario of
 * the agenda restarts from its own fixtures when its trigger comes (`resetAgendaScenarios`): the
 * flows do not depend on the order they run in, nor on what their own previous pass left on the
 * same server. Its environment is built here, never read from `process.env`: no real model
 * address or key can reach it, nor `SEARXNG_URL`, nor a GitHub token, and no page is fetched from
 * the web. The database lives in a temporary folder, removed on `stop`, or at once if the server
 * cannot start.
 */
export async function startE2eServer({
  port = 3000,
  host = '127.0.0.1',
  loggerStream,
  startFake = startFakeLlm,
  searchDelayMs = E2E_SEARCH_DELAY_MS,
  calendarDelayMs = E2E_CALENDAR_DELAY_MS,
  googleDisconnected = false,
}: E2eServerOptions = {}): Promise<E2eServer> {
  let google: FakeGoogle | undefined;
  const fake = await startFake({
    whenEmpty: {
      // The scenarios of the agenda restart clean before the fake model answers: each pass, in
      // any order, finds the fixtures it expects.
      stream: (body) => {
        if (google !== undefined) resetAgendaScenarios(google, body);
        return spokenReply(body, e2eReply(body));
      },
      json: (body) => {
        if (isGreetingRequest(body)) return { kind: 'json', content: e2eGreetingsBatch() };
        // The judgement of the new mails (#440): important when the subject says urgent.
        if (isMailTriageRequest(body)) {
          return { kind: 'json', content: e2eTriageAnswer(userTextOf(body)) };
        }
        return { kind: 'json', content: e2eTitle(body) };
      },
    },
  });
  const dataDir = mkdtempSync(join(tmpdir(), 'murphy-e2e-'));
  let github: FakeGithub | undefined;
  let voice: FakeVoiceService | undefined;
  let notes: McpTestServer | undefined;
  let runner: FakeRunner | undefined;
  const cleanUp = async (): Promise<void> => {
    try {
      await Promise.all([
        fake.close(),
        github?.close(),
        google?.close(),
        voice?.close(),
        notes?.close(),
        runner?.close(),
      ]);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  };
  let running: RunningServer;
  try {
    github = await startFakeGithub();
    google = await startFakeGoogle({ eventsDelayMs: calendarDelayMs });
    // One fake for both voice services: the recognition hears `FAKE_TRANSCRIPT` in any sound, the
    // voice reads any text as a short silence, in a WAV streamed as the real one.
    voice = await startFakeVoiceService({ models: [E2E_STT_MODEL, E2E_TTS_MODEL] });
    // « Notes de test » online, in memory: its address of the tests leads to it alone.
    notes = await startMcpTestServer();
    // The local servers: the real runner without isolation, `npx murphy-mcp-test` its only package.
    runner = await startFakeRunner();
    const mailRoutes = e2eMailRoutes(google, join(dataDir, 'murphy.sqlite'));
    const notesRoutes = e2eMcpRoutes(notes);
    // The versions of the app: none at first, the test route announces one.
    const appUpdatesDir = join(dataDir, 'apk');
    const appUpdateRoutes = e2eAppUpdateRoutes(appUpdatesDir);
    // A month of training done, noted on demand by the flows of the progress.
    const trainingRoutes = e2eTrainingRoutes(join(dataDir, 'murphy.sqlite'));
    // The event dedicated to the modification scenario, on its own day: no other scenario reads
    // it, and it alone is moved.
    const primaryId = google.calendars.find((one) => one.primary === true)?.id ?? '';
    google.events.push({
      calendarId: primaryId,
      id: 'evt-natation',
      summary: 'Natation',
      starts: new Date(`${E2E_CALENDAR_UPDATE_DAY}T09:00:00+01:00`),
      ends: new Date(`${E2E_CALENDAR_UPDATE_DAY}T10:00:00+01:00`),
    });
    // The agenda comes connected: the connection is stored in the base before the server starts,
    // on a refresh token of the fake Google, or on one it no longer knows.
    const refreshToken = googleDisconnected ? 'faux-rafraichir-perdu' : 'faux-rafraichir-e2e';
    if (!googleDisconnected) google.refreshTokens.push(refreshToken);
    const stored = createDb(join(dataDir, 'murphy.sqlite'), {
      migrationsFolder: MIGRATIONS_FOLDER,
      recoverInterrupted: false,
    });
    // The connection holds the right of Gmail too: the tools of Gmail are offered.
    stored.googleConnection.save({
      refreshToken,
      scope: `${FAKE_GOOGLE_CALENDAR_SCOPE} ${FAKE_GOOGLE_GMAIL_SCOPE}`,
    });
    joinDevisPdf(google);
    // The catalog holds the squat of the program the fake model proposes: its sheet opens, with
    // its two drawings.
    stored.exercises.save([{ exercise: E2E_SQUAT_EXERCISE, english: null }]);
    mkdirSync(join(dataDir, DRAWINGS_FOLDER));
    for (const [file, svg] of E2E_SQUAT_DRAWINGS) {
      writeFileSync(join(dataDir, file), svg);
    }
    stored.close();
    running = await startServer(
      {
        LLM_BASE_URL: fake.baseUrl,
        LLM_API_KEY: 'faux-modele-sans-cle',
        LLM_MODEL: 'faux-modele',
        ACCESS_TOKEN: E2E_ACCESS_TOKEN,
        PORT: String(port),
        HOST: host,
        DB_PATH: join(dataDir, 'murphy.sqlite'),
        LOG_LEVEL: 'warn',
        GITHUB_TOKEN: FAKE_GITHUB_TOKEN,
        GITHUB_REPO: FAKE_GITHUB_REPO,
        GOOGLE_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID,
        GOOGLE_CLIENT_SECRET: FAKE_GOOGLE_CLIENT_SECRET,
        VOICE_STT_URL: voice.baseUrl,
        VOICE_STT_MODEL: E2E_STT_MODEL,
        VOICE_TTS_URL: voice.baseUrl,
        VOICE_TTS_MODEL: E2E_TTS_MODEL,
        VOICE_TTS_VOICES: 'Serena,Aiden',
        MCP_RUNNER_URL: runner.url,
        MCP_RUNNER_TOKEN: runner.token,
        APP_UPDATES_DIR: appUpdatesDir,
      },
      // The web, the recipes of pages, GitHub, Google and the daily rates come from fakes too: the
      // flows never reach SearXNG, any web page or photo, GitHub, Google nor the site of the ECB.
      // The test write tool covers the confirmation of an action; never offered in production.
      {
        web: { search: e2eSearch(searchDelayMs), reader: fakePageReader().reader },
        recipeReader: fakeRecipeReader().reader,
        githubApiUrl: github.url,
        googleOAuthUrl: google.oauthUrl,
        googleApiUrl: google.apiUrl,
        gmailApiUrl: google.gmailApiUrl,
        rates: {
          rates: () =>
            Promise.resolve({
              ok: true,
              stale: false,
              rates: { date: '2026-12-04', rates: { EUR: '1', USD: '1.25' } },
            }),
        },
        extraTools: [createTestWriteTool()],
        // The test routes that drop an important mail, then read the inbox at once, that give
        // the batch last claimed, that play a scenario of « Notes de test », that announce a
        // version of the app (`E2E_APP_UPDATE_ROUTE`), and that note a month of training
        // (`E2E_TRAINING_PROGRESS_ROUTE`).
        extraRoutes: (app, options, done) => {
          void app.register(mailRoutes, options);
          void app.register(notesRoutes);
          void app.register(appUpdateRoutes);
          void app.register(trainingRoutes);
          done();
        },
        // The online MCP servers: only the address of « Notes de test » leads anywhere.
        mcpNetwork: mcpLocalNetwork({ [E2E_MCP_HOST]: { port: notes.port } }),
        ...(loggerStream === undefined ? {} : { loggerStream }),
      },
    );
  } catch (error) {
    await cleanUp();
    throw error;
  }
  return {
    port: running.port,
    dataDir,
    stop: async () => {
      try {
        return await running.stop();
      } finally {
        await cleanUp();
      }
    },
  };
}
