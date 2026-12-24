import { appReleaseSchema, type AppRelease } from '@murphy/shared';
import { AndroidImportance } from 'expo-notifications';
import { z } from 'zod';

import { isQuietHour } from '../mail/alerts';
import type { NotificationsModule } from '../reminders/notifier';
import type { QueueStorage } from '../reminders/queue';

/**
 * The check of a new version of the app (#509): the phone asks the server for the last version
 * built on the PC (`GET /app/latest`), downloads its APK when its `versionCode` is higher than the
 * installed one, checks its size and fingerprint, then says it is ready: one notification per
 * version, the banner of the opening screen and Réglages › Application. Android installs it only
 * after a press of the owner (`install.ts`).
 */

/** The name of the background task that checks the new versions, about every 15 minutes. */
export const APP_UPDATE_TASK = 'murphy-app-update';

/** The Android channel of the updates, set apart in the phone's settings. */
export const APP_UPDATE_CHANNEL = 'app-updates';

/** The mark of the app's notification of a version ready, in its data. */
export const APP_UPDATE_MARK = 'app-update';

/** The category of its buttons. */
export const APP_UPDATE_CATEGORY = 'mise-a-jour';

/** « Installer »: opens the app, which opens Android's installer. */
export const APP_UPDATE_INSTALL_ACTION = 'install';

/** « Plus tard »: closes the notification, which never comes back for this version. */
export const APP_UPDATE_LATER_ACTION = 'later';

/** What Réglages › Application and the banner show. */
export type UpdateStatus =
  /** Not checked yet, nothing known. */
  | { kind: 'idle' }
  | { kind: 'up-to-date'; checkedAt: number }
  | { kind: 'downloading'; release: AppRelease; written: number }
  | { kind: 'ready'; release: AppRelease }
  /** The download was cut, or the file received is not the one announced: erased. */
  | { kind: 'failed'; release: AppRelease };

/**
 * What the phone keeps between two checks: the version ready (its APK whole in the cache), the
 * last version notified, the version whose banner was hidden, and the time of the last check that
 * reached the server.
 */
export interface StoredUpdate {
  ready: AppRelease | null;
  notified: number | null;
  hidden: number | null;
  checkedAt: number | null;
}

const versionCodeSchema = z.int().positive();

const storedSchema = z.object({
  ready: appReleaseSchema.nullable().catch(null),
  notified: versionCodeSchema.nullable().catch(null),
  hidden: versionCodeSchema.nullable().catch(null),
  checkedAt: z.number().int().nonnegative().nullable().catch(null),
});

const EMPTY: StoredUpdate = { ready: null, notified: null, hidden: null, checkedAt: null };

/** The stored state, read loosely: anything unreadable reads as empty. */
export function readStoredUpdate(storage: QueueStorage): StoredUpdate {
  const value = storage.get();
  if (typeof value !== 'string') return EMPTY;
  try {
    const parsed = storedSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : EMPTY;
  } catch {
    return EMPTY;
  }
}

/** Writes a change over what is stored now: the other fields are read again, never lost. */
async function updateStored(storage: QueueStorage, change: Partial<StoredUpdate>): Promise<void> {
  await storage.set(JSON.stringify({ ...readStoredUpdate(storage), ...change }));
}

/** The cross of the banner: hidden until the next version. */
export function hideBanner(storage: QueueStorage, versionCode: number): Promise<void> {
  return updateStored(storage, { hidden: versionCode });
}

/** The status to show before the first check of a launch: what the last checks left. */
export function statusOfStored(stored: StoredUpdate, installedVersionCode: number): UpdateStatus {
  if (stored.ready !== null && stored.ready.versionCode > installedVersionCode) {
    return { kind: 'ready', release: stored.ready };
  }
  return stored.checkedAt === null
    ? { kind: 'idle' }
    : { kind: 'up-to-date', checkedAt: stored.checkedAt };
}

/** The APKs in the cache of the app. */
export interface UpdateFiles {
  /** Whether the APK of `release` is there, of its size and of its SHA-256. */
  isWhole(release: AppRelease): Promise<boolean>;
  /** Downloads its APK from zero, saying how many bytes are written; rejects when cut. */
  download(release: AppRelease, onProgress: (written: number) => void): Promise<void>;
  /** Erases every APK of the cache, but the one of `keep`. Never throws. */
  clear(keep?: AppRelease): void;
}

export interface UpdateCheckDeps {
  /** The `versionCode` of the app installed. */
  installedVersionCode: number;
  /** The phone's clock: the time of the check, and the silence of the night. */
  now(): Date;
  /** `GET /app/latest`: `null` when the server has no version; rejects when out of reach. */
  latest(): Promise<AppRelease | null>;
  files: UpdateFiles;
  /** Where `StoredUpdate` is kept, on the phone. */
  storage: QueueStorage;
  /** Whether the phone lets the app notify: without it, the notification waits. */
  canNotify(): Promise<boolean>;
  notifications: Pick<
    NotificationsModule,
    'setNotificationChannelAsync' | 'setNotificationCategoryAsync' | 'scheduleNotificationAsync'
  >;
  /** Told each change of the status: the screens show it. */
  onStatus(status: UpdateStatus): void;
}

