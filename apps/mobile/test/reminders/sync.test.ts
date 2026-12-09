import { ApiError } from '../../src/api/errors';
import { act } from '../../src/reminders/respond';
import {
  askReminderPermissions,
  createReminderSync,
  syncReminders,
  type SyncDeps,
} from '../../src/reminders/sync';

import {
  fakeNotifications,
  fakeReminders,
  memoryStorage,
  sampleReminder,
  type FakeReminders,
  type MemoryStorage,
} from './fakes';
import type { QueueStorage } from '../../src/reminders/queue';

const REMINDER_ID = sampleReminder.id;
const NOW = Date.parse('2026-12-07T10:00:00.000Z');

interface Built {
  scheduleCalls: { content: unknown; trigger: unknown }[];
  calls: { method: string; path: string; body: unknown }[];
  queue: QueueStorage & MemoryStorage;
  marks: QueueStorage & MemoryStorage;
  seen: string[];
  deps: SyncDeps;
}

function build(overrides: Partial<SyncDeps> = {}): Built {
  const notifications = fakeNotifications();
  const reminders = fakeReminders();
  const queue = memoryStorage();
  const marks = memoryStorage();
  const seen: string[] = [];
  const deps: SyncDeps = {
    reminders,
    notifications,
    queueStorage: queue,
    markStorage: marks,
    permissions: {
      getPermissionsAsync: () =>
        Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
      requestPermissionsAsync: () => {
        seen.push('request');
        return Promise.resolve({ granted: true, status: 'granted', canAskAgain: true });
      },
    },
    now: () => NOW,
    isForeground: () => true,
    explain: () => {
      seen.push('explain');
      return Promise.resolve(true);
    },
    onPermission: (state, canAskAgain) => {
      seen.push(`${state}${canAskAgain ? '/redemandable' : ''}`);
    },
    onExactAlarm: (state) => {
      seen.push(`alarme:${state}`);
    },
    ...overrides,
  };
  return {
    scheduleCalls: notifications.scheduleCalls,
    calls: reminders.calls,
    queue,
    marks,
    seen,
    deps,
  };
}

function queuedDone(dueAt: string): string {
  return JSON.stringify([{ kind: 'reminder-done', reminderId: REMINDER_ID, dueAt }]);
}

