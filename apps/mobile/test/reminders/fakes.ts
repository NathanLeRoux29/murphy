import type { Reminder, Timer } from '@murphy/shared';

import type { RemindersClient } from '../../src/api/reminders';
import type { QueueStorage } from '../../src/reminders/queue';
import type { NotificationsModule } from '../../src/reminders/notifier';

/** Les faux partagés des tests des rappels : ce que l'appli demande est enregistré, rien de plus. */

/** Un faux module de notifications, avec ce qui a été demandé lisible. */
export interface FakeNotifications extends NotificationsModule {
  channels: { id: string; channel: unknown }[];
  readonly categories: { id: string; actions: unknown[] }[];
  readonly scheduled: { identifier: string; data: unknown }[];
  readonly scheduleCalls: { identifier?: string | undefined; content: unknown; trigger: unknown }[];
  readonly cancelled: string[];
  readonly deletedChannels: string[];
}

export function fakeNotifications(): FakeNotifications {
  let nextId = 1;
  const fake: FakeNotifications = {
    channels: [],
    categories: [],
    scheduled: [],
    scheduleCalls: [],
    cancelled: [],
    deletedChannels: [],
    setNotificationChannelAsync(id, channel) {
      fake.channels.push({ id, channel });
      return Promise.resolve(null);
    },
    setNotificationCategoryAsync(id, actions) {
      fake.categories.push({ id, actions });
      return Promise.resolve(null);
    },
    scheduleNotificationAsync(request) {
      fake.scheduleCalls.push({
        identifier: request.identifier,
        content: request.content,
        trigger: request.trigger,
      });
      const id = `scheduled-${String(nextId)}`;
      nextId += 1;
      fake.scheduled.push({ identifier: id, data: request.content.data });
      return Promise.resolve(id);
    },
    cancelScheduledNotificationAsync(id) {
      fake.cancelled.push(id);
      return Promise.resolve();
    },
    deleteNotificationChannelAsync(id) {
      fake.deletedChannels.push(id);
      fake.channels = fake.channels.filter((one) => one.id !== id);
      return Promise.resolve();
    },
    getAllScheduledNotificationsAsync() {
      return Promise.resolve(
        fake.scheduled.map((one) => ({
          identifier: one.identifier,
          // La forme du vrai module : `{ identifier, content, trigger }`, sans `request` autour.
          content: { data: one.data },
          trigger: null,
        })),
      );
    },
  };
  return fake;
}

/** Un faux client des rappels : appels enregistrés, réponses simples. */
export interface FakeReminders extends RemindersClient {
  readonly calls: { method: string; path: string; body: unknown }[];
}

const REMINDER: Reminder = {
  id: '11111111-1111-4111-8111-111111111111',
  text: 'Appeler le garage',
  dueAt: '2026-12-07T17:30:00.000Z',
  timeZone: 'Europe/Paris',
  repeat: { kind: 'none' },
  status: 'active',
  doneAt: null,
  seriesTime: '18:30',
};

export { REMINDER as sampleReminder };

const TIMER: Timer = {
  id: '22222222-2222-4222-8222-222222222222',
  label: 'Pâtes',
  endsAt: '2026-12-07T18:12:00.000Z',
  status: 'running',
};

export { TIMER as sampleTimer };

export function fakeReminders(): FakeReminders {
  const calls: FakeReminders['calls'] = [];
  const fake: FakeReminders = {
    calls,
    listReminders() {
      calls.push({ method: 'GET', path: '/reminders', body: null });
      return Promise.resolve([REMINDER]);
    },
    listPastReminders() {
      return Promise.resolve([]);
    },
    doneReminder(id, dueAt) {
      calls.push({ method: 'POST', path: `/reminders/${id}/done`, body: { dueAt } });
      return Promise.resolve(REMINDER);
    },
    snoozeReminder(id, minutes, dueAt) {
      calls.push({ method: 'POST', path: `/reminders/${id}/snooze`, body: { minutes, dueAt } });
      return Promise.resolve(REMINDER);
    },
    cancelReminder(id) {
      calls.push({ method: 'POST', path: `/reminders/${id}/cancel`, body: null });
      return Promise.resolve(REMINDER);
    },
    createReminder(reminder) {
      calls.push({ method: 'POST', path: '/reminders', body: reminder });
      return Promise.resolve(REMINDER);
    },
    updateReminder(id, change) {
      calls.push({ method: 'PATCH', path: `/reminders/${id}`, body: change });
      return Promise.resolve(REMINDER);
    },
    listTimers() {
      calls.push({ method: 'GET', path: '/timers', body: null });
      return Promise.resolve([]);
    },
    createTimer(timer) {
      calls.push({ method: 'POST', path: '/timers', body: timer });
      return Promise.resolve(TIMER);
    },
    cancelTimer(id) {
      calls.push({ method: 'POST', path: `/timers/${id}/cancel`, body: null });
      return Promise.resolve({ ...TIMER, status: 'cancelled' });
    },
  };
  return fake;
}

/** Un stockage en mémoire, pour la file et les marques. */
export interface MemoryStorage {
  value: string | null;
}

export function memoryStorage(): QueueStorage & MemoryStorage {
  const box: MemoryStorage = { value: null };
  return {
    get value() {
      return box.value;
    },
    set value(value: string | null) {
      box.value = value;
    },
    get: () => box.value,
    set: (value) => {
      box.value = value;
      return Promise.resolve();
    },
  };
}
