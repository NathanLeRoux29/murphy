import { MAX_RECIPE_SERVINGS, type TrainingTurnRequest } from '@murphy/shared';
import * as ExpoNotifications from 'expo-notifications';

import { GOOGLE_EXPIRED_MARK, MAIL_MARK } from '../mail/alerts';
import {
  APP_UPDATE_INSTALL_ACTION,
  APP_UPDATE_LATER_ACTION,
  APP_UPDATE_MARK,
} from '../updates/check';
import {
  MEALS_COOK_ACTION,
  MEALS_LATER_ACTION,
  MEALS_PREPARE_MARK,
  MEALS_PROPOSE_ACTION,
  MEALS_TONIGHT_MARK,
  MEALS_WEEK_ACTION,
} from './meals';
import { NEXT_MORNING_WORSE_ACTION } from './notifier';
import {
  capQueue,
  mergeAction,
  parseQueue,
  saveQueue,
  type QueuedAction,
  type QueueStorage,
  type SendOutcome,
} from './queue';

/**
 * What a touch on a notification asks: the body opens the Rappels page (or the screen of its
 * kind); a button acts without opening the app — sent to the server as soon as it can be reached, queued otherwise — and the
 * notification is closed. The data read here are the ones the app itself put on the
 * notification, so a foreign notification is left alone.
 */

/** The name of the background task that answers the buttons while the app is dead. */
export const RESPONSE_TASK = 'murphy-reminders-response';

/** What the handling of one touch needs: open the page, act, close the notification. */
export interface RespondDeps {
  /** Opens the Rappels page (`/reminders`). */
  openPage(): void;
  /**
   * Opens the conversation of the session and launches Murphy's turn about its pains there
   * (#528): the body of the next morning's notification, or its « Moins bien » once the answer is
   * handed over. Never throws: a failure is told to the owner.
   */
  openPainsMorning?(turn: PainsMorningTurn): Promise<void>;
  /**
   * Opens the conversation of the week and launches the review there (#336): the body of the
   * review's notification. Never throws: a failure is told to the owner.
   */
  openWeekReview?(): Promise<void>;
  /**
   * Opens the conversation of the day and launches the briefing there, unless it is written
   * (#386): the body of the morning briefing's notification. Never throws: a failure is told to
   * the owner.
   */
  openBriefing?(): Promise<void>;
  /**
   * Opens the conversation of a batch of important mails and launches Murphy's turn there, unless
   * it is written (#443): the body of the mails' notification. Never throws: a failure is told to
   * the owner.
   */
  openMailAlerts?(batchId: string): Promise<void>;
  /** Opens Réglages › Google: the body of the notification of an expired Google access (#443). */
  openGoogleSettings?(): void;
  /**
   * Opens the installation of the version ready (#509): the body of its notification, or its
   * button « Installer ». Never throws: a failure is told to the owner.
   */
  openAppUpdate?(): Promise<void>;
  /**
   * Opens a new discussion with the request « Prépare-moi la semaine du … » ready, not sent
   * (#602): the body of « Je te prépare la semaine ? », or its « Proposer ».
   */
  openMealsPrepare?(start: string): void;
  /** « Plus tard » on « Je te prépare la semaine ? » (#602): the same notification, 3 h later. */
  snoozeMealsPrepare?(prepare: { start: string; title: string; body: string }): Promise<void>;
  /** Opens the cooking mode of a recipe for its servings: the body of « Ce soir : … », or « Cuisiner ». */
  openCooking?(recipeId: string, servings: number): void;
  /** Opens the tab Semaine of the Cuisine: « Voir la semaine » of « Ce soir : … » (#602). */
  openMealsWeek?(): void;
  /**
   * Sends the action now, or queues it (`act` below). The title is the notification's own. A list
   * is one press with several answers (the pains of the next morning, #435): all queued before the
   * first send, so a killed app loses none.
   */
  act(action: QueuedAction | QueuedAction[], meta?: { title?: string }): Promise<void>;
  /** Closes the notification that was touched. */
  dismiss(notificationId: string): Promise<void>;
  /**
   * The memory of the responses already handled, persisted on the phone: the same response can
   * come several times (the listener, the task, the last response read again at start-up or at
   * the return to the foreground) and must act only once. Absent in the unit tests that do not need it.
   */
  seen?: QueueStorage;
}

