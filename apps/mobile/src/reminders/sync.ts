import type { RemindersClient } from '../api/reminders';
import type { TrainingClient } from '../api/training';
import type { TrainingSessionDetail, TrainingSetLog } from '@murphy/shared';

import { ApiError, failureMessage } from '../api/errors';
import { applyPlan, planFromPhone, type NotificationsModule } from './notifier';
import { desiredNotifications, type DesiredNotification } from './plan';
import {
  capQueue,
  parseQueue,
  replayActions,
  saveQueue,
  type QueuedAction,
  type QueueStorage,
  type SendOutcome,
  type TrainingFeedbackAction,
  type TrainingRunAction,
  type TrainingSetAction,
} from './queue';

/**
 * The synchronisation of the scheduled notifications with the server: at the start-up, at the
 * return to the foreground, after a reply of Murphy's, after an action of the Rappels page. It
 * replays the queued actions first (so that what the server reads is up to date), reads the
 * reminders and the timers, and aligns what the phone carries. Every failure is swallowed: a
 * synchronisation that fails leaves the phone as it was, and waits for the next one.
 */

/** The subset of `expo-notifications`' permissions the synchronisation reads. */
export interface PermissionModule {
  getPermissionsAsync(): Promise<{ granted: boolean; status: string; canAskAgain: boolean }>;
  requestPermissionsAsync(): Promise<{ granted: boolean; status: string; canAskAgain: boolean }>;
}

/** The permission's state, as the Rappels page shows it. */
export type PermissionState = 'unknown' | 'granted' | 'denied';

/**
 * The exact alarms' state, as the Rappels page shows it: `unknown` without Android's question,
 * `askable` when Android could still be asked but nothing has yet (their dialog is refused by
 * default from Android 14, so the page leads the ask instead of waiting for one).
 */
export type ExactAlarmState = 'unknown' | 'askable' | 'granted' | 'refused';

export interface SyncDeps {
  reminders: RemindersClient;
  notifications: NotificationsModule;
  /** The storage of the offline queue (`reminders/queue.ts`). */
  queueStorage: QueueStorage;
  /** The storage of the « permission already asked » mark. */
  markStorage: QueueStorage;
  permissions: PermissionModule;
  /** The exact alarms, asked on Android only (`undefined` elsewhere). */
  exactAlarm?: PermissionModule;
  now(): number;
  /** Whether the app is in the foreground: never ask anything from the background. */
  isForeground(): boolean;
  /**
   * The app's own word before the system's dialog: shown once per ask, answered `true` when the
   * user wants to go on to the system's question. `message` is the caller's own word (the
   * important mails say why they ask); without it, the app's default one (the reminders').
   */
  explain(message?: string): Promise<boolean>;
  /** Told how the permission stands, for the Rappels page. */
  onPermission(state: PermissionState, canAskAgain: boolean): void;
  /** Told how the exact alarms stand, for the Rappels page. */
  onExactAlarm(state: ExactAlarmState): void;
  /**
   * Where the training's actions queued offline are sent: the sets (#331), the runs (#332), the
   * answers of the next morning (#335) and the feelings (#463).
   */
  training?: Partial<
    Pick<TrainingClient, 'logSet' | 'logRun' | 'answerNextMorning' | 'giveFeedback'>
  >;
  /** Told when the server took a set, with the set it noted: the copy of the week keeps it (#463). */
  onTrainingSetDone?: (action: TrainingSetAction, log: TrainingSetLog) => void;
  /** Told when the server took a run, with the session now done (#463). */
  onTrainingRunDone?: (action: TrainingRunAction, session: TrainingSessionDetail) => void;
  /**
   * Told when the server took a feeling, with the session now done (#463): the note of the next
   * morning and Murphy's turn follow, as after the answer of the feeling's screen.
   */
  onTrainingFeedbackDone?: (action: TrainingFeedbackAction, session: TrainingSessionDetail) => void;
  /** Told when the server refused a queued feeling for good (#463). */
  onTrainingFeedbackGone?: (action: TrainingFeedbackAction, message: string) => void;
  /** Told when the server refused a queued set for good: the session's screen says so. */
  onTrainingSetGone?: (action: TrainingSetAction, message: string) => void;
  /** Told when the server refused a queued run for good (#332): the session's screen says so. */
  onTrainingRunGone?: (action: TrainingRunAction, message: string) => void;
}