describe('la synchronisation', () => {
  it('rejoue la file d’abord, puis lit le serveur et programme le rappel', async () => {
    const built = build();
    built.queue.value = queuedDone('2026-12-06T17:30:00.000Z');
    await syncReminders(built.deps);
    expect(built.calls[0]).toEqual({
      method: 'POST',
      path: `/reminders/${REMINDER_ID}/done`,
      body: { dueAt: '2026-12-06T17:30:00.000Z' },
    });
    // La file est vidée après le succès, et le rappel lu (la réponse du faux) est programmé.
    expect(JSON.parse(built.queue.get() ?? '[]')).toEqual([]);
    expect(built.scheduleCalls).toHaveLength(1);
  });

  it('garde en file une action que le serveur n’a pas pu prendre (hors ligne)', async () => {
    const built = build();
    built.queue.value = queuedDone('2026-12-06T17:30:00.000Z');
    built.deps.reminders.doneReminder = () => Promise.reject(new ApiError({ kind: 'offline' }));
    await syncReminders(built.deps);
    expect(JSON.parse(built.queue.get() ?? '[]')).toEqual([
      { kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: '2026-12-06T17:30:00.000Z' },
    ]);
  });

  it.each([
    [
      'rappel disparu (404)',
      new ApiError({
        kind: 'server',
        status: 404,
        code: 'not_found',
        message: 'Rappel introuvable.',
      }),
      [],
    ],
    [
      'demande invalide (400)',
      new ApiError({
        kind: 'server',
        status: 400,
        code: 'invalid_request',
        message: 'Occurrence passée.',
      }),
      [],
    ],
    [
      'conflit (409)',
      new ApiError({
        kind: 'server',
        status: 409,
        code: 'conflict',
        message: 'Conflit.',
      }),
      [],
    ],
  ])(
    'abandonne une action que le serveur refuse définitivement : %s',
    async (_nom, erreur, reste) => {
      const built = build();
      built.queue.value = queuedDone('2026-12-06T17:30:00.000Z');
      built.deps.reminders.doneReminder = () => Promise.reject(erreur);
      await syncReminders(built.deps);
      expect(JSON.parse(built.queue.get() ?? '[]')).toEqual(reste);
    },
  );

  it.each([
    ['code d’accès refusé (401)', new ApiError({ kind: 'unauthorized' })],
    [
      'trop de demandes (429)',
      new ApiError({
        kind: 'server',
        status: 429,
        code: 'rate_limited',
        message: 'Trop de demandes.',
      }),
    ],
    [
      'panne du serveur (500)',
      new ApiError({
        kind: 'server',
        status: 500,
        code: 'internal',
        message: 'Panne.',
      }),
    ],
    ['réponse illisible', new ApiError({ kind: 'invalid-response' })],
    ['serveur injoignable', new ApiError({ kind: 'offline' })],
  ])(
    'garde une action que le serveur n’a pas pu prendre, même définitivement : %s',
    async (_nom, erreur) => {
      const built = build();
      built.queue.value = queuedDone('2026-12-06T17:30:00.000Z');
      built.deps.reminders.doneReminder = () => Promise.reject(erreur);
      await syncReminders(built.deps);
      expect(JSON.parse(built.queue.get() ?? '[]')).toEqual([
        { kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: '2026-12-06T17:30:00.000Z' },
      ]);
    },
  );

  it('plafonne la file à 50 actions : les plus anciennes partent les premières', async () => {
    const built = build();
    built.deps.reminders.doneReminder = () => Promise.reject(new ApiError({ kind: 'offline' }));
    const occurrences = Array.from({ length: 51 }, (_, index) =>
      new Date(
        Date.parse(
          `2026-12-0${String(1 + Math.floor(index / 9))}T${String(index % 9).padStart(2, '0')}:00:00.000Z`,
        ),
      ).toISOString(),
    );
    built.queue.value = JSON.stringify(
      occurrences.map((dueAt) => ({ kind: 'reminder-done', reminderId: REMINDER_ID, dueAt })),
    );
    await syncReminders(built.deps);
    const restée = JSON.parse(built.queue.get() ?? '[]') as { dueAt: string }[];
    expect(restée).toHaveLength(50);
    // La plus ancienne (la première de la file) est la première retirée.
    expect(restée[0]?.dueAt).toBe(occurrences[1]);
    expect(restée[49]?.dueAt).toBe(occurrences[50]);
  });

  it('n’applique rien quand le serveur est injoignable, sans lever', async () => {
    const built = build();
    built.deps.reminders.listReminders = () => Promise.reject(new ApiError({ kind: 'offline' }));
    await expect(syncReminders(built.deps)).resolves.toBeUndefined();
    expect(built.scheduleCalls).toEqual([]);
  });
});