/** The turn of Murphy about the pains of the next morning (#528). */
export type PainsMorningTurn = Extract<TrainingTurnRequest, { reason: 'pains-morning' }>;

/** The shape of a response the app reads: the subset of `expo-notifications`' one. */
export interface ResponseLike {
  actionIdentifier?: string | null;
  notification: {
    /** When the notification was shown: tells apart two days of a repeated one (#434). */
    date?: number | null;
    request: { identifier: string; content: { data?: unknown; title?: string | null } };
  };
}

/** The reminder the data speak of, when they are the app's own and complete. */
function reminderOfData(data: unknown): { reminderId: string; dueAt: string } | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { murphy, reminderId, dueAt } = data as Record<string, unknown>;
  return murphy === 'reminder' && typeof reminderId === 'string' && typeof dueAt === 'string'
    ? { reminderId, dueAt }
    : undefined;
}

/** The timer the data speak of, when they are the app's own and complete. */
function timerOfData(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { murphy, timerId } = data as Record<string, unknown>;
  return murphy === 'timer' && typeof timerId === 'string' ? timerId : undefined;
}

/**
 * The pains and session the next morning's data speak of, when they are the app's own: one
 * notification for all the pains of a session (#435), or one pain alone for a notification
 * scheduled before — still shown, it is answered the same way.
 */
function morningOfData(data: unknown): { painIds: string[]; sessionId: string } | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { murphy, painId, painIds, sessionId } = data as Record<string, unknown>;
  if (murphy !== 'training-morning' || typeof sessionId !== 'string') return undefined;
  if (painIds === undefined)
    return typeof painId === 'string' ? { painIds: [painId], sessionId } : undefined;
  return Array.isArray(painIds) &&
    painIds.length > 0 &&
    painIds.every((one): one is string => typeof one === 'string')
    ? { painIds, sessionId }
    : undefined;
}

/** Whether the data are the ones of the review of the week (#336), the app's own. */
function isWeekReview(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) return false;
  const { murphy } = data as Record<string, unknown>;
  return murphy === 'training-review';
}

/** Whether the data are the ones of the morning briefing (#385), the app's own. */
function isBriefing(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) return false;
  const { murphy } = data as Record<string, unknown>;
  return murphy === 'briefing';
}

/** A batch's identifier, as the server draws it: anything else never reaches a route. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The batch the data of the important mails speak of (#443), when they are the app's own. */
function mailBatchOfData(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { murphy, batchId } = data as Record<string, unknown>;
  return murphy === MAIL_MARK && typeof batchId === 'string' && UUID.test(batchId)
    ? batchId
    : undefined;
}

/** Whether the data are the ones of the expired Google access (#443), the app's own. */
function isGoogleExpired(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) return false;
  const { murphy } = data as Record<string, unknown>;
  return murphy === GOOGLE_EXPIRED_MARK;
}

/** Whether the data are the ones of a version of the app ready (#509), the app's own. */
function isAppUpdate(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) return false;
  const { murphy } = data as Record<string, unknown>;
  return murphy === APP_UPDATE_MARK;
}

/**
 * The most servings « Ce soir : … » carries: those of the meal and those kept for its leftovers,
 * each up to `MAX_RECIPE_SERVINGS` (the cooking mode keeps its own bounds).
 */
const MAX_SERVINGS = 2 * MAX_RECIPE_SERVINGS;

/** A day `YYYY-MM-DD`, as the app writes it in the data of a notification of the Cuisine. */
const DAY = /^\d{4}-\d{2}-\d{2}$/u;

