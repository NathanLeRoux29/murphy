import { z } from 'zod';
import { readEach } from './readEach';
import { isVisibleText } from './text';

/**
 * The longest text of a reminder, in code points once trimmed: one short sentence, like a fact of
 * the memory card.
 */
export const MAX_REMINDER_TEXT_LENGTH = 120;

/** The longest label of a timer, in code points once trimmed. */
export const MAX_TIMER_LABEL_LENGTH = 120;

/**
 * The most reminders that may be active at once: enough for years of daily habits, few enough
 * that a runaway tool cannot fill the base.
 */
export const MAX_ACTIVE_REMINDERS = 200;

/** The most timers running at once. */
export const MAX_RUNNING_TIMERS = 20;

/** The shortest timer, one second: a minuteur of no duration is a mistake. */
export const MIN_TIMER_DURATION_MS = 1_000;

/** The longest timer, twenty-four hours: a timer is for the day, not for the week. */
export const MAX_TIMER_DURATION_MS = 24 * 60 * 60 * 1_000;

/**
 * A one-line text without any hidden character, the rule of the sources' titles and of the
 * memory's facts: a reader must see everything the text holds.
 */
export const reminderTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_REMINDER_TEXT_LENGTH)
  .refine(isVisibleText, { error: 'A line break or a hidden character in the text.' });

/**
 * A day of the week, as `Date.getDay()` numbers them in the reminder's time zone: `0` is Sunday,
 * `6` is Saturday.
 */
export const weekdaySchema = z.number().int().min(0).max(6);

/** The days of the week a weekly reminder rings on, each one at most once. */
export const reminderWeekdaysSchema = z
  .array(weekdaySchema)
  .min(1)
  .max(7)
  .refine((weekdays) => new Set(weekdays).size === weekdays.length, {
    error: 'The same day twice in the week.',
  });

/**
 * How a reminder repeats. `none` rings once; `daily` every day; `weekly` on the given days of the
 * week; `monthly` on the given day of the month, the last day of the month when it has none
 * (the 31st of February is the 28th or the 29th).
 */
export const reminderRepeatSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('daily') }),
  z.object({ kind: z.literal('weekly'), weekdays: reminderWeekdaysSchema }),
  z.object({ kind: z.literal('monthly'), monthDay: z.number().int().min(1).max(31) }),
]);

export const reminderStatusSchema = z.enum(['active', 'done', 'cancelled']);
export const timerStatusSchema = z.enum(['running', 'done', 'cancelled']);

/** An hour of the day, as `HH:mm` reads it: the hour of a series, or of a wall time. */
export const timeOfDaySchema = z
  .string()
  .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Heure du jour illisible.');

/**
 * A reminder. `dueAt` is the instant of its next ring, UTC with a `Z` suffix; the hour of the day
 * it rings at is read in `timeZone`, the server's at its creation. A reminder that repeats keeps
 * `dueAt` on its next occurrence — which a report or a catch-up moves away from `seriesTime`, the
 * hour of the day the series rings at, read in `timeZone`: the one an app programs the next
 * occurrences from.
 */
export const reminderSchema = z.object({
  id: z.uuid(),
  text: reminderTextSchema,
  dueAt: z.iso.datetime(),
  timeZone: z.string().min(1).max(64),
  repeat: reminderRepeatSchema,
  status: reminderStatusSchema,
  /** The last time « Fait » was asked, `null` when never done; a cancelled one keeps `null`. */
  doneAt: z.iso.datetime().nullable(),
  /** The hour of the day the series rings at, in `timeZone`, as `HH:mm` — `dueAt` drifts from it
   * after a report or an hour the change of clock removed, the series does not. */
  seriesTime: timeOfDaySchema,
});

/**
 * A minuteur. `label` says what it counts for, `null` when none was given; `endsAt` is the instant
 * it rings at. One whose `endsAt` has passed is read `done`.
 */
export const timerSchema = z.object({
  id: z.uuid(),
  label: z.string().nullable(),
  endsAt: z.iso.datetime(),
  status: timerStatusSchema,
});

/*
 * The routes of the reminders and of the timers, behind the access code like every other route:
 * - `GET /reminders`: `reminderListResponseSchema`, the next to ring first;
 * - `GET /reminders/past`: `reminderListResponseSchema`, the most recently due first, at most
 *   `PAST_REMINDERS_LIMIT`; with `?ids=` (`pastRemindersQuerySchema`), those of these ids alone,
 *   whatever their age: the cards of the conversations read where theirs stand (#527);
 * - `POST /reminders`: `createReminderRequestSchema`, answered with the reminder (`201`);
 * - `PATCH /reminders/:id`: `updateReminderRequestSchema`, answered with the reminder;
 * - `POST /reminders/:id/done` (`reminderDoneRequestSchema`, the occurrence acknowledged —
 *   required: without a body the route answers `400`),
 *   `POST /reminders/:id/snooze` (`snoozeReminderRequestSchema`, the occurrence put off —
 *   required like the « Fait »'s one) and `POST /reminders/:id/cancel`
 *   (no body for the last), answered with the reminder;
 * - `GET /timers`: `timerListResponseSchema`, the next to end first;
 * - `POST /timers`: `createTimerRequestSchema`, answered with the timer (`201`);
 * - `POST /timers/:id/cancel`: no body, answered with the timer.
 */

/** How many past reminders `GET /reminders/past` gives at most, the most recently due (#527). */
export const PAST_REMINDERS_LIMIT = 200;

/** How many ids `GET /reminders/past?ids=` reads at most: those of the cards of the app. */
export const MAX_PAST_REMINDER_IDS = 100;

/**
 * The query of `GET /reminders/past`: without `ids`, the most recent; with them (UUIDs separated by
 * commas), the past reminders of these ids alone.
 */