describe('l’autorisation des notifications', () => {
  it('est dite accordée à qui suit l’état', async () => {
    const built = build();
    await syncReminders(built.deps);
    expect(built.seen).toEqual(['granted/redemandable', 'alarme:unknown']);
  });

  it('est demandée quand rien n’a encore été répondu et qu’un rappel attend', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () => {
          built.seen.push('request');
          return Promise.resolve({ granted: true, status: 'granted', canAskAgain: true });
        },
      },
    });
    await syncReminders(built.deps);
    // La phrase d'explication d'abord, puis la boîte du système, puis la marque.
    expect(built.seen).toEqual([
      'unknown/redemandable',
      'explain',
      'request',
      'granted/redemandable',
      'alarme:unknown',
    ]);
    expect(built.marks.value).toContain('true');
  });

  it('la marque « déjà demandé » ne se pose qu’après la réponse', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () => {
          built.seen.push('request');
          // Lu au moment de la demande : la marque ne doit pas encore être posée.
          built.seen.push(
            `marque-pendant-la-demande:${built.marks.get() === null ? 'absente' : 'posée'}`,
          );
          return Promise.resolve({ granted: true, status: 'granted', canAskAgain: true });
        },
      },
    });
    await syncReminders(built.deps);
    expect(built.seen).toContain('marque-pendant-la-demande:absente');
    expect(built.marks.value).toContain('true');
  });

  it('l’appli dit sa phrase avant la boîte du système, et n’y va pas si l’utilisateur décline', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
      },
      explain: () => {
        built.seen.push('explain');
        return Promise.resolve(false);
      },
    });
    await syncReminders(built.deps);
    expect(built.seen).toEqual(['unknown/redemandable', 'explain', 'alarme:unknown']);
    expect(built.seen).not.toContain('request');
  });

  it('n’est plus demandée une fois la marque posée', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
      },
    });
    built.marks.value = 'true';
    await syncReminders(built.deps);
    expect(built.seen).toEqual(['unknown/redemandable', 'alarme:unknown']);
  });

  it('un refus définitif n’est plus demandé et est dit à qui suit l’état', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'denied', canAskAgain: false }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'denied', canAskAgain: false }),
      },
    });
    await syncReminders(built.deps);
    expect(built.seen).toEqual(['denied', 'alarme:unknown']);
  });

  it('un refus provisoire passe à « denied » dès la réponse du système, même redemandable', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'denied', canAskAgain: true }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'denied', canAskAgain: true }),
      },
    });
    await syncReminders(built.deps);
    expect(built.seen).toContain('denied/redemandable');
  });

  it('n’est pas demandée quand rien ne sonne : aucun rappel, aucun minuteur', async () => {
    const quiet: FakeReminders = fakeReminders();
    quiet.listReminders = () => Promise.resolve([]);
    const built = build({
      reminders: quiet,
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
      },
    });
    await syncReminders(built.deps);
    // L'état est lu, mais rien n'est demandé : aucun rappel ne l'exige encore.
    expect(built.seen).toEqual(['unknown/redemandable', 'alarme:unknown']);
  });

  it('n’est jamais demandée depuis une synchronisation en arrière-plan', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
      },
      isForeground: () => false,
    });
    await syncReminders(built.deps);
    expect(built.seen).toEqual(['unknown/redemandable', 'alarme:unknown']);
    expect(built.seen).not.toContain('request');
  });
});

describe('la demande explicite, depuis la page Rappels', () => {
  it('redemande sans tenir compte de la marque, au premier plan', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'denied', canAskAgain: true }),
        requestPermissionsAsync: () => {
          built.seen.push('request');
          return Promise.resolve({ granted: true, status: 'granted', canAskAgain: true });
        },
      },
    });
    built.marks.value = 'true';
    await askReminderPermissions(built.deps, { explicit: true });
    expect(built.seen).toContain('request');
    expect(built.seen).toContain('granted/redemandable');
  });

  it('ne redemande pas quand le système ne le permet plus', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'denied', canAskAgain: false }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'denied', canAskAgain: false }),
      },
    });
    await askReminderPermissions(built.deps, { explicit: true });
    expect(built.seen).toEqual(['denied', 'alarme:unknown']);
  });
});

