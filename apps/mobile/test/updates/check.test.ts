import type { AppRelease } from '@murphy/shared';

import {
  APP_UPDATE_CATEGORY,
  APP_UPDATE_CHANNEL,
  APP_UPDATE_MARK,
  createUpdateCheck,
  hideBanner,
  readStoredUpdate,
  statusOfStored,
  type UpdateCheckDeps,
  type UpdateFiles,
  type UpdateStatus,
} from '../../src/updates/check';
import { fakeNotifications } from '../reminders/fakes';

const INSTALLED = 254;

function release(versionCode: number, sha = 'a'): AppRelease {
  return {
    version: `0.1.${String(versionCode)}`,
    versionCode,
    size: 38_000_000,
    sha256: sha.repeat(64),
  };
}

const NEXT = release(262);

/** A day at the hour given, on the phone's own clock. */
function at(hour: number, minute = 0): Date {
  return new Date(2026, 11, 24, hour, minute, 0, 0);
}

function memoryStorage(initial: string | null = null) {
  let value = initial;
  return {
    get: () => value,
    set: (next: string) => {
      value = next;
      return Promise.resolve();
    },
  };
}

/** The cache of the APKs, in memory: the APK downloaded is whole unless told otherwise. */
function fakeFiles() {
  const state = {
    /** The versionCodes of the APKs in the cache, and whether each is whole. */
    apks: new Map<number, boolean>(),
    downloads: [] as number[],
    /** What the next download does: write a whole APK, a broken one, or fail. */
    next: 'whole' as 'whole' | 'broken' | 'fail',
    progress: [] as number[],
  };
  const files: UpdateFiles = {
    isWhole: (wanted) => Promise.resolve(state.apks.get(wanted.versionCode) === true),
    download: (wanted, onProgress) => {
      state.downloads.push(wanted.versionCode);
      for (const written of state.progress) onProgress(written);
      if (state.next === 'fail') {
        state.apks.set(wanted.versionCode, false);
        return Promise.reject(new Error('coupure'));
      }
      state.apks.set(wanted.versionCode, state.next === 'whole');
      return Promise.resolve();
    },
    clear: (keep) => {
      for (const code of [...state.apks.keys()]) {
        if (code !== keep?.versionCode) state.apks.delete(code);
      }
    },
  };
  return { state, files };
}

function setup({
  latest = [NEXT] as (AppRelease | null | Error)[],
  now = at(10, 42),
  storage = memoryStorage(),
}: {
  latest?: (AppRelease | null | Error)[];
  now?: Date;
  storage?: ReturnType<typeof memoryStorage>;
} = {}) {
  const notifications = fakeNotifications();
  const { state, files } = fakeFiles();
  const statuses: UpdateStatus[] = [];
  const clock = { now, granted: true };
  const deps: UpdateCheckDeps = {
    installedVersionCode: INSTALLED,
    now: () => clock.now,
    latest: () => {
      const answer = latest.length > 1 ? latest.shift() : latest[0];
      if (answer instanceof Error) return Promise.reject(answer);
      return Promise.resolve(answer ?? null);
    },
    files,
    storage,
    canNotify: () => Promise.resolve(clock.granted),
    notifications,
    onStatus: (status) => statuses.push(status),
  };
  return { check: createUpdateCheck(deps), notifications, state, statuses, storage, clock };
}

