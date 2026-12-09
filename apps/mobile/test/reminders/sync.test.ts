import { ApiError } from '../../src/api/errors';
import { syncReminders, type SyncDeps } from '../../src/reminders/sync';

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
    onPermission: (state) => {
      seen.push(state);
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
    expect(built.seen).toEqual(['granted']);
  });

  it('est demandée quand rien n’a encore été répondu et qu’un rappel attend', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
      },
    });
    await syncReminders(built.deps);
    // Une première lecture indéterminée, puis la réponse de la demande.
    expect(built.seen).toEqual(['unknown', 'granted']);
    expect(built.marks.value).toContain('true');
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
    expect(built.seen).toEqual(['unknown']);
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
    expect(built.seen).toEqual(['denied']);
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
    expect(built.seen).toEqual(['unknown']);
  });
});