/** The week « Je te prépare la semaine ? » speaks of (#602), when the data are the app's own. */
function mealsPrepareOfData(
  data: unknown,
): { start: string; title: string; body: string } | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { murphy, start, title, body } = data as Record<string, unknown>;
  return murphy === MEALS_PREPARE_MARK &&
    typeof start === 'string' &&
    DAY.test(start) &&
    typeof title === 'string' &&
    typeof body === 'string'
    ? { start, title, body }
    : undefined;
}

/** The recipe and servings of « Ce soir : … » (#602), when the data are the app's own. */
function mealsTonightOfData(data: unknown): { recipeId: string; servings: number } | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { murphy, recipeId, servings } = data as Record<string, unknown>;
  return murphy === MEALS_TONIGHT_MARK &&
    typeof recipeId === 'string' &&
    UUID.test(recipeId) &&
    typeof servings === 'number' &&
    Number.isInteger(servings) &&
    servings >= 1 &&
    servings <= MAX_SERVINGS
    ? { recipeId, servings }
    : undefined;
}

/** The buttons of the next morning's notification, and the answer each one gives. */
const MORNING_ANSWERS: ReadonlyMap<string, 'better' | 'same' | 'worse'> = new Map([
  ['better', 'better'],
  ['same', 'same'],
  ['worse', 'worse'],
]);

/**
 * Handles one touch on a notification: a button sends its action and closes the notification,
 * the body opens the page. Answers what was done, for the tests.
 */
export async function respondToData(
  data: unknown,
  actionIdentifier: string | null | undefined,
  deps: RespondDeps,
  notificationId = '',
  title?: string,
): Promise<'opened' | 'acted' | 'ignored'> {
  const reminder = reminderOfData(data);
  if (reminder !== undefined) {
    if (
      actionIdentifier === 'done' ||
      actionIdentifier === 'snooze10' ||
      actionIdentifier === 'snooze60'
    ) {
      await deps.act(
        actionIdentifier === 'done'
          ? { kind: 'reminder-done', reminderId: reminder.reminderId, dueAt: reminder.dueAt }
          : {
              kind: 'reminder-snooze',
              reminderId: reminder.reminderId,
              minutes: actionIdentifier === 'snooze10' ? 10 : 60,
              dueAt: reminder.dueAt,
            },
        typeof title === 'string' ? { title } : undefined,
      );
      if (notificationId !== '') await deps.dismiss(notificationId);
      return 'acted';
    }
    deps.openPage();
    return 'opened';
  }
  const timerId = timerOfData(data);
  if (timerId !== undefined) {
    if (actionIdentifier === 'stop') {
      await deps.act({ kind: 'timer-cancel', timerId });
      if (notificationId !== '') await deps.dismiss(notificationId);
      return 'acted';
    }
    deps.openPage();
    return 'opened';
  }
  const morning = morningOfData(data);
  if (morning !== undefined) {
    const turn: PainsMorningTurn = {
      reason: 'pains-morning',
      sessionId: morning.sessionId,
      painIds: morning.painIds,
    };
    const value = MORNING_ANSWERS.get(actionIdentifier ?? '');
    if (value === undefined) {
      // Le corps ouvre la discussion où Murphy demande comment vont les douleurs (#528), et
      // referme la notification, comme « Installer » : un « Moins bien » pressé ensuite
      // relancerait un second tour.
      if (notificationId !== '') await deps.dismiss(notificationId);
      await deps.openPainsMorning?.(turn);
      return 'opened';
    }
    // Le moment de la réponse part avec elle : rejouée plus tard, elle garde l'heure du matin.
    // La même réponse pour chaque douleur de la séance (#435), en un seul appel.
    const at = new Date().toISOString();
    const answered = deps.act(
      morning.painIds.map((painId) => ({
        kind: 'training-morning' as const,
        painId,
        sessionId: morning.sessionId,
        value,
        at,
      })),
    );
    if (value !== 'worse') {
      await answered;
      if (notificationId !== '') await deps.dismiss(notificationId);
      return 'acted';
    }
    // « Moins bien » (#528) : la réponse est confiée d'abord, puis la discussion s'ouvre, qui le
    // sait — sans attendre l'envoi, qui peut attendre derrière une synchronisation.
    await deps.openPainsMorning?.({ ...turn, answer: 'worse' });
    await answered;
    if (notificationId !== '') await deps.dismiss(notificationId);
    return 'opened';
  }
  if (isWeekReview(data) && deps.openWeekReview !== undefined) {
    await deps.openWeekReview();
    return 'opened';
  }
  if (isBriefing(data) && deps.openBriefing !== undefined) {
    await deps.openBriefing();
    return 'opened';
  }
  const batchId = mailBatchOfData(data);
  if (batchId !== undefined && deps.openMailAlerts !== undefined) {
    await deps.openMailAlerts(batchId);
    return 'opened';
  }
  if (isGoogleExpired(data) && deps.openGoogleSettings !== undefined) {
    deps.openGoogleSettings();
    return 'opened';
  }
  const prepare = mealsPrepareOfData(data);
  if (prepare !== undefined && deps.openMealsPrepare !== undefined) {
    if (actionIdentifier === MEALS_LATER_ACTION) {
      await deps.snoozeMealsPrepare?.(prepare);
      if (notificationId !== '') await deps.dismiss(notificationId);
      return 'acted';
    }
    // Le corps, ou « Proposer » : la discussion s'ouvre avec la demande prête ; la notification,
    // qui ne se referme pas seule sous un bouton qui ouvre l'appli, est refermée.
    if (notificationId !== '') await deps.dismiss(notificationId);
    deps.openMealsPrepare(prepare.start);
    return 'opened';
  }
  const tonight = mealsTonightOfData(data);
  if (tonight !== undefined && deps.openCooking !== undefined) {
    if (notificationId !== '') await deps.dismiss(notificationId);
    if (actionIdentifier === MEALS_WEEK_ACTION) deps.openMealsWeek?.();
    else deps.openCooking(tonight.recipeId, tonight.servings);
    return 'opened';
  }
  if (isAppUpdate(data) && deps.openAppUpdate !== undefined) {
    // « Plus tard » ferme la notification : elle ne revient pas pour cette version.
    if (actionIdentifier === APP_UPDATE_LATER_ACTION) {
      if (notificationId !== '') await deps.dismiss(notificationId);
      return 'acted';
    }
    // « Installer » ne ferme pas sa notification de lui-même, le toucher du corps si.
    if (actionIdentifier === APP_UPDATE_INSTALL_ACTION && notificationId !== '') {
      await deps.dismiss(notificationId);
    }
    await deps.openAppUpdate();
    return 'opened';
  }
  return 'ignored';
}

