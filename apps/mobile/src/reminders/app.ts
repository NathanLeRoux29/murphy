import * as ExpoNotifications from 'expo-notifications';
import { router } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { Alert, AppState, Platform } from 'react-native';

import type {
  BriefingSettings,
  MealSettings,
  MealWeek,
  TrainingPain,
  TrainingSessionDetail,
} from '@murphy/shared';

import { proposeWeekMessage } from '../format/meals';
import { useSharedFilesStore } from '../share/store';
import { onMealsChanged } from '../state/mealsRefresh';
import { reminderCardsStore } from '../state/reminderCards';
import { setTrainingQueueSending, trainingQueueChanged } from '../state/trainingQueue';
import type { TrainingTurnResult } from '../state/trainingTurn';
import { weekCopy } from '../training/weekCopy';
import { briefingApi, mealsApi, remindersApi, trainingApi } from '../api';
import { createFeedbackFollowUp } from './feedbackFollowUp';
import { alignBriefing } from './briefing';
import { alignMeals, laterPrepareStarts, mealWeeksToRead, snoozeMealsPrepare } from './meals';
import { scheduleNextMorning } from './nextMorning';
import { cancelWorkRing, scheduleWorkRing } from './trainingWork';
import { ensureCategories, ensureChannels, type NotificationsModule } from './notifier';
import { REMINDERS_CHANNEL, reminderKey } from './plan';
import {
  isTraining,
  parseQueue,
  type TrainingFeedbackAction,
  type TrainingRunAction,
  type TrainingSetAction,
} from './queue';
import {
  act,
  enqueue,
  opensApp,
  RESPONSE_TASK,
  respondToResponse,
  type PainsMorningTurn,
  type RespondDeps,
} from './respond';
import {
  askReminderPermissions,
  createReminderSync,
  senderOf,
  type PermissionModule,
  type SyncDeps,
} from './sync';
import { setRemindersExactAlarm, setRemindersPermission } from './state';
import { snoozeStandInContent, permissionExplanation } from './texts';
import { alignWeekReview, weekReviewOf } from './weekReview';

/**
 * The app's own wiring of the reminders' notifications: the real module of `expo-notifications`,
 * the real client and the real storages, put together once. The screens and the layout only call
 * `startReminders`, `syncAppReminders` and `handleInitialResponse`.
 */

const QUEUE_KEY = 'murphy.reminders.queue';
const ASKED_KEY = 'murphy.reminders.asked';
const SEEN_KEY = 'murphy.reminders.seen';
/** The sessions whose turn « séance faite » waits for the app on screen (#463). */
const FEEDBACK_TURNS_KEY = 'murphy.training.feedback-turns';

/** Same storage options as the settings (`settings/storage.ts`): this phone only. */
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/**
 * A storage over `expo-secure-store`: an unreadable value reads as absent. The check of the
 * important mails keeps its claim there too (#443).
 */
export function secureStorage(key: string): {
  get(): string | null;
  set(value: string): Promise<void>;
} {
  return {
    get: () => {
      try {
        const value = SecureStore.getItem(key, OPTIONS);
        return typeof value === 'string' ? value : null;
      } catch {
        return null;
      }
    },
    set: (value) => SecureStore.setItemAsync(key, value, OPTIONS),
  };
}

/** The real module, read through the subset the app uses. */
const notifications = ExpoNotifications as unknown as NotificationsModule;
const permissions = ExpoNotifications as unknown as PermissionModule;

/**
 * The exact alarms are their own permission of `expo-notifications` (`SCHEDULE_EXACT_ALARM`), not
 * the notifications' one: wired to the dedicated functions, since asking the notifications'
 * module again would reopen its dialog.
 */
const exactAlarm: PermissionModule = {
  getPermissionsAsync: () => ExpoNotifications.getExactAlarmPermissionsAsync(),
  requestPermissionsAsync: () => ExpoNotifications.requestExactAlarmPermissionsAsync(),
};

/**
 * The sets of a training session the server refused for good while the queue was replayed, until
 * the session's screen takes them to say so (#331).
 */
const trainingSetDrops: { action: TrainingSetAction; message: string }[] = [];

/** Likewise, the runs noted the server refused for good during a replay (#332). */
const trainingRunDrops: { action: TrainingRunAction; message: string }[] = [];

/** Likewise, the feelings the server refused for good during a replay (#463). */
const trainingFeedbackDrops: { action: TrainingFeedbackAction; message: string }[] = [];

