import type { AppRelease } from '@murphy/shared';
import { startActivityAsync } from 'expo-intent-launcher';
import { Alert } from 'react-native';

import { expoBackgroundTaskMemory, resetExpoBackgroundTask } from '../expoBackgroundTaskStandIn';
import { expoNotificationsMemory, resetExpoNotifications } from '../expoNotificationsStandIn';
import { expoTaskManagerMemory } from '../expoTaskManagerStandIn';

// La tâche de fond est définie au chargement de l'entrée de l'appli (`index.ts` la charge avant
// le routeur) : le module est chargé ici, comme le ferait le point d'entrée.
import { handleAppUpdateTask } from '../../src/updates/task';

import { canRequestPackageInstalls } from '../../modules/murphy-installs';
import { useSettingsStore } from '../../src/settings/store';
import {
  answerUpdateExplanation,
  checkAppUpdate,
  checkAppUpdateNow,
  hideAppUpdateBanner,
  installAppUpdate,
  installedVersion,
  syncAppUpdates,
  useAppUpdateStore,
} from '../../src/updates/app';
import { APP_UPDATE_CHANNEL, APP_UPDATE_TASK, readStoredUpdate } from '../../src/updates/check';
import {
  nativeSecureStoreMock,
  resetSecureStore,
  secureStoreData,
  seedSettings,
} from '../secureStore';

/**
 * Les mises à jour reliées au vrai client, au vrai stockage et à la vraie vérification :
 * `expo-notifications`, `expo-background-task` et `expo-intent-launcher` sont des doublures, le
 * cache des APK est en mémoire, et le client parle à un serveur simulé que chaque test règle.
 */

const NEXT: AppRelease = {
  version: '0.1.262',
  versionCode: 262,
  size: 38_000_000,
  sha256: 'a'.repeat(64),
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

const seen: string[] = [];
let mockLatest: () => Promise<Response> = () => Promise.reject(new TypeError('injoignable'));

/** The server announces `release`, or no version (`null`). */
function serve(release: AppRelease | null): void {
  mockLatest = () =>
    Promise.resolve(
      release === null
        ? json({ error: { code: 'not_found', message: 'Aucune version.' } }, 404)
        : json(release),
    );
}

jest.mock('../../src/api', () => {
  const { createAppUpdatesClient } = jest.requireActual<typeof import('../../src/api/appUpdates')>(
    '../../src/api/appUpdates',
  );
  const { useSettingsStore: store } = jest.requireActual<typeof import('../../src/settings/store')>(
    '../../src/settings/store',
  );
  return {
    appUpdatesApi: createAppUpdatesClient({
      getSettings: () => {
        const { settings } = store.getState();
        if (settings == null) throw new Error('Réglages absents.');
        return settings;
      },
      fetch: (input: unknown) => {
        seen.push(new URL(input as string).pathname);
        return mockLatest();
      },
      timers: { setTimeout: () => 1, clearTimeout: () => undefined },
    }),
  };
});

/** The cache of the APKs, in memory: a download writes a whole APK unless told otherwise. */
const mockApks = new Map<number, boolean>();
const mockDownloads: { versionCode: number; url: string; headers: unknown }[] = [];
let mockDownloadWhole = true;

jest.mock('../../src/updates/files', () => ({
  apkFile: (release: { version: string }) => ({
    contentUri: `content://dev.murphy.app.FileSystemFileProvider/cache/updates/murphy-${release.version}.apk`,
  }),
  createUpdateFiles: (
    apk: (versionCode: number) => { url: string; headers: Record<string, string> },
  ) => ({
    isWhole: (release: { versionCode: number }) =>
      Promise.resolve(mockApks.get(release.versionCode) === true),
    download: (release: { versionCode: number }) => {
      mockDownloads.push({ versionCode: release.versionCode, ...apk(release.versionCode) });
      mockApks.set(release.versionCode, mockDownloadWhole);
      return Promise.resolve();
    },
    clear: (keep?: { versionCode: number }) => {
      for (const code of [...mockApks.keys()])
        if (code !== keep?.versionCode) mockApks.delete(code);
    },
  }),
}));

jest.mock('expo-intent-launcher', () => ({
  ActivityAction: { MANAGE_UNKNOWN_APP_SOURCES: 'android.settings.MANAGE_UNKNOWN_APP_SOURCES' },
  startActivityAsync: jest.fn(() => Promise.resolve({ resultCode: 0 })),
}));

jest.mock('../../modules/murphy-installs', () => ({
  canRequestPackageInstalls: jest.fn(() => true),
}));

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    expoConfig: {
      name: 'Murphy',
      slug: 'murphy',
      version: '0.1.254',
      android: { versionCode: 254, package: 'dev.murphy.app' },
    },
  },
}));

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);