export const pastRemindersQuerySchema = z.object({
  ids: z
    .string()
    .transform((ids) => ids.split(','))
    .pipe(z.array(z.uuid()).min(1).max(MAX_PAST_REMINDER_IDS))
    .optional(),
});

/** The reminders a route answers with, read one by one: a damaged one is left out, the others kept. */
export const reminderListResponseSchema = z.object({ reminders: readEach(reminderSchema) });

/** The timers a route answers with, read one by one like the reminders. */
export const timerListResponseSchema = z.object({ timers: readEach(timerSchema) });

/**
 * A reminder created by the app: its text, the instant of its first ring, its repetition, and its
 * time zone only when the caller knows better than the server's own.
 */
export const createReminderRequestSchema = z.object({
  text: reminderTextSchema,
  dueAt: z.iso.datetime(),
  timeZone: z.string().min(1).max(64).optional(),
  repeat: reminderRepeatSchema.default({ kind: 'none' }),
});

/** A reminder modified by the app: any of its text, instant, time zone and repetition. */
export const updateReminderRequestSchema = z
  .object({
    text: reminderTextSchema.optional(),
    dueAt: z.iso.datetime().optional(),
    timeZone: z.string().min(1).max(64).optional(),
    repeat: reminderRepeatSchema.optional(),
  })
  .refine((change) => Object.keys(change).length > 0, { error: 'Nothing to change.' });

/** The two delays a reminder may be put off by: ten minutes or one hour, from the occurrence said
 * — the `dueAt` the app read when the reminder rang, required like the « Fait »'s one, so that a
 * reading between the ring and the report cannot move the report to the wrong day. */
export const snoozeReminderRequestSchema = z.object({
  minutes: z.union([z.literal(10), z.literal(60)]),
  dueAt: z.iso.datetime(),
});

/** The occurrence a « Fait » acknowledges — required: the `dueAt` the app read when the reminder
 * rang, so that a reading between the ring and the « Fait » cannot skip one. */
export const reminderDoneRequestSchema = z.object({ dueAt: z.iso.datetime() });

/** A timer launched by the app: how long it runs, and what it counts for, when said. */
export const createTimerRequestSchema = z.object({
  label: reminderTextSchema.nullish(),
  durationMs: z.number().int().min(MIN_TIMER_DURATION_MS).max(MAX_TIMER_DURATION_MS),
});

/**
 * What a card in the conversation shows of a reminder Murphy acted on: the fields the card
 * displays — the text, the date and hour (`dueAt`, read in `timeZone`) and the repetition. The
 * text may come from anywhere (the owner, or a phrase the model wrote): the app shows it as plain
 * text, never as markup nor as instructions, like every card does. What the model reads of the
 * same action (`reminderModelResultSchema`, beside the tool) holds the same fields under
 * `untrusted…` keys, a shape the app never sees.
 */
const reminderCardReminderSchema = z.object({
  id: z.uuid(),
  text: reminderTextSchema,
  dueAt: z.iso.datetime(),
  timeZone: z.string().min(1).max(64),
  repeat: reminderRepeatSchema,
  seriesTime: timeOfDaySchema,
});

/** What a card shows of a timer Murphy launched: its label, when it ends, how long it runs. */
const timerCardTimerSchema = z.object({
  id: z.uuid(),
  label: reminderTextSchema.nullable(),
  endsAt: z.iso.datetime(),
  durationMs: z.number().int().min(MIN_TIMER_DURATION_MS).max(MAX_TIMER_DURATION_MS),
});

/**
 * The card of an action of Murphy's reminders tool (`reminders`), what the app shows as a small
 * card in the conversation: the reminder, created or cancelled. The card is absent from a refusal
 * and from a listing: nothing to show then, the reply's text tells the rest.
 */
export const reminderToolResultSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('created'), reminder: reminderCardReminderSchema }),
  z.object({ action: z.literal('cancelled'), reminder: reminderCardReminderSchema }),
]);

/**
 * The card of an action of Murphy's timers tool (`timers`): the timer, launched with the length
 * of time it runs, or stopped — what it still shows of a stopped one is what it was, its label
 * and its end, the length of time it ran being gone with it.
 */
export const timerToolResultSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('launched'), timer: timerCardTimerSchema }),
  z.object({
    action: z.literal('cancelled'),
    timer: timerCardTimerSchema.pick({ id: true, label: true, endsAt: true }),
  }),
]);

export type ReminderRepeat = z.infer<typeof reminderRepeatSchema>;
export type ReminderStatus = z.infer<typeof reminderStatusSchema>;
export type Reminder = z.infer<typeof reminderSchema>;
export type TimerStatus = z.infer<typeof timerStatusSchema>;
export type Timer = z.infer<typeof timerSchema>;
export type CreateReminderRequest = z.infer<typeof createReminderRequestSchema>;
export type UpdateReminderRequest = z.infer<typeof updateReminderRequestSchema>;
export type SnoozeReminderRequest = z.infer<typeof snoozeReminderRequestSchema>;
export type ReminderDoneRequest = z.infer<typeof reminderDoneRequestSchema>;
export type CreateTimerRequest = z.infer<typeof createTimerRequestSchema>;
export type ReminderListResponse = z.infer<typeof reminderListResponseSchema>;
export type TimerListResponse = z.infer<typeof timerListResponseSchema>;
/** The card the app shows of an action on the reminders: a reminder, created or cancelled. */
export type ReminderToolResult = z.infer<typeof reminderToolResultSchema>;
/** The card the app shows of an action on the timers: a timer, launched or stopped. */
export type TimerToolResult = z.infer<typeof timerToolResultSchema>;