/**
 * Whether the server refused the action for good: a request it cannot accept (an occurrence
 * already past, 400), a reminder it no longer knows (404), or a conflicting state (409). The
 * action leaves the queue, and must not ring a stand-in: the server did not take the report, so
 * a stand-in would ring for nothing. Everything else — out of reach, refused access, too many
 * requests, a failure of the server itself, an unreadable answer — is kept: the next
 * synchronisation tries again.
 */
function isGone(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.failure.kind === 'server' &&
    [400, 404, 409].includes(error.failure.status)
  );
}

/**
 * The state the permission's answer tells, read like the Rappels page shows it: denied as soon as
 * the system says `denied` — even when it can be asked again, the page must then offer to ask —
 * and unknown only when no answer was ever given.
 */
function permissionStateOf(answer: {
  granted: boolean;
  status: string;
  canAskAgain: boolean;
}): PermissionState {
  if (answer.granted) return 'granted';
  if (answer.status === 'denied') return 'denied';
  return answer.canAskAgain ? 'unknown' : 'denied';
}

/**
 * The sender of the queued actions: `done` once the server took the action; `gone` when it
 * refused it for good (a request it cannot accept, 400, a reminder deleted, 404, a conflicting
 * state, 409 — the action is abandoned, without ringing a stand-in); `refused` when it answered without
 * taking it (the action waits, and the seven-day count runs); `unreachable` when it said
 * nothing (the action waits, the count does not run).
 */
export function senderOf(deps: SyncDeps): (action: QueuedAction) => Promise<SendOutcome> {
  return async (action) => {
    try {
      if (action.kind === 'training-feedback') {
        if (deps.training?.giveFeedback === undefined) return 'unreachable';
        const session = await deps.training.giveFeedback(action.sessionId, {
          difficulty: action.difficulty,
          form: action.form,
          note: action.note,
          pains: action.pains,
          at: action.at,
        });
        deps.onTrainingFeedbackDone?.(action, session);
      } else if (action.kind === 'training-morning') {
        if (deps.training?.answerNextMorning === undefined) return 'unreachable';
        await deps.training.answerNextMorning({
          painId: action.painId,
          sessionId: action.sessionId,
          value: action.value,
          at: action.at,
        });
      } else if (action.kind === 'training-run') {
        if (deps.training?.logRun === undefined) return 'unreachable';
        const session = await deps.training.logRun(action.sessionId, {
          distanceMeters: action.distanceMeters,
          durationSeconds: action.durationSeconds,
          elevationGainMeters: action.elevationGainMeters,
          intervalsDone: action.intervalsDone,
          note: action.note,
        });
        deps.onTrainingRunDone?.(action, session);
      } else if (action.kind === 'training-set') {
        if (deps.training?.logSet === undefined) return 'unreachable';
        const log = await deps.training.logSet(action.sessionId, {
          sessionExerciseId: action.sessionExerciseId,
          setNumber: action.setNumber,
          reps: action.reps,
          loadKg: action.loadKg,
          durationSeconds: action.durationSeconds,
          at: action.at,
        });
        deps.onTrainingSetDone?.(action, log);
      } else if (action.kind === 'reminder-done')
        await deps.reminders.doneReminder(action.reminderId, action.dueAt);
      else if (action.kind === 'reminder-snooze') {
        await deps.reminders.snoozeReminder(action.reminderId, action.minutes, action.dueAt);
      } else await deps.reminders.cancelTimer(action.timerId);
      return 'done';
    } catch (error) {
      if (isGone(error)) {
        if (action.kind === 'training-set' && error instanceof ApiError) {
          deps.onTrainingSetGone?.(action, failureMessage(error.failure));
        }
        if (action.kind === 'training-run' && error instanceof ApiError) {
          deps.onTrainingRunGone?.(action, failureMessage(error.failure));
        }
        if (action.kind === 'training-feedback' && error instanceof ApiError) {
          deps.onTrainingFeedbackGone?.(action, failureMessage(error.failure));
        }
        return 'gone';
      }
      // Le délai des sept jours ne court que quand le serveur a parlé : « hors ligne » (panne de
      // réseau, ou un 5xx sans l'enveloppe d'erreur JSON — la page d'un proxy, par exemple, que
      // le client lit « hors ligne ») ne date rien, pas plus qu'une erreur qui n'est même pas
      // une réponse de l'API. Un 5xx avec l'enveloppe est au contraire une réponse du serveur :
      // il se lit « refusé », et le délai court.
      const unreachable = !(error instanceof ApiError) || error.failure.kind === 'offline';
      return unreachable ? 'unreachable' : 'refused';
    }
  };
}