/** Everything one synchronisation needs, wired to the real app. */
const baseDeps: SyncDeps = {
  reminders: remindersApi,
  notifications,
  queueStorage: secureStorage(QUEUE_KEY),
  markStorage: secureStorage(ASKED_KEY),
  permissions,
  now: () => Date.now(),
  isForeground: () => AppState.currentState === 'active',
  explain: (message = permissionExplanation) =>
    new Promise((resolve) => {
      Alert.alert(
        'Notifications',
        message,
        [
          {
            text: 'Continuer',
            onPress: () => {
              resolve(true);
            },
          },
          {
            text: 'Plus tard',
            style: 'cancel',
            onPress: () => {
              resolve(false);
            },
          },
        ],
        { cancelable: false },
      );
    }),
  onPermission: setRemindersPermission,
  onExactAlarm: setRemindersExactAlarm,
  training: trainingApi,
  onTrainingSetGone: (action, message) => {
    trainingSetDrops.push({ action, message });
  },
  onTrainingRunGone: (action, message) => {
    trainingRunDrops.push({ action, message });
  },
  // Ce que le serveur a pris entre dans la copie de la semaine (#463) : hors réseau, une série
  // envoyée ne revient pas décochée, une séance répondue reste faite.
  onTrainingSetDone: (action, log) => {
    void weekCopy.keepSet(action.sessionId, log);
  },
  onTrainingRunDone: (_action, session) => {
    void weekCopy.keepSession(session);
  },
  onTrainingFeedbackDone: (action, session) => {
    void weekCopy.keepSession(session);
    // Comme après la réponse de l'écran du ressenti : la note du lendemain, puis Murphy.
    void feedbackFollowUp.taken(session, action).catch(() => undefined);
  },
  onTrainingFeedbackGone: (action, message) => {
    trainingFeedbackDrops.push({ action, message });
  },
};

/**
 * The dependencies of the synchronisation, by platform: the exact alarms exist on Android only —
 * elsewhere they are granted from the start, and `expo-notifications` does not even expose the
 * question. Read as a function so the tests can wire each platform.
 */
export function remindersSyncDeps(platform: string): SyncDeps {
  return platform === 'android' ? { ...baseDeps, exactAlarm } : baseDeps;
}

/** The app's own wiring of the synchronisation. */
const syncDeps: SyncDeps = remindersSyncDeps(Platform.OS);

export function askRemindersPermission(): Promise<void> {
  return askReminderPermissions(syncDeps, { explicit: true });
}

/**
 * Asks the notification permission when it is missing, as a reminder or the briefing does: the
 * notifications of the important mails, switched on (#443), with their own word before the
 * system's question. One ask for the whole app: once answered, nobody asks again. Never throws.
 */
export function askNotificationsPermission(explanation: string): Promise<void> {
  return askReminderPermissions(syncDeps, { explanation }).catch(() => undefined);
}

/** The one synchronisation at a time, shared by the app and the touches on the notifications. */
const runner = createReminderSync(syncDeps);

/**
 * The longest a touch on a notification waits for the synchronisation that follows its action:
 * when the app was dead, Android destroys it about two seconds after the background task
 * returns, so the synchronisation — which programs the ring the report just asked — must be
 * given a chance to finish, without ever holding the task forever.
 */
export const SYNC_WAIT_MS = 20_000;

/** The synchronisation, awaited at most `ms`: past that, the task returns and the phone dies —
 * the synchronisation in flight is cut, the next start-up will align the notifications. */
async function awaitedSync(ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      syncAppReminders(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    // La course finie, le temporisateur perdant ne doit pas retenir le processus tout seul.
    clearTimeout(timer);
  }
}

/**
 * The stand-in of a report pressed while the server was out of reach: a notification rings at
 * `ringsAt`, carrying the reminder's identity so the next synchronisation replaces it with the
 * occurrence the server holds. Gives back how to cancel it: a report the server refuses for good
 * (a reminder gone, a conflict) must not leave a stand-in behind.
 */
async function scheduleSnoozeStandIn(
  standIn: { reminderId: string; minutes: 10 | 60 },
  ringsAt: number,
  title?: string,
): Promise<() => Promise<void>> {
  const dueAt = new Date(ringsAt).toISOString();
  const content = snoozeStandInContent(title, ringsAt);
  const identifier = reminderKey(standIn.reminderId, dueAt, content.title, content.body);
  await notifications.scheduleNotificationAsync({
    identifier,
    content: {
      title: content.title,
      body: content.body,
      data: {
        murphy: 'reminder',
        reminderId: standIn.reminderId,
        dueAt,
        title: content.title,
        body: content.body,
      },
      categoryIdentifier: 'rappel',
    },
    trigger: {
      type: ExpoNotifications.SchedulableTriggerInputTypes.DATE,
      date: ringsAt,
      channelId: REMINDERS_CHANNEL,
    },
  });
  return () => notifications.cancelScheduledNotificationAsync(identifier);
}