/** The keys of the responses already handled, kept at most this many. */
const SEEN_LIMIT = 50;

/** The keys of the responses already handled, read loosely: anything unreadable reads as none. */
function seenKeys(storage: QueueStorage): string[] {
  const value = storage.get();
  if (typeof value !== 'string') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return [];
  }
  return Array.isArray(parsed)
    ? parsed.filter((key): key is string => typeof key === 'string')
    : [];
}

/** Remembers one handled response, the oldest forgotten beyond the limit. */
async function rememberResponse(storage: QueueStorage, key: string): Promise<void> {
  const keys = seenKeys(storage);
  keys.push(key);
  await storage.set(JSON.stringify(keys.slice(-SEEN_LIMIT)));
}

/**
 * The key of one response: the notification's identifier, when it was shown, and the action
 * pressed. The briefing and the review keep one identifier from one ring to the next: without the
 * date, the touch of a new day would be taken for the one already handled (#434).
 */
function responseKey(response: ResponseLike): string {
  const { date, request } = response.notification;
  const shown = typeof date === 'number' ? String(date) : '';
  return `${request.identifier}@${shown}#${response.actionIdentifier ?? ''}`;
}

/**
 * The responses being handled right now: the memory persisted on the phone only shows a write
 * once it is done, so two identical responses launched together (the listener, and the last
 * response read again) both read an empty memory. This set is checked and filled in the same
 * synchronous step, before any `await`, and emptied once the response is done — from then on
 * the persisted memory takes over.
 */