const startActivity = jest.mocked(startActivityAsync);
const canInstall = jest.mocked(canRequestPackageInstalls);

/** The notifications of the updates shown on the stand-in. */
function updateNotifications(): { identifier?: string; content: unknown }[] {
  return [...expoNotificationsMemory.scheduled.values()].filter(
    (request) =>
      (request.trigger as { channelId?: string } | null)?.channelId === APP_UPDATE_CHANNEL,
  );
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
  jest.setSystemTime(new Date(2026, 11, 24, 10, 42, 0, 0));
  resetExpoNotifications();
  resetExpoBackgroundTask();
  resetSecureStore();
  mockApks.clear();
  mockDownloads.length = 0;
  mockDownloadWhole = true;
  seen.length = 0;
  mockLatest = () => Promise.reject(new TypeError('injoignable'));
  startActivity.mockClear();
  canInstall.mockReset();
  canInstall.mockReturnValue(true);
  useAppUpdateStore.setState({
    status: { kind: 'idle' },
    hidden: null,
    checking: false,
    explaining: false,
  });
  seedSettings();
  useSettingsStore.getState().load();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('la vérification des mises à jour, branchée à l’appli (#509)', () => {
  it('lit la version installée dans la configuration Expo', () => {
    expect(installedVersion()).toEqual({ version: '0.1.254', versionCode: 254 });
  });

  it('télécharge une version plus récente avec le code d’accès, puis la notifie', async () => {
    serve(NEXT);
    expect(await checkAppUpdate()).toBe('ready');
    expect(seen).toEqual(['/app/latest']);
    expect(mockDownloads).toEqual([
      {
        versionCode: 262,
        url: 'http://192.168.1.10:3000/app/apk/262',
        headers: { Authorization: expect.stringMatching(/^Bearer /) as unknown },
      },
    ]);
    expect(useAppUpdateStore.getState().status).toEqual({ kind: 'ready', release: NEXT });
    expect(updateNotifications()).toHaveLength(1);
    const stored = { get: () => secureStoreData.get('murphy.app.updates') ?? null };
    expect(readStoredUpdate({ ...stored, set: () => Promise.resolve() }).ready).toEqual(NEXT);
  });

  it('dit « à jour » quand le serveur n’a aucune version', async () => {
    serve(null);
    expect(await checkAppUpdate()).toBe('up-to-date');
    expect(useAppUpdateStore.getState().status).toEqual({
      kind: 'up-to-date',
      checkedAt: new Date(2026, 11, 24, 10, 42).getTime(),
    });
  });

  it('ne lève jamais : un échec inattendu compte comme un échec', async () => {
    serve(null);
    // Le téléphone refuse d'écrire l'état gardé.
    nativeSecureStoreMock.default.setValueWithKeyAsync.mockRejectedValueOnce(new Error('panne'));
    expect(await checkAppUpdate()).toBe('failed');
  });

  it('« Vérifier maintenant » montre la vérification en cours, puis son résultat', async () => {
    serve(null);
    const done = checkAppUpdateNow();
    expect(useAppUpdateStore.getState().checking).toBe(true);
    await done;
    expect(useAppUpdateStore.getState().checking).toBe(false);
    expect(useAppUpdateStore.getState().status.kind).toBe('up-to-date');
  });

  it('cache le bandeau d’une version, et le garde caché', async () => {
    await hideAppUpdateBanner(262);
    expect(useAppUpdateStore.getState().hidden).toBe(262);
    expect(JSON.parse(secureStoreData.get('murphy.app.updates') ?? '{}')).toMatchObject({
      hidden: 262,
    });
  });
});

describe('la tâche de fond des mises à jour', () => {
  it('est définie au chargement du point d’entrée', () => {
    expect(expoTaskManagerMemory.tasks.has(APP_UPDATE_TASK)).toBe(true);
  });

  it('lit les réglages, vérifie, et dit à Android si elle a réussi', async () => {
    useSettingsStore.setState({ settings: undefined });
    serve(null);
    expect(await handleAppUpdateTask()).toBe(1);
    expect(useSettingsStore.getState().settings).not.toBeUndefined();
    mockLatest = () => Promise.reject(new TypeError('injoignable'));
    expect(await handleAppUpdateTask()).toBe(2);
  });

  it('s’inscrit une fois, puis vérifie à l’ouverture et au plus une fois par heure', async () => {
    serve(null);
    const start = Date.now();
    await syncAppUpdates(start);
    expect(expoBackgroundTaskMemory.registered.get(APP_UPDATE_TASK)).toEqual({
      minimumInterval: 15,
    });
    expect(seen).toHaveLength(1);
    await syncAppUpdates(start + 30 * 60_000);
    expect(seen).toHaveLength(1);
    await syncAppUpdates(start + 61 * 60_000);
    expect(seen).toHaveLength(2);
    expect(expoBackgroundTaskMemory.calls).toEqual([`register:${APP_UPDATE_TASK}`]);
  });

  it('un serveur injoignable ne compte pas : l’ouverture suivante vérifie de nouveau', async () => {
    // Avant les premiers réglages, ou hors réseau : le premier serveur joignable vérifie aussitôt.
    const later = Date.now() + 5 * 3_600_000;
    await syncAppUpdates(later);
    expect(seen).toHaveLength(1);
    serve(null);
    await syncAppUpdates(later + 60_000);
    expect(seen).toHaveLength(2);
    expect(useAppUpdateStore.getState().status.kind).toBe('up-to-date');
    await syncAppUpdates(later + 2 * 60_000);
    expect(seen).toHaveLength(2);
  });
});

describe('l’installation, branchée à Android', () => {
  async function ready(): Promise<void> {
    serve(NEXT);
    await checkAppUpdate();
  }

  it('ne fait rien sans version prête', async () => {
    expect(await installAppUpdate()).toBe('none');
    expect(startActivity).not.toHaveBeenCalled();
  });

  it('ouvre l’installateur d’Android sur l’adresse content:// de l’APK', async () => {
    await ready();
    expect(await installAppUpdate()).toBe('launched');
    expect(startActivity).toHaveBeenCalledWith('android.intent.action.VIEW', {
      data: 'content://dev.murphy.app.FileSystemFileProvider/cache/updates/murphy-0.1.262.apk',
      type: 'application/vnd.android.package-archive',
      flags: 1,
    });
  });

  it('sans l’autorisation : l’explication, le réglage de Murphy, puis l’installateur', async () => {
    await ready();
    canInstall.mockReturnValueOnce(false);
    const installing = installAppUpdate();
    await jest.advanceTimersByTimeAsync(0);
    expect(useAppUpdateStore.getState().explaining).toBe(true);
    answerUpdateExplanation(true);
    expect(await installing).toBe('launched');
    expect(useAppUpdateStore.getState().explaining).toBe(false);
    expect(startActivity.mock.calls.map(([action, params]) => [action, params?.data])).toEqual([
      ['android.settings.MANAGE_UNKNOWN_APP_SOURCES', 'package:dev.murphy.app'],
      [
        'android.intent.action.VIEW',
        'content://dev.murphy.app.FileSystemFileProvider/cache/updates/murphy-0.1.262.apk',
      ],
    ]);
  });

  it('« Pas maintenant » n’ouvre rien', async () => {
    await ready();
    canInstall.mockReturnValue(false);
    const installing = installAppUpdate();
    await jest.advanceTimersByTimeAsync(0);
    answerUpdateExplanation(false);
    expect(await installing).toBe('declined');
    expect(startActivity).not.toHaveBeenCalled();
  });

  it('sans pouvoir le savoir, explique une seule fois', async () => {
    await ready();
    canInstall.mockReturnValue(null);
    const first = installAppUpdate();
    await jest.advanceTimersByTimeAsync(0);
    answerUpdateExplanation(true);
    expect(await first).toBe('launched');
    startActivity.mockClear();
    expect(await installAppUpdate()).toBe('launched');
    expect(useAppUpdateStore.getState().explaining).toBe(false);
    expect(startActivity.mock.calls.map(([action]) => action)).toEqual([
      'android.intent.action.VIEW',
    ]);
  });

  it('dit l’échec quand l’APK n’est plus là, et vérifie de nouveau', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await ready();
    mockApks.clear();
    expect(await installAppUpdate()).toBe('none');
    expect(alert).toHaveBeenCalledWith(
      'Mise à jour',
      'Murphy n’a pas pu ouvrir l’installation de la nouvelle version.',
    );
    expect(startActivity).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(0);
    expect(mockDownloads).toHaveLength(2);
    alert.mockRestore();
  });
});
