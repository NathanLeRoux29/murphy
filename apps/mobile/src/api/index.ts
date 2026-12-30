import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { useSettingsStore } from '../settings/store';
import { createActionClient } from './actions';
import { createAppUpdatesClient } from './appUpdates';
import { createBriefingClient } from './briefing';
import { createCalendarClient } from './calendar';
import { createApiClient, type Settings } from './client';
import { clientInfoOf } from './clientInfo';
import { createExercisesClient } from './exercises';
import { fetch } from './fetch';
import { createGoogleClient } from './google';
import { createGreetingsClient, GREETINGS_TIMEOUT_MS } from './greetings';
import { createListsClient } from './lists';
import { createMailAlertsClient } from './mailAlerts';
import { createMcpClient } from './mcp';
import { createMealsClient } from './meals';
import { createMemoryClient } from './memory';
import { createPantryClient } from './pantry';
import { createRecipesClient } from './recipes';
import { createRemindersClient } from './reminders';
import type { StreamDeps } from './stream';
import { createTrainingClient } from './training';
import { systemSleep, systemTimers } from './timers';
import { createVoiceClient } from './voice';

/**
 * The saved settings, read at each request so that a change in Réglages applies at once.
 * Throws when none are saved: both clients turn that into an `offline` failure.
 */
export function currentSettings(): Settings {
  const { settings } = useSettingsStore.getState();
  if (settings == null) throw new Error('Réglages absents.');
  return settings;
}

/** The app's API client: the only one the screens use. */
export const api = createApiClient({ getSettings: currentSettings, fetch });

/**
 * The app's client of the memory card (`/memory`): the Mémoire screen uses it, and the panel of
 * the line « Murphy a retenu » under a reply (`memoryLineActions`).
 */
export const memoryApi = createMemoryClient({ getSettings: currentSettings, fetch });

/**
 * The app's client of the versions of the app (`/app/latest`, `/app/apk/:versionCode`, #509): the
 * check of the background task, of the foreground and of Réglages › Application.
 */
export const appUpdatesApi = createAppUpdatesClient({ getSettings: currentSettings, fetch });

/** The app's client of the actions Murphy proposes: the card under a reply (`actionCardHandlers`). */
export const actionApi = createActionClient({ getSettings: currentSettings, fetch });

/**
 * The app's client of the catalog of exercises (`/exercises`, #326): the exercise sheet reads an
 * entry and its drawings with it. One client for the app, so the drawings it keeps serve again.
 */
export const exercisesApi = createExercisesClient({ getSettings: currentSettings, fetch });

/**
 * The app's client of the reminders' and timers' routes: the synchronisation of the scheduled
 * notifications uses it (`reminders/sync.ts`), and the Rappels screen will too (#282).
 */
export const remindersApi = createRemindersClient({ getSettings: currentSettings, fetch });

/**
 * The app's client of the Google Calendar's status (`/calendar`): « Agenda › » of the screen
 * Réglages › Google uses it for the calendar's detail.
 */
export const calendarApi = createCalendarClient({ getSettings: currentSettings, fetch });

/**
 * The app's client of the Google connection (`/google/status`, `/gmail/settings`, #442): the line
 * « Google » of the Réglages and its screen.
 */
export const googleApi = createGoogleClient({ getSettings: currentSettings, fetch });

/**
 * The app's client of the important mails' routes (`/mail/alerts`, #443): the check of the
 * background task and of the foreground, and the touch on their notification.
 */
export const mailAlertsApi = createMailAlertsClient({ getSettings: currentSettings, fetch });

/**
 * The app's client of the lists' routes (`/lists`): the Lists screen, a list's screen and the
 * tools menu use it.
 */
export const listsApi = createListsClient({ getSettings: currentSettings, fetch });

/**
 * The app's client of the notebook's routes (`/recipes`, #586): the Cuisine page, a recipe's
 * screen, its form, and the count of its entry in the tools menu.
 */
export const recipesApi = createRecipesClient({ getSettings: currentSettings, fetch });

/**
 * The app's client of the week of meals' routes (`/meals`, #600): the tab Semaine of the Cuisine
 * page and the count of its entry in the tools menu.
 */
export const mealsApi = createMealsClient({ getSettings: currentSettings, fetch });

/**
 * The app's client of the stock's routes (`/pantry`, #617): the tab Placard of the Cuisine page
 * (#619).
 */
export const pantryApi = createPantryClient({ getSettings: currentSettings, fetch });

/**
 * The app's client of the training's routes (`/training`, #325): the Entraînement page and the
 * count of its entry in the tools menu use it.
 */
export const trainingApi = createTrainingClient({ getSettings: currentSettings, fetch });

/**
 * The app's client of the greetings' route (`GET /greetings`): the opening screen's background
 * refresh of the personalized phrases uses it (#264). Its read is also the screen's server check
 * (#298): it runs on the short delay `GREETINGS_TIMEOUT_MS`, not the client's default one.
 */
export const greetingsApi = createGreetingsClient({
  getSettings: currentSettings,
  fetch,
  timeoutMs: GREETINGS_TIMEOUT_MS,
});

/**
 * The app's client of the morning briefing's routes (`/briefing`, #383): the screen « Briefing du
 * matin » and the programming of its notification (#385).
 */
export const briefingApi = createBriefingClient({ getSettings: currentSettings, fetch });

/**
 * The app's client of the voice routes (`/voice`, #413): the state of the voice services, the
 * dictation of the input bar, and the voice chosen in Réglages › Voix.
 */
export const voiceApi = createVoiceClient({ getSettings: currentSettings, fetch });

/**
 * The app's client of the MCP servers' routes (`/mcp/servers`, #479): the line « Services » of the
 * Réglages and its screens.
 */
export const mcpApi = createMcpClient({ getSettings: currentSettings, fetch });

/**
 * The client of the server check (`/health`): the « Réessayer » buttons use it. The check must
 * not hang the screen for the client's default 15 s: it runs on the same short delay as the
 * greetings read that serves as the opening screen's check (#298).
 */
export const checkApi = createApiClient({
  getSettings: currentSettings,
  fetch,
  timeoutMs: GREETINGS_TIMEOUT_MS,
});

/**
 * What the app's reply streams need (`sendMessage`, `retryLastReply`), with what the app says of
 * itself: its version and the phone's system.
 */
export const streamDeps: StreamDeps = {
  getSettings: currentSettings,
  fetch,
  sleep: systemSleep,
  timers: systemTimers,
  clientInfo: clientInfoOf(Constants.expoConfig, Platform),
};