const handling = new Set<string>();

/** Handles one response of `expo-notifications`, with the notification's own identifier. */
export async function respondToResponse(
  response: ResponseLike,
  deps: RespondDeps,
): Promise<'opened' | 'acted' | 'ignored'> {
  // Une même réponse peut arriver plusieurs fois (l'écouteur, la tâche, puis la dernière réponse
  // relue au démarrage ou au retour au premier plan) : elle n'agit qu'une fois — ni en parallèle (le Set ci-dessus,
  // rempli avant tout `await`), ni de près en près (la mémoire persistée).
  const key = responseKey(response);
  if (handling.has(key) || (deps.seen !== undefined && seenKeys(deps.seen).includes(key))) {
    return 'ignored';
  }
  handling.add(key);
  try {
    if (deps.seen !== undefined) await rememberResponse(deps.seen, key);
    return await respondToData(
      response.notification.request.content.data,
      response.actionIdentifier,
      deps,
      response.notification.request.identifier,
      response.notification.request.content.title ?? undefined,
    );
  } finally {
    handling.delete(key);
  }
}

/**
 * Whether a touch brings the app to the foreground, and is answered there once the screens are
 * ready: the body of any notification, « Installer » of a version ready (#509), « Moins bien » of
 * the next morning (#528), and « Proposer », « Cuisiner », « Voir la semaine » of the Cuisine
 * (#602).
 */
export function opensApp(actionIdentifier: string | null | undefined): boolean {
  return (
    actionIdentifier === ExpoNotifications.DEFAULT_ACTION_IDENTIFIER ||
    actionIdentifier === APP_UPDATE_INSTALL_ACTION ||
    actionIdentifier === NEXT_MORNING_WORSE_ACTION ||
    actionIdentifier === MEALS_PROPOSE_ACTION ||
    actionIdentifier === MEALS_COOK_ACTION ||
    actionIdentifier === MEALS_WEEK_ACTION
  );
}

/**
 * The touch on a notification that the background task received, read loosely: `undefined` for
 * anything that is not a press on one of the app's buttons — the touch on the *body* opens the
 * app, and is answered there (the listener, or the last response read once the screens are
 * ready); Android does not even hand it to the task.
 *
 * Android hands the task a bundle serialised by `NotificationSerializer.toBundle`: for a local
 * notification, the data are a JSON text under `content.dataString`, and there is no
 * `content.data` object (only the listener's route converts it). The task therefore reads
 * `dataString` itself; an unreadable text makes the response ignored, never a crash.
 */
export function responseOfTask(payload: unknown): ResponseLike | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const { actionIdentifier, notification } = payload as {
    actionIdentifier?: unknown;
    notification?: unknown;
  };
  if (typeof actionIdentifier !== 'string') return undefined;
  if (notification === null || typeof notification !== 'object') return undefined;
  const request = (notification as { request?: unknown }).request;
  if (request === null || typeof request !== 'object') return undefined;
  const content = (request as { content?: unknown }).content;
  if (content === null || typeof content !== 'object') return undefined;
  // Le toucher du corps ouvre l'appli : l'appli le traite elle-même, la tâche passe. De même pour
  // « Installer » d'une mise à jour (#509), qui ouvre l'appli : l'installateur part du premier plan.
  if (opensApp(actionIdentifier)) return undefined;
  const { data, dataString } = content as { data?: unknown; dataString?: unknown };
  let read = data;
  if (read === undefined && typeof dataString === 'string') {
    try {
      read = JSON.parse(dataString);
    } catch {
      return undefined;
    }
  }
  const readRequest = request as ResponseLike['notification']['request'];
  // La date de la notification fait partie de la clé de la réponse : la même que celle que
  // l'écouteur ou la réponse relue au retour au premier plan verront.
  const { date } = notification as { date?: unknown };
  return {
    actionIdentifier,
    notification: {
      ...(typeof date === 'number' ? { date } : {}),
      request: {
        ...readRequest,
        content: { ...readRequest.content, data: read },
      },
    },
  };
}