/**
 * How the review of the week opens (#336): `openTrainingTurn`, given by the root layout. It is not
 * imported here: the background task of the buttons loads this module, and must not load the
 * conversations with it. Before the layout gives it, a touch on the review does nothing.
 */
let weekReviewOpener: (() => Promise<TrainingTurnResult>) | undefined;

export function setWeekReviewOpener(open: (() => Promise<TrainingTurnResult>) | undefined): void {
  weekReviewOpener = open;
}

/** The touch on the review of the week: the turn launched, or the reason it was not, said. */
async function openWeekReview(): Promise<void> {
  const open = weekReviewOpener;
  if (open === undefined) return;
  let result: TrainingTurnResult;
  try {
    result = await open();
  } catch {
    result = { ok: false, message: 'Murphy n’a pas pu lancer le bilan.' };
  }
  if (!result.ok) Alert.alert('Bilan de la semaine', result.message);
}

/**
 * How the discussion of the pains of the next morning opens (#528): `openTrainingTurn`, given by
 * the root layout. Not imported here, as for the review: the background task of the buttons loads
 * this module. Before the layout gives it, a touch on the notification opens nothing.
 */
let painsMorningOpener: ((turn: PainsMorningTurn) => Promise<TrainingTurnResult>) | undefined;

export function setPainsMorningOpener(
  open: ((turn: PainsMorningTurn) => Promise<TrainingTurnResult>) | undefined,
): void {
  painsMorningOpener = open;
}

/** The touch on the next morning's notification: the turn launched, or why it was not, said. */
async function openPainsMorning(turn: PainsMorningTurn): Promise<void> {
  const open = painsMorningOpener;
  if (open === undefined) return;
  let result: TrainingTurnResult;
  try {
    result = await open(turn);
  } catch {
    result = { ok: false, message: 'Murphy n’a pas pu ouvrir la discussion.' };
  }
  if (!result.ok) Alert.alert('Douleurs du matin', result.message);
}

/**
 * How Murphy's turn after a session opens (#463): `openTrainingTurn`, given by the root layout, for
 * a feeling sent from the queue. Not imported here, as for the review.
 */
let sessionDoneOpener: ((sessionId: string) => Promise<TrainingTurnResult>) | undefined;

export function setSessionDoneOpener(
  open: ((sessionId: string) => Promise<TrainingTurnResult>) | undefined,
): void {
  sessionDoneOpener = open;
}

/**
 * The pains the note of the next morning names, for a feeling sent from the queue: the server's;
 * out of reach, the names the feeling kept and the copy's. `null` when none of the pains noted has
 * a name: the note scheduled with nothing would cancel the one of the session without another.
 */
async function painsToName(
  session: Pick<TrainingSessionDetail, 'painsDuring'>,
  feeling: TrainingFeedbackAction,
): Promise<Pick<TrainingPain, 'id' | 'zone'>[] | null> {
  try {
    return await trainingApi.getPains();
  } catch {
    // Hors de portée : les noms gardés avec le ressenti, puis ceux de la copie.
  }
  if (session.painsDuring.length === 0) return [];
  const kept = await weekCopy.read().catch(() => null);
  const named = [
    ...Object.entries(feeling.zones ?? {}).map(([id, zone]) => ({ id, zone })),
    ...(kept?.pains ?? []),
  ];
  const known = session.painsDuring.some(({ painId }) => named.some((pain) => pain.id === painId));
  return known ? named : null;
}

/**
 * What follows a feeling sent from the queue (#463): the note of the next morning, then Murphy's
 * turn, once the app is on screen.
 */
const feedbackFollowUp = createFeedbackFollowUp<TrainingSessionDetail, TrainingFeedbackAction>({
  storage: secureStorage(FEEDBACK_TURNS_KEY),
  scheduleNextMorning: async (session, feeling) => {
    const pains = await painsToName(session, feeling);
    if (pains !== null) await scheduleTrainingNextMorning(session, pains);
  },
  open: (sessionId) =>
    sessionDoneOpener?.(sessionId) ??
    Promise.resolve({ ok: false, message: 'Murphy n’est pas prêt.' }),
  canOpen: () =>
    sessionDoneOpener !== undefined && screensReady && AppState.currentState === 'active',
  say: (message) => {
    Alert.alert('Séance faite', message);
  },
});

/**
 * How the briefing of the day opens (#386): `openBriefing`, given by the root layout, which tells
 * a failure itself. Not imported here, as for the review: the background task of the buttons
 * loads this module. Before the layout gives it, a touch on the briefing does nothing.
 */