describe('the check of a new version of the app', () => {
  it('is up to date when the server has no version, and says when it checked', async () => {
    const { check, statuses, storage, state } = setup({ latest: [null] });
    expect(await check()).toBe('up-to-date');
    expect(statuses.at(-1)).toEqual({ kind: 'up-to-date', checkedAt: at(10, 42).getTime() });
    expect(readStoredUpdate(storage).checkedAt).toBe(at(10, 42).getTime());
    expect(state.downloads).toEqual([]);
  });

  it.each([INSTALLED, INSTALLED - 1])(
    'downloads nothing when the version of the server is %i: not higher than the installed one',
    async (versionCode) => {
      const { check, state, notifications, statuses } = setup({ latest: [release(versionCode)] });
      expect(await check()).toBe('up-to-date');
      expect(state.downloads).toEqual([]);
      expect(notifications.scheduleCalls).toEqual([]);
      expect(statuses.at(-1)?.kind).toBe('up-to-date');
    },
  );

  it('downloads a higher version, shows its progress, then says it is ready', async () => {
    const { check, state, statuses, storage } = setup();
    state.progress = [17_000_000, 38_000_000];
    expect(await check()).toBe('ready');
    expect(state.downloads).toEqual([262]);
    expect(statuses).toEqual([
      { kind: 'downloading', release: NEXT, written: 0 },
      { kind: 'downloading', release: NEXT, written: 17_000_000 },
      { kind: 'downloading', release: NEXT, written: 38_000_000 },
      { kind: 'ready', release: NEXT },
    ]);
    expect(readStoredUpdate(storage).ready).toEqual(NEXT);
  });

  it('erases an APK whose fingerprint or size is wrong, and never offers it', async () => {
    const { check, state, statuses, storage, notifications } = setup();
    state.next = 'broken';
    expect(await check()).toBe('failed');
    expect(state.apks.size).toBe(0);
    expect(statuses.at(-1)).toEqual({ kind: 'failed', release: NEXT });
    expect(readStoredUpdate(storage).ready).toBeNull();
    expect(notifications.scheduleCalls).toEqual([]);
  });

  it('erases what a cut download left, and starts again from zero at the next check', async () => {
    const { check, state, statuses } = setup();
    state.next = 'fail';
    expect(await check()).toBe('failed');
    expect(state.apks.size).toBe(0);
    expect(statuses.at(-1)).toEqual({ kind: 'failed', release: NEXT });
    state.next = 'whole';
    expect(await check()).toBe('ready');
    expect(state.downloads).toEqual([262, 262]);
  });

  it('keeps an APK already whole: no second download for the same version', async () => {
    const { check, state } = setup();
    await check();
    await check();
    expect(state.downloads).toEqual([262]);
  });

  it('keeps one APK only: the previous version is erased when a newer one comes', async () => {
    const newer = release(263, 'b');
    const { check, state } = setup({ latest: [NEXT, newer] });
    await check();
    await check();
    expect(state.downloads).toEqual([262, 263]);
    expect([...state.apks.keys()]).toEqual([263]);
  });

  it('downloads again when the same version comes back with another fingerprint', async () => {
    const rebuilt = release(262, 'c');
    const { check, state, storage } = setup({ latest: [NEXT, rebuilt] });
    await check();
    state.apks.set(262, false);
    await check();
    expect(state.downloads).toEqual([262, 262]);
    expect(readStoredUpdate(storage).ready).toEqual(rebuilt);
  });

  it('notifies once per version, on its own channel, with its two buttons', async () => {
    const { check, notifications } = setup();
    await check();
    await check();
    expect(notifications.scheduleCalls).toEqual([
      {
        identifier: 'app-update-262',
        content: {
          title: 'Mise à jour de Murphy prête',
          body: 'Version 0.1.262. Appuie pour l’installer.',
          data: { murphy: APP_UPDATE_MARK, versionCode: 262 },
          categoryIdentifier: APP_UPDATE_CATEGORY,
        },
        trigger: { channelId: APP_UPDATE_CHANNEL },
      },
    ]);
    expect(notifications.channels.map(({ id }) => id)).toContain(APP_UPDATE_CHANNEL);
    expect(notifications.categories).toContainEqual({
      id: APP_UPDATE_CATEGORY,
      actions: [
        {
          identifier: 'install',
          buttonTitle: 'Installer',
          options: { opensAppToForeground: true },
        },
        {
          identifier: 'later',
          buttonTitle: 'Plus tard',
          options: { opensAppToForeground: false },
        },
      ],
    });
  });

  it('notifies the next version too', async () => {
    const { check, notifications } = setup({ latest: [NEXT, release(263, 'b')] });
    await check();
    await check();
    expect(notifications.scheduleCalls.map(({ identifier }) => identifier)).toEqual([
      'app-update-262',
      'app-update-263',
    ]);
  });

  it('is silent at night: the notification waits for the first check of the morning', async () => {
    const { check, notifications, clock, statuses } = setup({ now: at(23) });
    expect(await check()).toBe('ready');
    expect(statuses.at(-1)?.kind).toBe('ready');
    expect(notifications.scheduleCalls).toEqual([]);
    clock.now = at(8);
    await check();
    expect(notifications.scheduleCalls).toHaveLength(1);
  });

  it('notifies later when the phone does not let the app notify yet', async () => {
    const { check, notifications, clock } = setup();
    clock.granted = false;
    await check();
    expect(notifications.scheduleCalls).toEqual([]);
    clock.granted = true;
    await check();
    expect(notifications.scheduleCalls).toHaveLength(1);
  });

  it('out of reach: nothing changes, the version ready stays ready', async () => {
    const offline = new Error('injoignable');
    const { check, statuses, storage, state } = setup({ latest: [NEXT, offline] });
    await check();
    expect(await check()).toBe('offline');
    expect(statuses.at(-1)).toEqual({ kind: 'ready', release: NEXT });
    expect(readStoredUpdate(storage).ready).toEqual(NEXT);
    expect(state.apks.get(262)).toBe(true);
  });

  it('forgets the version ready when the server no longer offers one', async () => {
    const { check, storage, state, statuses } = setup({ latest: [NEXT, null] });
    await check();
    expect(await check()).toBe('up-to-date');
    expect(readStoredUpdate(storage).ready).toBeNull();
    expect(state.apks.size).toBe(0);
    expect(statuses.at(-1)?.kind).toBe('up-to-date');
  });

  it('erases the APK once the installed version caught up with it, even out of reach', async () => {
    const storage = memoryStorage(
      JSON.stringify({ ready: release(INSTALLED), notified: INSTALLED, hidden: null }),
    );
    const { check, state } = setup({ storage, latest: [new Error('injoignable')] });
    state.apks.set(INSTALLED, true);
    await check();
    expect(state.apks.size).toBe(0);
    expect(readStoredUpdate(storage).ready).toBeNull();
  });

  it('runs one check at a time: a second call gets the answer of the first', async () => {
    const { check, state } = setup();
    const [first, second] = await Promise.all([check(), check()]);
    expect(first).toBe('ready');
    expect(second).toBe('ready');
    expect(state.downloads).toEqual([262]);
  });
});