/**
 * Writes actions to the queue, merged and capped as `act` does, without sending them: the answers
 * of one press are all on the phone before the first send, so a killed app loses none (#435).
 */
export async function enqueue(
  actions: readonly QueuedAction[],
  deps: { queueStorage: QueueStorage; now?: () => number },
): Promise<void> {
  const now = deps.now ?? (() => Date.now());
  let queue = parseQueue(deps.queueStorage);
  for (const action of actions) queue = mergeAction(queue, { ...action, queuedAt: now() });
  await saveQueue(deps.queueStorage, capQueue(queue));
}

/**
 * Handles an action pressed on a notification. The queue is written first, merged (the last
 * action wins) and capped: once the press is on the phone, a killed app can no longer lose it —
 * even while the send hangs, the synchronisation will replay it. A report then gets its local
 * stand-in right away: a notification rings at now + the report's minutes, so the ring exists
 * even if the app dies before the synchronisation could program the occurrence the server holds;
 * the next synchronisation replaces it — unless the server answered that the reminder is gone or
 * in conflict, in which case the stand-in is cancelled: it would ring for a reminder that no
 * longer exists. Only the pressed action is then sent — the replay of the rest of the queue
 * belongs to the synchronisation, and an app that is dying has no use for the extra sends.
 */
export async function act(
  action: QueuedAction,
  deps: {
    queueStorage: QueueStorage;
    send: (queued: QueuedAction) => Promise<SendOutcome>;
    now?: () => number;
    /** Schedules the stand-in, and gives back how to cancel it. */
    snoozeStandIn?: (
      standIn: { reminderId: string; minutes: 10 | 60 },
      ringsAt: number,
    ) => Promise<() => Promise<void>>;
  },
): Promise<SendOutcome> {
  const now = deps.now ?? (() => Date.now());
  // La date de la presse accompagne l'action : le rejeu saura la dater (et le serveur, la
  // rejouer à l'identique).
  const stamped: QueuedAction = { ...action, queuedAt: now() };
  // Les plafonds tiennent aussi ici : une longue série de presses hors ligne ne dépasse pas 50
  // rappels ni 400 actions de l'entraînement entre deux synchronisations.
  const queue = capQueue(mergeAction(parseQueue(deps.queueStorage), stamped));
  await saveQueue(deps.queueStorage, queue);
  let cancelStandIn: (() => Promise<void>) | undefined;
  if (stamped.kind === 'reminder-snooze') {
    try {
      cancelStandIn = await deps.snoozeStandIn?.(
        { reminderId: stamped.reminderId, minutes: stamped.minutes },
        now() + stamped.minutes * 60_000,
      );
    } catch {
      // Un échec du téléphone (notifications coupées…) n'empêche pas l'envoi : la
      // synchronisation qui suit programme ce que le serveur tient.
    }
  }
  let outcome: SendOutcome;
  try {
    outcome = await deps.send(stamped);
  } catch {
    outcome = 'unreachable';
  }
  if (outcome === 'done' || outcome === 'gone') {
    // Le serveur a pris l'action, ou ne la prendra jamais (rappel disparu, conflit) : elle
    // quitte la file que la presse venait d'écrire.
    await saveQueue(
      deps.queueStorage,
      queue.filter((one) => one !== stamped),
    );
    if (outcome === 'gone') {
      try {
        await cancelStandIn?.();
      } catch {
        // Le retrait local ne masque pas la réponse du serveur (#364), comme pour l'arrêt d'un
        // minuteur : la synchronisation qui suit retire ce qui serait resté.
      }
    }
  } else if (outcome === 'refused') {
    // Premier refus du serveur pour cette action : le délai des sept jours part de là.
    await saveQueue(
      deps.queueStorage,
      queue.map((one) => (one === stamped ? { ...one, refusedAt: now() } : one)),
    );
  }
  // Injoignable : la file écrite au début suffit, rien n'est daté.
  return outcome;
}