let briefingOpener: (() => Promise<unknown>) | undefined;

export function setBriefingOpener(open: (() => Promise<unknown>) | undefined): void {
  briefingOpener = open;
}

/** The touch on the morning briefing: the briefing opened, or an opening that threw, said. */
async function openBriefing(): Promise<void> {
  const open = briefingOpener;
  if (open === undefined) return;
  try {
    await open();
  } catch {
    Alert.alert('Briefing du matin', 'Murphy n’a pas pu préparer le briefing.');
  }
}

/**
 * How the important mails of a batch open (#443): `openMailAlerts`, given by the root layout,
 * which tells a failure itself. Not imported here, as for the briefing: the background tasks load
 * this module. Before the layout gives it, a touch on the mails does nothing.
 */
let mailAlertsOpener: ((batchId: string) => Promise<unknown>) | undefined;

export function setMailAlertsOpener(
  open: ((batchId: string) => Promise<unknown>) | undefined,
): void {
  mailAlertsOpener = open;
}

/** The touch on the notification of a batch: the mails opened, or an opening that threw, said. */
async function openMailAlerts(batchId: string): Promise<void> {
  const open = mailAlertsOpener;
  if (open === undefined) return;
  try {
    await open(batchId);
  } catch {
    Alert.alert('Mails importants', 'Murphy n’a pas pu ouvrir ces mails.');
  }
}

/**
 * How the installation of a version ready opens (#509): `installAppUpdate`, given by the root
 * layout, which tells a failure itself. Not imported here, as for the briefing: the background
 * tasks load this module. Before the layout gives it, a touch on the update does nothing.
 */
let appUpdateOpener: (() => Promise<unknown>) | undefined;

export function setAppUpdateOpener(open: (() => Promise<unknown>) | undefined): void {
  appUpdateOpener = open;
}

/** The touch on the notification of a version ready: the installation, opened. */
async function openAppUpdate(): Promise<void> {
  await appUpdateOpener?.();
}

/** What a touch on a notification does, wired to the real app. */
export function respondDeps(): RespondDeps {
  return {
    openWeekReview,
    openPainsMorning,
    openBriefing,
    openMailAlerts,
    openAppUpdate,
    openGoogleSettings: () => {
      router.push('/google-settings');
    },
    // La Cuisine (#602) : la demande prête dans une nouvelle discussion, comme « Proposer » de
    // l'onglet Semaine ; le mode cuisine avec les parts ; l'onglet Semaine.
    openMealsPrepare: (start) => {
      useSharedFilesStore.getState().receive([], proposeWeekMessage(start));
    },
    snoozeMealsPrepare: (prepare) => snoozeMealsPrepare({ notifications }, prepare, Date.now()),
    openCooking: (recipeId, servings) => {
      router.push({
        pathname: '/recipes/[id]/cook',
        params: { id: recipeId, servings: String(servings) },
      });
    },
    openMealsWeek: () => {
      router.push({ pathname: '/recipes', params: { tab: 'week' } });
    },
    openPage: () => {
      router.push('/reminders');
    },
    // Une même réponse n'agit qu'une fois, même sortie deux fois d'expo-notifications.
    seen: secureStorage(SEEN_KEY),
    act: async (pressed, meta) => {
      const actions = Array.isArray(pressed) ? pressed : [pressed];
      await runner.locked(async () => {
        // Plusieurs réponses d'une même presse (#435) : toutes en file avant le premier envoi.
        if (actions.length > 1) await enqueue(actions, { queueStorage: syncDeps.queueStorage });
        for (const action of actions) {
          await act(action, {
            queueStorage: syncDeps.queueStorage,
            send: senderOf(syncDeps),
            snoozeStandIn: (standIn, ringsAt) =>
              scheduleSnoozeStandIn(standIn, ringsAt, meta?.title),
          });
        }
      });
      // L'action est prise en compte (envoyée, en file, ou de secours sonnée) : la
      // synchronisation suit, et remplace la sonnerie de secours par l'occurrence du serveur.
      // Attendue, dans la limite du délai : appli tuée, la tâche ne rend la main qu'après —
      // Android ne détruit l'appli qu'une fois la tâche finie.
      await awaitedSync(SYNC_WAIT_MS);
    },
    dismiss: (id) => ExpoNotifications.dismissNotificationAsync(id),
  };
}

/**
 * The task of the buttons when the app is dead is defined in `reminders/task.ts`, the first
 * module the entry point loads: a launch without a screen evaluates nothing else. `startReminders`
 * registers it (`registerTaskAsync` below); the touch on the *body* of a notification opens the
 * app instead and is answered by the app itself: the listener, or the last response read again.
 */