describe('the stored state of the updates', () => {
  it('reads anything unreadable as empty', () => {
    const empty = { ready: null, notified: null, hidden: null, checkedAt: null };
    expect(readStoredUpdate(memoryStorage())).toEqual(empty);
    expect(readStoredUpdate(memoryStorage('{'))).toEqual(empty);
    expect(readStoredUpdate(memoryStorage('[]'))).toEqual(empty);
    expect(
      readStoredUpdate(memoryStorage(JSON.stringify({ ready: { version: '../x' }, hidden: 'x' }))),
    ).toEqual(empty);
  });

  it('gives the status to show before any check of this launch', () => {
    const empty = { ready: null, notified: null, hidden: null, checkedAt: null };
    expect(statusOfStored(empty, INSTALLED)).toEqual({ kind: 'idle' });
    expect(statusOfStored({ ...empty, checkedAt: 5 }, INSTALLED)).toEqual({
      kind: 'up-to-date',
      checkedAt: 5,
    });
    expect(statusOfStored({ ...empty, ready: NEXT }, INSTALLED)).toEqual({
      kind: 'ready',
      release: NEXT,
    });
    // Installée entre-temps : plus rien à proposer.
    expect(statusOfStored({ ...empty, ready: release(INSTALLED) }, INSTALLED)).toEqual({
      kind: 'idle',
    });
  });

  it('hides the banner of one version, and keeps the rest', async () => {
    const storage = memoryStorage(JSON.stringify({ ready: NEXT, notified: 262, checkedAt: 7 }));
    await hideBanner(storage, 262);
    expect(readStoredUpdate(storage)).toEqual({
      ready: NEXT,
      notified: 262,
      hidden: 262,
      checkedAt: 7,
    });
  });
});