/**
 * What a check did: `up-to-date`, a version `ready`, a download `failed`, or the server out of
 * reach (`offline`): nothing changed then, the next check tries again.
 */
export type UpdateCheckResult = 'up-to-date' | 'ready' | 'failed' | 'offline';

/** The channel « Mises à jour » and the buttons of its notification. Idempotent. */
export async function ensureUpdateNotifications({
  notifications,
}: Pick<UpdateCheckDeps, 'notifications'>): Promise<void> {
  await notifications.setNotificationChannelAsync(APP_UPDATE_CHANNEL, {
    name: 'Mises à jour',
    importance: AndroidImportance.DEFAULT,
    sound: 'default',
  });
  await notifications.setNotificationCategoryAsync(APP_UPDATE_CATEGORY, [
    {
      identifier: APP_UPDATE_INSTALL_ACTION,
      buttonTitle: 'Installer',
      options: { opensAppToForeground: true },
    },
    {
      identifier: APP_UPDATE_LATER_ACTION,
      buttonTitle: 'Plus tard',
      options: { opensAppToForeground: false },
    },
  ]);
}

/** Whether two announces speak of the same APK. */
function sameRelease(a: AppRelease | null, b: AppRelease): boolean {
  return (
    a !== null && a.versionCode === b.versionCode && a.sha256 === b.sha256 && a.size === b.size
  );
}

/**
 * The check, one at a time: a call while one runs gets its answer. One APK is kept, the one of the
 * version ready; it is erased once the installed version caught up with it, or when the server no
 * longer offers it.
 */
export function createUpdateCheck(deps: UpdateCheckDeps): () => Promise<UpdateCheckResult> {
  let running: Promise<UpdateCheckResult> | null = null;

  /** One notification per version, never at night nor when the phone would drop it. */
  async function notifyOnce(release: AppRelease): Promise<void> {
    if (readStoredUpdate(deps.storage).notified === release.versionCode) return;
    if (isQuietHour(deps.now()) || !(await deps.canNotify())) return;
    await ensureUpdateNotifications(deps);
    await deps.notifications.scheduleNotificationAsync({
      identifier: `app-update-${String(release.versionCode)}`,
      content: {
        title: 'Mise à jour de Murphy prête',
        body: `Version ${release.version}. Appuie pour l’installer.`,
        data: { murphy: APP_UPDATE_MARK, versionCode: release.versionCode },
        categoryIdentifier: APP_UPDATE_CATEGORY,
      },
      trigger: { channelId: APP_UPDATE_CHANNEL },
    });
    await updateStored(deps.storage, { notified: release.versionCode });
  }

  /** The APK of `release` whole in the cache: kept, or downloaded again from zero. */
  async function fetchApk(release: AppRelease): Promise<boolean> {
    const { ready } = readStoredUpdate(deps.storage);
    if (sameRelease(ready, release) && (await deps.files.isWhole(release))) return true;
    deps.files.clear();
    await updateStored(deps.storage, { ready: null });
    deps.onStatus({ kind: 'downloading', release, written: 0 });
    try {
      await deps.files.download(release, (written) => {
        deps.onStatus({ kind: 'downloading', release, written });
      });
      if (await deps.files.isWhole(release)) return true;
    } catch {
      // Coupé : ce qui a été écrit est effacé ci-dessous, la prochaine vérification repart de zéro.
    }
    deps.files.clear();
    deps.onStatus({ kind: 'failed', release });
    return false;
  }

  async function run(): Promise<UpdateCheckResult> {
    const { ready } = readStoredUpdate(deps.storage);
    // La version installée a rattrapé celle qui était prête : son APK ne sert plus.
    if (ready !== null && ready.versionCode <= deps.installedVersionCode) {
      deps.files.clear();
      await updateStored(deps.storage, { ready: null });
    }
    let latest: AppRelease | null;
    try {
      latest = await deps.latest();
    } catch {
      deps.onStatus(statusOfStored(readStoredUpdate(deps.storage), deps.installedVersionCode));
      return 'offline';
    }
    const checkedAt = deps.now().getTime();
    if (latest === null || latest.versionCode <= deps.installedVersionCode) {
      deps.files.clear();
      await updateStored(deps.storage, { ready: null, checkedAt });
      deps.onStatus({ kind: 'up-to-date', checkedAt });
      return 'up-to-date';
    }
    if (!(await fetchApk(latest))) return 'failed';
    await updateStored(deps.storage, { ready: latest, checkedAt });
    deps.onStatus({ kind: 'ready', release: latest });
    await notifyOnce(latest);
    return 'ready';
  }

  return () => {
    running ??= run().finally(() => {
      running = null;
    });
    return running;
  };
}
