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

  it('abandonne une action que le serveur refuse définitivement (rappel disparu)', async () => {
    const built = build();
    built.queue.value = queuedDone('2026-12-06T17:30:00.000Z');
    built.deps.reminders.doneReminder = () =>
      Promise.reject(
        new ApiError({
          kind: 'server',
          status: 404,
          code: 'not_found',
          message: 'Rappel introuvable.',
        }),
      );
    await syncReminders(built.deps);
    expect(JSON.parse(built.queue.get() ?? '[]')).toEqual([]);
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
