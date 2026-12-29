import {
  reminderListResponseSchema,
  reminderSchema,
  timerListResponseSchema,
  timerSchema,
  type CreateReminderRequest,
  type CreateTimerRequest,
  type Reminder,
  type Timer,
  type UpdateReminderRequest,
} from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';

/**
 * The client of the reminders' and timers' routes: the synchronisation of the notifications and
 * the Rappels screen (#282) use it. Same rules as the other clients (access code, no redirect,
 * timeout).
 */
export interface RemindersClient {
  /** The active reminders, the next to ring first; one the app cannot read is left out. */
  listReminders(): Promise<Reminder[]>;
  /** The done and cancelled reminders, the most recently due first. */
  /**
   * The reminders done or cancelled, the most recently due first (the last 200 of the server);
   * given `ids`, those of these ids alone, whatever their age: the cards' (#527). None for no id.
   */
  listPastReminders(ids?: readonly string[]): Promise<Reminder[]>;
  /**
   * Acknowledges one occurrence (« Fait »): `dueAt` is the occurrence the notification carried,
   * not the reminder's current one. The server answers the same twice (idempotent), so a queued
   * action may be replayed without risk.
   */
  doneReminder(id: string, dueAt: string): Promise<Reminder>;
  /** Puts one occurrence off, by ten minutes or one hour, from the occurrence the notification carried. */
  snoozeReminder(id: string, minutes: 10 | 60, dueAt: string): Promise<Reminder>;
  cancelReminder(id: string): Promise<Reminder>;
  /** Creates a reminder (the Rappels screen's « + »): the server answers with it, `201`. */
  createReminder(reminder: CreateReminderRequest): Promise<Reminder>;
  /** Changes the text, the instant or the repetition of an active reminder: only what changes. */
  updateReminder(id: string, change: UpdateReminderRequest): Promise<Reminder>;
  /** The running timers and the ones done for less than an hour, the next to end first. */
  listTimers(): Promise<Timer[]>;
  /** Launches a timer (« Lancer 5 min » of the cooking mode, #588): the server answers with it, `201`. */
  createTimer(timer: CreateTimerRequest): Promise<Timer>;
  /** Stops a running timer (« Arrêter » of the notification). Idempotent like the reminder's routes. */
  cancelTimer(id: string): Promise<Timer>;
}

/** `/reminders/:id/:action`, with the id encoded: it is appended to the server address as is. */
function reminderActionPath(id: string, action: 'done' | 'snooze' | 'cancel'): string {
  return `/reminders/${encodeURIComponent(id)}/${action}`;
}

export function createRemindersClient(deps: ApiClientDeps): RemindersClient {
  const request = createRequester(deps);

  return {
    async listReminders() {
      const data = await request({
        method: 'GET',
        path: '/reminders',
        status: 200,
        conversationRoute: false,
      });
      return validate(reminderListResponseSchema, data).reminders;
    },
    async listPastReminders(ids) {
      if (ids?.length === 0) return [];
      const data = await request({
        method: 'GET',
        path:
          ids === undefined
            ? '/reminders/past'
            : `/reminders/past?ids=${encodeURIComponent(ids.join(','))}`,
        status: 200,
        conversationRoute: false,
      });
      return validate(reminderListResponseSchema, data).reminders;
    },
    async doneReminder(id, dueAt) {
      const data = await request({
        method: 'POST',
        path: reminderActionPath(id, 'done'),
        body: { dueAt },
        status: 200,
        conversationRoute: false,
      });
      return validate(reminderSchema, data);
    },
    async snoozeReminder(id, minutes, dueAt) {
      const data = await request({
        method: 'POST',
        path: reminderActionPath(id, 'snooze'),
        body: { minutes, dueAt },
        status: 200,
        conversationRoute: false,
      });
      return validate(reminderSchema, data);
    },
    async cancelReminder(id) {
      const data = await request({
        method: 'POST',
        path: reminderActionPath(id, 'cancel'),
        status: 200,
        conversationRoute: false,
      });
      return validate(reminderSchema, data);
    },
    async createReminder(reminder) {
      const data = await request({
        method: 'POST',
        path: '/reminders',
        body: reminder,
        status: 201,
        conversationRoute: false,
      });
      return validate(reminderSchema, data);
    },
    async updateReminder(id, change) {
      const data = await request({
        method: 'PATCH',
        path: `/reminders/${encodeURIComponent(id)}`,
        body: change,
        status: 200,
        conversationRoute: false,
      });
      return validate(reminderSchema, data);
    },
    async listTimers() {
      const data = await request({
        method: 'GET',
        path: '/timers',
        status: 200,
        conversationRoute: false,
      });
      return validate(timerListResponseSchema, data).timers;
    },
    async createTimer(timer) {
      const data = await request({
        method: 'POST',
        path: '/timers',
        body: timer,
        status: 201,
        conversationRoute: false,
      });
      return validate(timerSchema, data);
    },
    async cancelTimer(id) {
      const data = await request({
        method: 'POST',
        path: `/timers/${encodeURIComponent(id)}/cancel`,
        status: 200,
        conversationRoute: false,
      });
      return validate(timerSchema, data);
    },
  };
}