let started = false;

/**
 * Whether the screens can take a navigation: set once the root layout calls
 * `handleInitialResponse`. Before, a touch on the body is left to that initial response.
 */
let screensReady = false;

/**
 * The one-time start: the channels, the categories of the buttons, the ring of a set timed left
 * by a launch killed during it removed (#407), the behaviour when a notification arrives while
 * the app is on the fore (shown, with its sound), and the handling of the touches on the
 * notifications while the app is alive.
 */
export function startReminders(): void {
  if (started) return;
  started = true;
  void ensureChannels({ notifications });
  void ensureCategories({ notifications });
  // No set is timed at the start: the ring of a launch killed during one would sound for nothing.
  void cancelTrainingWorkRing();
  ExpoNotifications.setNotificationHandler({
    handleNotification: () =>
      Promise.resolve({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
  });
  void ExpoNotifications.registerTaskAsync(RESPONSE_TASK);
  // Une semaine changée par Murphy, une case ou une carte confirmée (#602) : les notifications de
  // la Cuisine suivent.
  onMealsChanged(() => {
    void syncMeals();
  });
  ExpoNotifications.addNotificationResponseReceivedListener((response) => {
    // Un bouton, hors du premier plan, revient à la tâche ci-dessus. Le toucher du corps, lui,
    // ramène l'appli au premier plan : il arrive avant qu'elle ne soit active, et la tâche ne le
    // reçoit jamais (#434). Il est traité dès que les écrans peuvent naviguer.
    // « Installer » d'une mise à jour (#509) ouvre l'appli lui aussi : traité comme le corps.
    const body = opensApp(response.actionIdentifier);
    if (body ? !screensReady : AppState.currentState !== 'active') return;
    void respondToResponse(response, respondDeps()).catch(() => {
      // A touch whose action failed stays queued: nothing to answer to the user here.
    });
  });
  // Au retour au premier plan, la dernière réponse gardée par le module est relue : un toucher
  // dont l'événement n'a pas été traité n'est pas perdu. Un bouton que ni la tâche ni l'écouteur
  // n'a pris (pressé juste en quittant l'appli) agit alors, en retard plutôt que jamais. La
  // déduplication l'empêche d'agir deux fois.
  AppState.addEventListener('change', (state) => {
    if (state === 'active' && screensReady) {
      answerLastResponse();
      // Les tours « séance faite » des ressentis partis en arrière-plan (#463).
      void feedbackFollowUp.flush().catch(() => undefined);
    }
  });
}

/** One synchronisation of the scheduled notifications with the server. Never throws: a failure of
 * the synchronisation is its own business, and is answered at the next one. Then the cards of the
 * reminders in the conversation read where they stand (#283): a synchronisation follows every
 * change — a reply of Murphy's, the Rappels page, a notification, the return to the foreground. */
export async function syncAppReminders(): Promise<void> {
  // Ce qui attend de l'entraînement part : les écrans disent « Envoi… » (#463).
  const sending = trainingActionsWaiting() > 0;
  if (sending) {
    replaysSending += 1;
    setTrainingQueueSending(true);
  }
  try {
    await runner.sync();
  } catch {
    // Jamais au propriétaire : la synchronisation suivante refera l'essai.
  } finally {
    // Only when the training had something waiting: otherwise nothing of it changed, and the
    // screens are not drawn again for nothing (a synchronisation follows each reply of Murphy's).
    if (sending) {
      replaysSending -= 1;
      if (replaysSending === 0) setTrainingQueueSending(false);
      notifyTrainingQueue();
    }
  }
  reminderCardsStore.getState().refresh();
}

/** The replays under way that send actions of the training. */
let replaysSending = 0;

/** Tells the screens the queue of the training may have changed, and whether it holds any. */
function notifyTrainingQueue(): void {
  trainingQueueChanged(trainingActionsWaiting() > 0);
}

/** How many actions of the training wait in the queue (#463): the app replays it while any do. */
export function trainingActionsWaiting(): number {
  return parseQueue(syncDeps.queueStorage).filter(isTraining).length;
}

/**
 * Aligns the notification of the review of the week (#336) on the active program and the profile:
 * at the start-up, at the return to the foreground and after a reply of Murphy's, who may change
 * the profile or archive the program. Behind the synchronisation's lock. Never throws: out of
 * reach, the phone keeps what it has. A review scheduled asks the notification permission, like a
 * reminder does.
 */
export async function syncTrainingReview(): Promise<void> {
  try {
    const [active, profile] = await Promise.all([
      trainingApi.getProgram(),
      trainingApi.getProfile(),
    ]);
    const review = weekReviewOf(active, profile);
    await runner.locked(() => alignWeekReview({ notifications }, review));
    // Non attendue, comme dans la synchronisation : la question attend le propriétaire.
    if (review !== null) void askReminderPermissions(syncDeps).catch(() => undefined);
  } catch {
    // Jamais au propriétaire : la prochaine synchronisation refera l'essai.
  }
}

/**
 * Aligns the notification of the morning briefing (#385) on its settings: at the start-up, at the
 * return to the foreground (read from the server), and after a change made on the screen « Briefing
 * du matin » (the settings the server gave back). Behind the synchronisation's lock. Never throws:
 * out of reach or unreadable, the phone keeps what it has. A briefing scheduled asks the
 * notification permission, like a reminder does.
 */
export async function syncBriefing(settings?: BriefingSettings): Promise<void> {
  try {
    const wanted = settings ?? (await briefingApi.getSettings());
    await runner.locked(() => alignBriefing({ notifications }, wanted));
    // Non attendue, comme dans la synchronisation : la question attend le propriétaire.
    if (wanted.enabled) void askReminderPermissions(syncDeps).catch(() => undefined);
  } catch {
    // Jamais au propriétaire : la prochaine synchronisation refera l'essai.
  }
}

/**
 * Aligns the notifications of the Cuisine (#602) on their settings and on the week: at the
 * start-up, at the return to the foreground, after a change of the settings (those the server gave
 * back), after each read of the tab Semaine (the week it read) and after a change of the week by
 * Murphy. The weeks the notifications need are read from the server, unless given. The reads and
 * the alignment run together behind the synchronisation's lock: two alignments one after the
 * other, the later one always wins, never a stale read finishing late. Never throws: out of
 * reach, the phone keeps what it has. A notification switched on asks the notification
 * permission, like a reminder does.
 */
export async function syncMeals(
  known: { settings?: MealSettings; week?: MealWeek } = {},
): Promise<void> {
  try {
    const settings = await runner.locked(async () => {
      const wanted = known.settings ?? (await mealsApi.getSettings());
      const now = Date.now();
      const later = await laterPrepareStarts({ notifications });
      const weeks = await Promise.all(
        mealWeeksToRead(wanted, now, later).map((start) =>
          known.week?.start === start ? Promise.resolve(known.week) : mealsApi.getWeek(start),
        ),
      );
      await alignMeals({ notifications }, { settings: wanted, weeks, now });
      return wanted;
    });
    if (settings.prepareWeek.enabled || settings.beforeCooking.enabled) {
      // Non attendue, comme dans la synchronisation : la question attend le propriétaire.
      void askReminderPermissions(syncDeps).catch(() => undefined);
    }
  } catch {
    // Jamais au propriétaire : la prochaine lecture refera l'essai.
  }
}

/**
 * The response the app was opened by, when it was (a touch on the body of a notification while
 * it was not running): the touch is handled once the screens are ready. Called by the root
 * layout at that moment, which also lets the listener and the return to the foreground navigate.
 * Gives back what to call when the screens go: Android may recreate the activity while the
 * JavaScript lives on, and a touch must then wait for the next initial response.
 */
export function handleInitialResponse(): () => void {
  screensReady = true;
  answerLastResponse();
  void feedbackFollowUp.flush().catch(() => undefined);
  return () => {
    screensReady = false;
  };
}

/** The last response kept by `expo-notifications`, answered once, then cleared. */
function answerLastResponse(): void {
  const response = ExpoNotifications.getLastNotificationResponse();
  if (response == null) return;
  void respondToResponse(response, respondDeps()).catch(() => {
    // Like the listener: nothing to answer to the user here.
  });
  // Answered once: the remembered response is cleared, so nothing reads it again.
  ExpoNotifications.clearLastNotificationResponse();
}

/** What became of a set of a training session sent from its screen (#331). */
export type TrainingSetSend =
  | { outcome: 'sent' }
  /** Out of reach, or not taken yet: it waits in the queue, and is sent again later. */
  | { outcome: 'queued' }
  /** Refused for good (a 4xx but a refused access code or too many requests): not noted. */
  | { outcome: 'refused'; message: string };

/**
 * Sends a set ticked on the session's screen through the offline queue of the reminders (#311),
 * counted under the training's own cap (#350): written to the queue first, then sent; it leaves
 * the queue once the server took it or refused it for good, and otherwise waits for the next
 * synchronisation. A set sent again replaces the one queued, and the server replaces a set of the
 * same number: a replay never counts it twice.
 * Behind the synchronisation's lock, so the sends of the screen and the replays never cross.
 */
export async function sendTrainingSet(set: TrainingSetAction): Promise<TrainingSetSend> {
  const sent = await runner.locked(async (): Promise<TrainingSetSend> => {
    // The server's word, when it refuses the set for good.
    const refusal = { message: '' };
    const send = senderOf({
      ...syncDeps,
      onTrainingSetGone: (_action, message) => {
        refusal.message = message;
      },
    });
    const outcome = await act(set, { queueStorage: syncDeps.queueStorage, send });
    if (outcome === 'done') return { outcome: 'sent' };
    if (outcome === 'gone') return { outcome: 'refused', message: refusal.message };
    return { outcome: 'queued' };
  });
  notifyTrainingQueue();
  return sent;
}

/**
 * « Arrêter » on the Rappels page (#282): the same action as the notification's button, through
 * the same offline queue — written first, then sent, replayed at the next synchronisation when the
 * server is out of reach. The timer's ring is taken off the phone at once, whatever the server
 * says: the owner stopped it, it must not ring even offline. The synchronisation follows. `sent`
 * once the server took the stop (or knew the timer already over), `queued` otherwise.
 */
export async function stopTimer(timerId: string): Promise<'sent' | 'queued'> {
  const outcome = await runner.locked(async () => {
    const sent = await act(
      { kind: 'timer-cancel', timerId },
      { queueStorage: syncDeps.queueStorage, send: senderOf(syncDeps) },
    );
    // Le retrait local ne fait jamais échouer l'arrêt : le serveur l'a déjà pris (ou la file le
    // garde), et une erreur du téléphone (notifications refusées…) passerait pour « hors ligne ».
    // La synchronisation qui suit retire ce qui serait resté.
    let scheduled: Awaited<ReturnType<typeof notifications.getAllScheduledNotificationsAsync>>;
    try {
      scheduled = await notifications.getAllScheduledNotificationsAsync();
    } catch {
      return sent;
    }
    for (const entry of scheduled) {
      const data = entry.content.data as Record<string, unknown> | null | undefined;
      if (data?.['murphy'] === 'timer' && data['timerId'] === timerId) {
        try {
          await notifications.cancelScheduledNotificationAsync(entry.identifier);
        } catch {
          // Les autres sonneries de ce minuteur sont tout de même retirées.
        }
      }
    }
    return sent;
  });
  void syncAppReminders();
  return outcome === 'done' || outcome === 'gone' ? 'sent' : 'queued';
}

/** The sets of a session still waiting in the queue, by `<exercise row>#<set number>`. */
export function queuedTrainingSets(sessionId: string): Map<string, TrainingSetAction> {
  const queued = new Map<string, TrainingSetAction>();
  for (const action of parseQueue(syncDeps.queueStorage)) {
    if (action.kind === 'training-set' && action.sessionId === sessionId) {
      queued.set(`${action.sessionExerciseId}#${String(action.setNumber)}`, action);
    }
  }
  return queued;
}

/** Takes the sets of a session the server refused for good during a replay. */
export function takeTrainingSetDrops(
  sessionId: string,
): { action: TrainingSetAction; message: string }[] {
  const taken = trainingSetDrops.filter((drop) => drop.action.sessionId === sessionId);
  for (const drop of taken) trainingSetDrops.splice(trainingSetDrops.indexOf(drop), 1);
  return taken;
}

/**
 * Sends the run noted on « Ma sortie » (#332) through the same offline queue as the sets: written
 * to the queue first, then sent; it waits for the next synchronisation when the server is out of
 * reach. The server replaces the run of a session, and a run sent again replaces the one queued:
 * a replay never notes it twice. Behind the synchronisation's lock, like the sets.
 */
export async function sendTrainingRun(run: TrainingRunAction): Promise<TrainingSetSend> {
  const sent = await runner.locked(async (): Promise<TrainingSetSend> => {
    const refusal = { message: '' };
    const send = senderOf({
      ...syncDeps,
      onTrainingRunGone: (_action, message) => {
        refusal.message = message;
      },
    });
    const outcome = await act(run, { queueStorage: syncDeps.queueStorage, send });
    if (outcome === 'done') return { outcome: 'sent' };
    if (outcome === 'gone') return { outcome: 'refused', message: refusal.message };
    return { outcome: 'queued' };
  });
  notifyTrainingQueue();
  return sent;
}

/** The run of a session still waiting in the queue, `null` when none. */
export function queuedTrainingRun(sessionId: string): TrainingRunAction | null {
  const found = parseQueue(syncDeps.queueStorage).findLast(
    (action): action is TrainingRunAction =>
      action.kind === 'training-run' && action.sessionId === sessionId,
  );
  return found ?? null;
}

/** Takes the last run of a session the server refused for good during a replay, if any. */
export function takeTrainingRunDrop(
  sessionId: string,
): { action: TrainingRunAction; message: string } | null {
  const taken = trainingRunDrops.filter((drop) => drop.action.sessionId === sessionId);
  for (const drop of taken) trainingRunDrops.splice(trainingRunDrops.indexOf(drop), 1);
  return taken.at(-1) ?? null;
}

/** What became of a feeling sent from its screen (#463): `sent` with the session it answered. */
export type TrainingFeedbackSend =
  | { outcome: 'sent'; session: TrainingSessionDetail }
  | { outcome: 'queued' }
  | { outcome: 'refused'; message: string };

/**
 * Sends the feeling of a session (#334) through the same offline queue as the sets (#463): written
 * to the queue first, with the moment it was given, then sent; it waits for the next
 * synchronisation when the server is out of reach. The server replaces the feeling of a session:
 * a replay never notes it twice. Sent from the screen, what follows the answer (the note of the
 * next morning, Murphy's turn) is the screen's; sent from the queue, `feedbackFollowUp`'s.
 */
export async function sendTrainingFeedback(
  feedback: TrainingFeedbackAction,
): Promise<TrainingFeedbackSend> {
  const sent = await runner.locked(async (): Promise<TrainingFeedbackSend> => {
    const answer: { session: TrainingSessionDetail | null; refusal: string } = {
      session: null,
      refusal: '',
    };
    const send = senderOf({
      ...syncDeps,
      onTrainingFeedbackDone: (_action, session) => {
        answer.session = session;
        void weekCopy.keepSession(session);
      },
      onTrainingFeedbackGone: (_action, message) => {
        answer.refusal = message;
      },
    });
    const outcome = await act(feedback, { queueStorage: syncDeps.queueStorage, send });
    if (outcome === 'done' && answer.session !== null) {
      return { outcome: 'sent', session: answer.session };
    }
    if (outcome === 'gone') return { outcome: 'refused', message: answer.refusal };
    return { outcome: 'queued' };
  });
  notifyTrainingQueue();
  return sent;
}

/** The feeling of a session still waiting in the queue, `null` when none (#463). */
export function queuedTrainingFeedback(sessionId: string): TrainingFeedbackAction | null {
  const found = parseQueue(syncDeps.queueStorage).findLast(
    (action): action is TrainingFeedbackAction =>
      action.kind === 'training-feedback' && action.sessionId === sessionId,
  );
  return found ?? null;
}

/** Takes the last feeling of a session the server refused for good during a replay, if any. */
export function takeTrainingFeedbackDrop(
  sessionId: string,
): { action: TrainingFeedbackAction; message: string } | null {
  const taken = trainingFeedbackDrops.filter((drop) => drop.action.sessionId === sessionId);
  for (const drop of taken) trainingFeedbackDrops.splice(trainingFeedbackDrops.indexOf(drop), 1);
  return taken.at(-1) ?? null;
}

/**
 * Schedules the notification of the next morning (#335) for the pains noted during a session: one
 * for the session, naming them all (#435).
 * Called only with the session the server answered once it took the feeling: it refuses (409)
 * an answer for a session not done or a pain not noted. Never throws: a notification that could
 * not be scheduled must not hide that the feeling is saved.
 */
export async function scheduleTrainingNextMorning(
  session: Pick<TrainingSessionDetail, 'id' | 'day' | 'painsDuring'>,
  pains: readonly Pick<TrainingPain, 'id' | 'zone'>[],
): Promise<void> {
  try {
    await scheduleNextMorning({ notifications }, session, pains, Date.now());
  } catch {
    // Sans notification, le ressenti reste enregistré : rien à dire au propriétaire ici.
  }
}

/**
 * The ring at the end of a set done in time (#407), scheduled at its start: it sounds with the
 * screen asleep too. Never throws: without it, the set is still timed and noted.
 */
export async function scheduleTrainingWorkRing(
  set: Parameters<typeof scheduleWorkRing>[1],
  at: number,
): Promise<void> {
  try {
    await scheduleWorkRing({ notifications }, set, at);
  } catch {
    // Sans sonnerie, la série est quand même chronométrée et notée.
  }
}

/** The set timed stopped before its end, or the session left: its ring goes. Never throws. */
export async function cancelTrainingWorkRing(): Promise<void> {
  try {
    await cancelWorkRing({ notifications });
  } catch {
    // Une sonnerie restée sonnera pour rien : rien à dire au propriétaire ici.
  }
}
