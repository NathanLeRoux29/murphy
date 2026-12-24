import { APK_CONTENT_TYPE } from '@murphy/shared';
import * as BackgroundTask from 'expo-background-task';
import Constants from 'expo-constants';
import { ActivityAction, startActivityAsync } from 'expo-intent-launcher';
import * as ExpoNotifications from 'expo-notifications';
import { Alert } from 'react-native';
import { create } from 'zustand';

import { canRequestPackageInstalls } from '../../modules/murphy-installs';
import { appUpdatesApi } from '../api';
import type { NotificationsModule } from '../reminders/notifier';
import { secureStorage } from '../reminders/app';
import {
  APP_UPDATE_TASK,
  createUpdateCheck,
  hideBanner,
  readStoredUpdate,
  statusOfStored,
  type UpdateCheckResult,
  type UpdateStatus,
} from './check';
import { apkFile, createUpdateFiles } from './files';
import { installUpdate, type InstallOutcome } from './install';
import { installedVersionOf } from './installed';

/**
 * The app's own wiring of the updates (#509): the real client, the cache of `expo-file-system`,
 * `expo-notifications`, the background task, and Android's installer through
 * `expo-intent-launcher`. The layout (start-up, return to the foreground), the background task
 * (`updates/task.ts`), Réglages › Application, the banner and the notification only call what is
 * exported here.
 */

/** Where the version ready, the last one notified and the banner hidden are kept: this phone. */
const STORAGE_KEY = 'murphy.app.updates';

/** Where « the explanation was accepted once » is kept, for a phone the app cannot ask. */
const EXPLAINED_KEY = 'murphy.app.updates.explained';

/** The least time between two runs of the background task, in minutes: Android's own minimum. */
const TASK_INTERVAL_MINUTES = 15;

/** At the return to the foreground, a check runs once an hour at most. */
const FOREGROUND_CHECK_INTERVAL_MS = 60 * 60_000;

/** Android's flag that lets the installer read the APK of the cache. */
const FLAG_GRANT_READ_URI_PERMISSION = 1;

/** Android's action that shows a file: the installer, for an APK. */
const ACTION_VIEW = 'android.intent.action.VIEW';

const storage = secureStorage(STORAGE_KEY);
const explained = secureStorage(EXPLAINED_KEY);
const notifications = ExpoNotifications as unknown as NotificationsModule;
/** Read once for the check: the versionCode of an installed app never changes while it runs. */
const installedVersionCode = installedVersionOf(Constants.expoConfig).versionCode;

interface AppUpdateState {
  status: UpdateStatus;
  /** The version whose banner was hidden by its cross. */
  hidden: number | null;
  /** A check asked by hand (« Vérifier maintenant », « Réessayer ») is under way. */
  checking: boolean;
  /** The explanation of the permission is on screen: its answer is awaited. */
  explaining: boolean;
}

/** What the screens show of the updates; the status of the stored state until the first check. */
export const useAppUpdateStore = create<AppUpdateState>()(() => {
  const stored = readStoredUpdate(storage);
  return {
    status: statusOfStored(stored, installedVersionCode),
    hidden: stored.hidden,
    checking: false,
    explaining: false,
  };
});

/** The version of the app installed: `0.1.N`, and its versionCode. */
export function installedVersion(): { version: string; versionCode: number } {
  return installedVersionOf(Constants.expoConfig);
}

const files = createUpdateFiles((versionCode) => appUpdatesApi.apk(versionCode));

const check = createUpdateCheck({
  installedVersionCode,
  now: () => new Date(),
  latest: () => appUpdatesApi.latest(),
  files,
  storage,
  canNotify: async () => (await ExpoNotifications.getPermissionsAsync()).granted,
  notifications,
  onStatus: (status) => {
    useAppUpdateStore.setState({ status });
  },
});

/** One check of a new version. Never throws: a failure is answered at the next one. */
export async function checkAppUpdate(): Promise<UpdateCheckResult> {
  try {
    return await check();
  } catch {
    return 'failed';
  }
}

