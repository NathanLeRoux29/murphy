/**
 * The stand-in of `expo-notifications`, mapped onto the module by jest.config.js (`moduleNameMapper`)
 * for every test: the module speaks to native modules that do not exist under Jest, and the
 * the generic mock of jest-expo answers `undefined` where the app expects a response or a
 * subscription. The whole module is replaced by this stand-in, which keeps the values in memory
 * and answers like the real module: what the app asks is recorded, nothing is delivered. The
 * tests that need a precise behaviour override it with `mockImplementationOnce` (the
 * synchronisation's ones, notably).
 *
 * The enum constants are the real ones of expo-notifications 58.1.10 — the app reads them as
 * values (`reminders/notifier.ts`) — kept in sync by hand: if an SDK update changes them, this
 * file follows, and the tests of the channels and of the triggers fail first.
 */

export const AndroidImportance = { DEFAULT: 5, HIGH: 6, MAX: 7 } as const;
export const BackgroundNotificationTaskResult = { NewData: 0, NoData: 1, Failed: 2 } as const;
export const DEFAULT_ACTION_IDENTIFIER = 'expo.modules.notifications.actions.DEFAULT';
export const AndroidAudioUsage = { ALARM: 4, NOTIFICATION: 5 } as const;
export const AndroidAudioContentType = { SONIFICATION: 4 } as const;
export const SchedulableTriggerInputTypes = {
  CALENDAR: 'calendar',
  DAILY: 'daily',
  WEEKLY: 'weekly',
  MONTHLY: 'monthly',
  YEARLY: 'yearly',
  DATE: 'date',
  TIME_INTERVAL: 'timeInterval',
} as const;

/** What the app asked since the last reset: channels, categories, scheduled notifications. */
const memory = {
  channels: new Map<string, unknown>(),
  deletedChannels: [] as string[],
  categories: new Map<string, unknown>(),
  scheduled: new Map<string, { content: unknown; trigger: unknown }>(),
  handler: null as unknown,
  responses: [] as unknown[],
  registeredTasks: [] as string[],
  clearedLastResponse: false,
  exactAlarmGets: 0,
  exactAlarmRequests: 0,
  nextId: 1,
};

/** Empties the stand-in between tests. */
export function resetExpoNotifications(): void {
  memory.channels.clear();
  memory.deletedChannels.length = 0;
  memory.categories.clear();
  memory.scheduled.clear();
  memory.handler = null;
  memory.responses.length = 0;
  memory.registeredTasks.length = 0;
  memory.clearedLastResponse = false;
  memory.exactAlarmGets = 0;
  memory.exactAlarmRequests = 0;
  memory.nextId = 1;
}

export const mockExpoNotifications = {
  AndroidImportance,
  AndroidAudioUsage,
  AndroidAudioContentType,
  SchedulableTriggerInputTypes,

  setNotificationChannelAsync: (id: string, channel: unknown) => {
    memory.channels.set(id, channel);
    return Promise.resolve(null);
  },
  getNotificationChannelAsync: (id: string) => Promise.resolve(memory.channels.get(id) ?? null),
  deleteNotificationChannelAsync: (id: string) => {
    memory.deletedChannels.push(id);
    memory.channels.delete(id);
    return Promise.resolve();
  },
  setNotificationCategoryAsync: (id: string, actions: unknown) => {
    memory.categories.set(id, actions);
    return Promise.resolve(null);
  },
  setNotificationHandler: (handler: unknown) => {
    memory.handler = handler;
    return undefined;
  },
  getPermissionsAsync: () =>
    Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
  requestPermissionsAsync: () =>
    Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
  // Les alarmes exactes, permission à part sur Android : la doublure enregistre ce que l'appli
  // en lit et en demande, pour que les tests vérifient le câblage du module réel.
  getExactAlarmPermissionsAsync: () => {
    memory.exactAlarmGets += 1;
    return Promise.resolve({ granted: true, status: 'granted', canAskAgain: true });
  },
  requestExactAlarmPermissionsAsync: () => {
    memory.exactAlarmRequests += 1;
    return Promise.resolve({ granted: true, status: 'granted', canAskAgain: true });
  },
  scheduleNotificationAsync: (request: { content: unknown; trigger: unknown }) => {
    const id = `scheduled-${String(memory.nextId)}`;
    memory.nextId += 1;
    memory.scheduled.set(id, request);
    return Promise.resolve(id);
  },
  cancelScheduledNotificationAsync: (id: string) => {
    memory.scheduled.delete(id);
    return Promise.resolve();
  },
  // La forme du vrai module : des `NotificationRequest` à plat, `{ identifier, content, trigger }`
  // (sans `request` autour, contrairement aux réponses aux notifications).
  getAllScheduledNotificationsAsync: () =>
    Promise.resolve(
      [...memory.scheduled.entries()].map(([identifier, request]) => ({
        identifier,
        content: request.content,
        trigger: request.trigger,
      })),
    ),
  dismissNotificationAsync: (id: string) => {
    memory.responses.push({ dismissed: id });
    return Promise.resolve();
  },
  registerTaskAsync: (taskName: string) => {
    memory.registeredTasks.push(taskName);
    return Promise.resolve(null);
  },
  clearLastNotificationResponse: () => {
    memory.clearedLastResponse = true;
  },
  addNotificationResponseReceivedListener: (listener: (response: unknown) => void) => {
    memory.responses.push({ listener });
    return { remove: () => undefined };
  },
  addNotificationsReceivedListener: () => ({ remove: () => undefined }),
  getLastNotificationResponse: () => null,
  getLastNotificationResponseAsync: () => Promise.resolve(null),
};

/** The memory of the stand-in, for the tests that read what the app asked. */
export const expoNotificationsMemory = memory;

/**
 * The functions as named exports too: `import * as Notifications from 'expo-notifications'`, the
 * way the app imports the module, must find them at the first level.
 */
export const {
  setNotificationChannelAsync,
  getNotificationChannelAsync,
  deleteNotificationChannelAsync,
  setNotificationCategoryAsync,
  setNotificationHandler,
  getPermissionsAsync,
  requestPermissionsAsync,
  getExactAlarmPermissionsAsync,
  requestExactAlarmPermissionsAsync,
  scheduleNotificationAsync,
  cancelScheduledNotificationAsync,
  getAllScheduledNotificationsAsync,
  dismissNotificationAsync,
  registerTaskAsync,
  clearLastNotificationResponse,
  addNotificationResponseReceivedListener,
  addNotificationsReceivedListener,
  getLastNotificationResponse,
  getLastNotificationResponseAsync,
} = mockExpoNotifications;
