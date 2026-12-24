import {
  createReminderRequestSchema,
  createTimerRequestSchema,
  MAX_REMINDER_TEXT_LENGTH,
  pastRemindersQuerySchema,
  reminderDoneRequestSchema,
  snoozeReminderRequestSchema,
  updateReminderRequestSchema,
  type Reminder,
  type ReminderListResponse,
  type Timer,
  type TimerListResponse,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import { ReminderError } from '../db/reminders.js';
import { AppError, conflict, invalidRequest, notFound } from '../errors.js';
import { serverTimeZone } from '../tools/date.js';
import { parseId } from './params.js';

interface ReminderRoutesOptions {
  db: Db;
}

const INVALID_REMINDER_ID = 'Identifiant de rappel invalide.';
const INVALID_TIMER_ID = 'Identifiant de minuteur invalide.';
const INVALID_BODY = 'Requête invalide.';
const INVALID_REMINDER_BODY = `Le rappel demande un texte d’une ligne (1 à ${String(MAX_REMINDER_TEXT_LENGTH)} caractères), une date en UTC et une répétition valides.`;
const INVALID_REMINDER_CHANGE = `La modification demande un texte d’une ligne (1 à ${String(MAX_REMINDER_TEXT_LENGTH)} caractères), une date en UTC, un fuseau ou une répétition valides.`;
const INVALID_DONE_BODY =
  'Le « Fait » précise l’occurrence acquittée : { "dueAt": "2026-12-14T08:00:00.000Z" }.';
const INVALID_SNOOZE_BODY =
  'Le report demande dix minutes ou une heure, avec l’occurrence reportée : { "minutes": 10, "dueAt": "2026-12-14T08:00:00.000Z" }.';

/** A refusal of the reminders or the timers as the HTTP error the app shows. */
function httpError(error: ReminderError): AppError {
  switch (error.reason) {
    case 'invalid':
    case 'invalid_zone':
      return invalidRequest(error.message);
    case 'not_found':
      return notFound(error.message);
    case 'full':
    case 'conflict':
      return conflict(error.message);
  }
}

/** Runs a write of the reminders or the timers, its refusal turned into the HTTP error. */
function write<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof ReminderError) throw httpError(error);
    throw error;
  }
}

/** The instant of an ISO datetime the schema accepted, in milliseconds. */
function instantOf(dueAt: string): number {
  const instant = Date.parse(dueAt);
  if (Number.isNaN(instant)) throw invalidRequest(INVALID_BODY);
  return instant;
}

export const reminderRoutes: FastifyPluginCallback<ReminderRoutesOptions> = (app, { db }, done) => {
  app.get('/reminders', (): ReminderListResponse => ({ reminders: db.reminders.list() }));

  app.get('/reminders/past', (request): ReminderListResponse => {
    const query = pastRemindersQuerySchema.safeParse(request.query);
    if (!query.success) throw invalidRequest(INVALID_BODY);
    const { ids } = query.data;
    return { reminders: db.reminders.listPast(ids === undefined ? {} : { ids }) };
  });

  app.post('/reminders', (request, reply): Reminder => {
    const parsed = createReminderRequestSchema.safeParse(request.body);
    if (!parsed.success) throw invalidRequest(INVALID_REMINDER_BODY);
    const reminder = write(() =>
      db.reminders.create({
        text: parsed.data.text,
        dueAt: instantOf(parsed.data.dueAt),
        // The hour of the day is read in the server's time zone, unless the caller knows better.
        timeZone: parsed.data.timeZone ?? serverTimeZone(),
        repeat: parsed.data.repeat,
      }),
    );
    void reply.code(201);
    return reminder;
  });

  app.patch('/reminders/:id', (request): Reminder => {
    const id = parseId(request.params, INVALID_REMINDER_ID);
    const parsed = updateReminderRequestSchema.safeParse(request.body);
    if (!parsed.success) throw invalidRequest(INVALID_REMINDER_CHANGE);
    return write(() =>
      db.reminders.update(id, {
        ...(parsed.data.text === undefined ? {} : { text: parsed.data.text }),
        ...(parsed.data.dueAt === undefined ? {} : { dueAt: instantOf(parsed.data.dueAt) }),
        ...(parsed.data.timeZone === undefined ? {} : { timeZone: parsed.data.timeZone }),
        ...(parsed.data.repeat === undefined ? {} : { repeat: parsed.data.repeat }),
      }),
    );
  });

  app.post('/reminders/:id/done', (request): Reminder => {
    const id = parseId(request.params, INVALID_REMINDER_ID);
    // The occurrence acknowledged, the dueAt the app read when the reminder rang — required: a
    // reading that moved the reminder on between the ring and the « Fait » would skip one.
    const parsed = reminderDoneRequestSchema.safeParse(request.body);
    if (!parsed.success) throw invalidRequest(INVALID_DONE_BODY);
    return write(() => db.reminders.markDone(id, instantOf(parsed.data.dueAt)));
  });

  app.post('/reminders/:id/snooze', (request): Reminder => {
    const id = parseId(request.params, INVALID_REMINDER_ID);
    // The occurrence put off, the dueAt the app read when the reminder rang — required: a
    // reading that moved the reminder on between the ring and the report would lose the day.
    const parsed = snoozeReminderRequestSchema.safeParse(request.body);
    if (!parsed.success) throw invalidRequest(INVALID_SNOOZE_BODY);
    return write(() => db.reminders.snooze(id, parsed.data.minutes, instantOf(parsed.data.dueAt)));
  });

  app.post('/reminders/:id/cancel', (request): Reminder => {
    const id = parseId(request.params, INVALID_REMINDER_ID);
    return write(() => db.reminders.cancel(id));
  });

  app.get('/timers', (): TimerListResponse => ({ timers: db.timers.list() }));

  app.post('/timers', (request, reply): Timer => {
    const parsed = createTimerRequestSchema.safeParse(request.body);
    if (!parsed.success) throw invalidRequest(INVALID_BODY);
    const timer = write(() =>
      db.timers.create({ label: parsed.data.label ?? null, durationMs: parsed.data.durationMs }),
    );
    void reply.code(201);
    return timer;
  });

  app.post('/timers/:id/cancel', (request): Timer => {
    const id = parseId(request.params, INVALID_TIMER_ID);
    return write(() => db.timers.cancel(id));
  });

  done();
};