/** Sends every queued action to the server; the ones the server answered without taking stay
 * queued — dated by their first refusal — and those refused for more than seven days are
 * abandoned. The file is rewritten whenever its content changed, even at equal length: the
 * date of a first refusal must survive until the next synchronisation. */
async function replayQueue(deps: SyncDeps): Promise<void> {
  const queue = parseQueue(deps.queueStorage);
  const remaining = capQueue(await replayActions(queue, senderOf(deps), () => deps.now()));
  await saveQueue(deps.queueStorage, remaining);
}

/**
 * Asks the notification permission when it is time: something rings, no answer was ever given
 * (or the ask is explicit, from the Rappels page), and the app is in the foreground — never from
 * a synchronisation run in the background. The app's own word comes first; the mark is set after
 * the answer, never before — and also on a « Plus tard » : otherwise the explanation would come
 * back at every return to the foreground, while the Rappels page's button still asks again.
 * Answers whether the ask happened.
 */
async function askPermissionFlow(
  deps: SyncDeps,
  somethingRings: boolean,
  explicit = false,
  explanation?: string,
): Promise<boolean> {
  const status = await deps.permissions.getPermissionsAsync();
  deps.onPermission(permissionStateOf(status), status.canAskAgain);
  let granted = status.granted;
  let asked = false;
  if (!granted && status.canAskAgain) {
    const dueNow = explicit || (somethingRings && deps.isForeground());
    const alreadyAsked = !explicit && deps.markStorage.get() !== null;
    if (dueNow && !alreadyAsked && (await deps.explain(explanation))) {
      const answer = await deps.permissions.requestPermissionsAsync();
      granted = answer.granted;
      asked = true;
      deps.onPermission(permissionStateOf(answer), answer.canAskAgain);
    }
    if (dueNow && !alreadyAsked) await deps.markStorage.set('true');
  }
  // Les alarmes exactes sont lues pour la page, mais demandées seulement par la demande
  // explicite de la page des réglages des notifications — jamais au démarrage : leur boîte
  // ouvre les paramètres du système. Et seulement quand les notifications sont accordées :
  // sinon, la demande rouvrirait la boîte des notifications elle-même.
  await askExactAlarm(deps, explicit && granted);
  return asked;
}

/** The ask under way, by dependencies: a second ask of the synchronisation gives up, an explicit
 * one (the page's button) waits for its turn. */
const pendingAsks = new WeakMap<SyncDeps, Promise<boolean>>();

/** Opens one ask and remembers it as the one in flight, by dependencies. */
function openAsk(
  deps: SyncDeps,
  somethingRings: boolean,
  explicit: boolean,
  explanation?: string,
): Promise<boolean> {
  const run = askPermissionFlow(deps, somethingRings, explicit, explanation).finally(() => {
    pendingAsks.delete(deps);
  });
  pendingAsks.set(deps, run);
  return run;
}

/**
 * The one ask at a time, shared by the synchronisations and the Rappels page: while the app's
 * word or the system's dialog is on screen, a second ask changes nothing and answers `false` —
 * unless it is explicit (the page's button), in which case it waits for the one in flight and
 * then opens its own, so a touch on « Redemander » is never lost behind an open dialog.
 */
function askPermissions(
  deps: SyncDeps,
  somethingRings: boolean,
  explicit = false,
  explanation?: string,
): Promise<boolean> {
  const pending = pendingAsks.get(deps);
  if (pending !== undefined) {
    if (!explicit) return pending.catch(() => undefined).then(() => false);
    return pending
      .catch(() => undefined)
      .then(() => {
        // Une autre demande a pu s'ouvrir entre-temps : elle passe devant, la nôtre s'efface.
        if (pendingAsks.get(deps) !== undefined) return false;
        return openAsk(deps, somethingRings, explicit, explanation);
      });
  }
  return openAsk(deps, somethingRings, explicit, explanation);
}

/**
 * The exact alarms, asked on Android only, after the notification permission's answer: without
 * them the rings keep their hour on most phones but may slip, and the Rappels page says so. An
 * Android that does not ask for them answers granted; outside the ask, the state is only read.
 */