/** « Vérifier maintenant » and « Réessayer »: a check, shown as under way. */
export async function checkAppUpdateNow(): Promise<void> {
  useAppUpdateStore.setState({ checking: true });
  try {
    await checkAppUpdate();
  } finally {
    useAppUpdateStore.setState({ checking: false });
  }
}

/** When the last check of the opening or of a return to the foreground ran. */
let lastAutomaticCheck: number | null = null;
let taskRegistered = false;

/**
 * At the opening of the app, and at each return to the foreground (once an hour at most, once the
 * server answered): the background task registered (once per launch), then a check. Never throws.
 */
export async function syncAppUpdates(now = Date.now()): Promise<void> {
  try {
    if (!taskRegistered) {
      taskRegistered = true;
      await BackgroundTask.registerTaskAsync(APP_UPDATE_TASK, {
        minimumInterval: TASK_INTERVAL_MINUTES,
      });
    }
  } catch {
    // Sans la tâche, l'ouverture et le premier plan vérifient quand même.
    taskRegistered = false;
  }
  if (lastAutomaticCheck !== null && now - lastAutomaticCheck < FOREGROUND_CHECK_INTERVAL_MS) {
    return;
  }
  // Un serveur injoignable (pas encore de réglages, hors réseau) ne compte pas : le premier
  // retour au premier plan avec le serveur vérifie aussitôt.
  if ((await checkAppUpdate()) !== 'offline') lastAutomaticCheck = now;
}

/** The cross of the banner: hidden until the next version. */
export async function hideAppUpdateBanner(versionCode: number): Promise<void> {
  useAppUpdateStore.setState({ hidden: versionCode });
  try {
    await hideBanner(storage, versionCode);
  } catch {
    // Caché pour ce lancement : la croix sera à refaire au suivant.
  }
}

/** The answer of the explanation on screen, once given. */
let answerExplanation: ((accepted: boolean) => void) | null = null;

/** The explanation of the permission, on screen until « Ouvrir le réglage » or « Pas maintenant ». */
function explain(): Promise<boolean> {
  answerExplanation?.(false);
  return new Promise((resolve) => {
    answerExplanation = resolve;
    useAppUpdateStore.setState({ explaining: true });
  });
}

/** The explanation answered: `true` for « Ouvrir le réglage ». */
export function answerUpdateExplanation(accepted: boolean): void {
  const answer = answerExplanation;
  answerExplanation = null;
  useAppUpdateStore.setState({ explaining: false });
  answer?.(accepted);
}

/** The package of the app, for its own page « Installer des applis inconnues ». */
function packageName(): string {
  return Constants.expoConfig?.android?.package ?? 'dev.murphy.app';
}

const INSTALL_FAILED = 'Murphy n’a pas pu ouvrir l’installation de la nouvelle version.';

/**
 * « Installer »: Android's installer on the APK of the version ready, the permission asked first
 * when it is missing. An APK no longer whole (the system cleared the cache) is checked again. Never
 * throws: a failure is told to the owner.
 */
export async function installAppUpdate(): Promise<InstallOutcome | 'none'> {
  const { status } = useAppUpdateStore.getState();
  if (status.kind !== 'ready') return 'none';
  try {
    return await installUpdate(status.release, {
      canRequestInstalls: canRequestPackageInstalls,
      explained: {
        get: () => explained.get() === 'true',
        set: () => explained.set('true'),
      },
      explain,
      openInstallSettings: async () => {
        await startActivityAsync(ActivityAction.MANAGE_UNKNOWN_APP_SOURCES, {
          data: `package:${packageName()}`,
        });
      },
      launchInstaller: async (release) => {
        if (!(await files.isWhole(release))) {
          void checkAppUpdate();
          throw new Error('APK absent');
        }
        await startActivityAsync(ACTION_VIEW, {
          data: apkFile(release).contentUri,
          type: APK_CONTENT_TYPE,
          flags: FLAG_GRANT_READ_URI_PERMISSION,
        });
      },
    });
  } catch {
    Alert.alert('Mise à jour', INSTALL_FAILED);
    return 'none';
  }
}