describe('l’autorisation des alarmes exactes, Android', () => {
  /** Des notifications à demander, et un module des alarmes exactes qui répond ce qu'on lui donne. */
  function undetermined(
    seen: string[],
    exactAlarm: { granted: boolean; canAskAgain: boolean },
  ): Partial<SyncDeps> {
    return {
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () => {
          seen.push('request');
          return Promise.resolve({ granted: true, status: 'granted', canAskAgain: true });
        },
      },
      exactAlarm: {
        getPermissionsAsync: () =>
          Promise.resolve({
            granted: exactAlarm.granted,
            status: 'denied',
            canAskAgain: exactAlarm.canAskAgain,
          }),
        requestPermissionsAsync: () =>
          Promise.resolve({
            granted: exactAlarm.granted,
            status: 'denied',
            canAskAgain: exactAlarm.canAskAgain,
          }),
      },
    };
  }

  it('est demandée après la réponse des notifications, et le refus n’empêche pas de programmer', async () => {
    const built = build();
    const deps = { ...undetermined(built.seen, { granted: false, canAskAgain: true }) };
    await syncReminders({ ...built.deps, ...deps });
    expect(built.seen).toEqual([
      'unknown/redemandable',
      'explain',
      'request',
      'granted/redemandable',
      'alarme:refused',
    ]);
    // Le rappel est programmé malgré le refus : les horaires seront approximatifs.
    expect(built.scheduleCalls).toHaveLength(1);
  });

  it('accordée sans demande quand Android l’accorde d’emblée', async () => {
    const built = build();
    const deps = undetermined(built.seen, { granted: false, canAskAgain: true });
    await syncReminders({
      ...built.deps,
      ...deps,
      exactAlarm: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
      },
    });
    expect(built.seen).toEqual([
      'unknown/redemandable',
      'explain',
      'request',
      'granted/redemandable',
      'alarme:granted',
    ]);
  });

  it('ne peut plus être demandée : dite refusée, jamais rouverte par une synchronisation', async () => {
    const built = build();
    const deps = undetermined(built.seen, { granted: false, canAskAgain: false });
    await syncReminders({ ...built.deps, ...deps });
    expect(built.seen).toEqual([
      'unknown/redemandable',
      'explain',
      'request',
      'granted/redemandable',
      'alarme:refused',
    ]);
    await syncReminders({ ...built.deps, ...deps });
    // La seconde synchronisation lit l'état sans rien rouvrir : la marque est posée, et
    // l'alarme exacte ne peut plus être demandée.
    expect(built.seen).toEqual([
      'unknown/redemandable',
      'explain',
      'request',
      'granted/redemandable',
      'alarme:refused',
      'unknown/redemandable',
      'alarme:refused',
    ]);
  });
});

describe('les synchronisations concurrentes', () => {
  function runnerWithGatedReads() {
    const built = build();
    let active = 0;
    let maxActive = 0;
    let reads = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    built.deps.reminders.listReminders = () => {
      reads += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      return gate.then(() => {
        active -= 1;
        return [sampleReminder];
      });
    };
    return {
      built,
      runner: createReminderSync(built.deps),
      maxActiveOf: () => maxActive,
      release,
      readsOf: () => reads,
    };
  }

  it('ne tournent jamais en même temps : une demande pendant une course n’en relance qu’une seule, après', async () => {
    const { runner, release, maxActiveOf, readsOf } = runnerWithGatedReads();
    const first = runner.sync();
    const second = runner.sync();
    const third = runner.sync();
    release();
    await Promise.all([first, second, third]);
    // Trois demandes, deux lectures : la première course, puis une seule relance. Jamais deux
    // synchronisations en même temps.
    expect(readsOf()).toBe(2);
    expect(maxActiveOf()).toBe(1);
  });

  it('ne programment rien en double : la relance retrouve la notification déjà en place', async () => {
    const built = build();
    const runner = createReminderSync(built.deps);
    await Promise.all([runner.sync(), runner.sync()]);
    // Une seule notification pour l'occurrence, malgré les deux synchronisations.
    expect(built.scheduleCalls).toHaveLength(1);
  });

  it('une action pressée pendant un rejeu reste dans la file', async () => {
    const built = build();
    built.queue.value = queuedDone('2026-12-06T17:30:00.000Z');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Le rejeu de la file est suspendu sur le serveur : l'action pressée arrive pendant.
    built.deps.reminders.doneReminder = () =>
      gate.then(() => Promise.reject(new ApiError({ kind: 'offline' })));
    const runner = createReminderSync(built.deps);
    const sync = runner.sync();
    const pressed = runner.locked(() =>
      act(
        {
          kind: 'reminder-snooze',
          reminderId: REMINDER_ID,
          minutes: 10,
          dueAt: '2026-12-08T17:30:00.000Z',
        },
        { queueStorage: built.queue, send: () => Promise.resolve(false) },
      ),
    );
    release();
    await Promise.all([sync, pressed]);
    expect(JSON.parse(built.queue.get() ?? '[]')).toEqual([
      { kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: '2026-12-06T17:30:00.000Z' },
      {
        kind: 'reminder-snooze',
        reminderId: REMINDER_ID,
        minutes: 10,
        dueAt: '2026-12-08T17:30:00.000Z',
      },
    ]);
  });
});