async function askExactAlarm(deps: SyncDeps, mayAsk: boolean): Promise<void> {
  const module = deps.exactAlarm;
  if (module === undefined) {
    // Sans question sur cette plateforme (hors Android), la page n'est pas concernée : la
    // synchronisation n'a rien à y dire, et ne doit pas effacer ce qu'une lecture a dit.
    return;
  }
  const status = await module.getPermissionsAsync();
  if (status.granted) {
    deps.onExactAlarm('granted');
    return;
  }
  if (!status.canAskAgain) {
    deps.onExactAlarm('refused');
    return;
  }
  if (!mayAsk) {
    // La question reste possible : la page Rappels la mène, avec son bouton dédié.
    deps.onExactAlarm('askable');
    return;
  }
  const answer = await module.requestPermissionsAsync();
  deps.onExactAlarm(answer.granted ? 'granted' : 'refused');
}

/**
 * The ask the Rappels page leads: the notification permission, redemandable by an explicit
 * touch, then the exact alarms — only when the notifications stand granted, since their own
 * dialog opens the system's settings.
 */
export async function askReminderPermissions(
  deps: SyncDeps,
  options: { explicit?: boolean; explanation?: string } = {},
): Promise<void> {
  await askPermissions(deps, true, options.explicit === true, options.explanation);
}

/**
 * Whether the exact alarms stand granted: the timers' key carries the alarm's mode, so a
 * permission granted after the scheduling reschedules them and their ring stops slipping.
 * Nothing to read outside Android — granted. A read that fails says not granted: the timers keep
 * their key, the next synchronisation will see.
 */
async function exactAlarmsGranted(deps: SyncDeps): Promise<boolean> {
  if (deps.exactAlarm === undefined) return true;
  try {
    return (await deps.exactAlarm.getPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

/** What the synchronisation aligns, when the server could be read. */
async function readPlan(deps: SyncDeps): Promise<DesiredNotification[] | undefined> {
  const exactTimers = await exactAlarmsGranted(deps);
  try {
    const [reminders, timers] = await Promise.all([
      deps.reminders.listReminders(),
      deps.reminders.listTimers(),
    ]);
    return desiredNotifications(reminders, timers, deps.now(), exactTimers);
  } catch {
    // Out of reach or unreadable: the phone keeps what it has, the next synchronisation will see.
    return undefined;
  }
}

/** One synchronisation, from the queued actions to the aligned notifications. */
export async function syncReminders(deps: SyncDeps): Promise<void> {
  await replayQueue(deps);
  const desired = await readPlan(deps);
  // The ask is not awaited: the app's word and the system's dialog wait for the user, the
  // synchronisation does not — a button pressed while a dialog is open must not wait for the
  // answer. `askPermissions` never opens two asks at once. A failure of the ask itself is
  // swallowed: the synchronisation is done, the next one will read the permission again.
  void askPermissions(deps, desired !== undefined && desired.length > 0).catch(() => undefined);
  if (desired === undefined) return;
  await applyPlan(deps, await planFromPhone(deps, desired));
}

/**
 * One synchronisation at a time: an app that wakes up, receives a reply of Murphy's and comes
 * back to the foreground in the same breath asks for several. A synchronisation asked while one
 * runs does not stack: one single re-run happens after the one in flight, so the file is replayed
 * against the freshest state without reading the server twice for nothing. The actions pressed on
 * the notifications (`act` of `reminders/respond.ts`) run behind the same lock, so a replay in
 * flight can never overwrite a queue that was just written.
 */
export interface ReminderSync {
  /** Runs a synchronisation, or asks for exactly one re-run after the one in flight. */
  sync(): Promise<void>;
  /** Runs a job once no synchronisation is in flight anymore, and alone. */
  locked<T>(job: () => Promise<T>): Promise<T>;
}

export function createReminderSync(deps: SyncDeps): ReminderSync {
  const state = { running: false, rerunAsked: false };
  let tail: Promise<void> = Promise.resolve();
  // lus par des fonctions : TypeScript resserre une variable `let` lue après une `await`,
  // ce qui cacherait une relance demandée pendant la course.
  const rerunAsked = (): boolean => state.rerunAsked;

  function sync(): Promise<void> {
    if (state.running) {
      state.rerunAsked = true;
      return tail;
    }
    state.running = true;
    state.rerunAsked = false;
    // La course elle-même attend la fin de la chaîne : une action pressée (ou une course
    // précédente) n'est jamais chevauchée par une synchronisation.
    const done = tail.then(async () => {
      try {
        await syncReminders(deps);
        while (rerunAsked()) {
          state.rerunAsked = false;
          await syncReminders(deps);
        }
      } finally {
        state.running = false;
      }
    });
    tail = done.then(
      () => undefined,
      () => undefined,
    );
    return tail;
  }

  function locked<T>(job: () => Promise<T>): Promise<T> {
    const result = tail.then(job, job);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  return { sync, locked };
}
