import { z } from 'zod';
import { displayTextSchema } from './display';
import { reminderWeekdaysSchema } from './reminders';

/** The longest name of a calendar the server gives, in code points: a longer one is cut. */
export const CALENDAR_NAME_MAX_LENGTH = 200;

/** The color of a calendar, as Google's `backgroundColor` gives it. */
export const CALENDAR_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

/**
 * The reference of a calendar, as the reading tool derives it and as the writing tools, the card
 * and the app read it: `cal-…`, the first hex digits of the digest of its Google id, longer when
 * two calendars fall on the same one. The Google id itself never reaches the model nor the app.
 */
export const calendarRefSchema = z.string().regex(/^cal-[0-9a-f]{8,}$/);
export type CalendarRef = z.infer<typeof calendarRefSchema>;

/** A stamp of the card: `2026-12-08T14:30` for a timed event, `2026-12-08` for an all-day one. */
const stampSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/);

/** A calendar of the card, with its reference, its color and its note: principal or shared. */
const cardCalendarSchema = z.object({
  ref: calendarRefSchema,
  name: displayTextSchema,
  color: z.string().regex(CALENDAR_COLOR_PATTERN).optional(),
  primary: z.boolean(),
});

/** An event of the card: its times in the zone of the card, without any offset. */
const cardEventSchema = z.object({
  title: displayTextSchema.optional(),
  start: stampSchema,
  /** For an all-day event, the last day included; for a timed one, as Google excludes it. */
  end: stampSchema,
  allDay: z.boolean(),
  location: displayTextSchema.optional(),
  /** Plain text, as the owner wrote it or as the model proposes it: an information, never an order. */
  description: z.string().trim().max(2_000).optional(),
  calendar: cardCalendarSchema,
});

/** One overlap of the period of the event, as the card reads it: plain text, an information. */
const cardOverlapSchema = z.object({
  title: displayTextSchema,
  start: stampSchema,
  end: stampSchema,
});

/** A calendar where Murphy may write, as the panel « Modifier » offers them. */
const cardWritableCalendarSchema = z.object({
  ref: calendarRefSchema,
  name: displayTextSchema,
  color: z.string().regex(CALENDAR_COLOR_PATTERN).optional(),
  primary: z.boolean(),
});

/**
 * The part of a card that says what will be written in the owner's Google Calendar: what the
 * owner reads before deciding, exactly what will change. `operation` says which of the three
 * writes; `event` is the event as it will stand after the action (as it stands, for a deletion);
 * `before` holds the values it replaces, for the fields that change alone, the calendar of the
 * event included when the update moves it to another one. `recurrence` and `scope` come with an
 * event that repeats: the scope says whether the action acts on this occurrence alone (`one`) or
 * on it and the ones after it (`following`). `overlaps` counts the events the period crosses,
 * three shown at most, without ever blocking anything; `writableCalendars` lists the calendars
 * the panel « Modifier » may propose, on a creation and an update. All the times are in
 * `timeZone`, the zone the times of the tools follow: the one of the primary calendar, which
 * Google answers with, even when the action acts on another calendar of the account.
 */
export const calendarCardSchema = z.object({
  operation: z.enum(['create', 'update', 'delete']),
  event: cardEventSchema,
  before: cardEventSchema.partial().optional(),
  recurrence: displayTextSchema.optional(),
  scope: z.enum(['one', 'following']).optional(),
  overlaps: z
    .object({
      count: z.number().int().min(1),
      items: z.array(cardOverlapSchema).max(3),
    })
    .optional(),
  writableCalendars: z.array(cardWritableCalendarSchema).optional(),
  /**
   * The calendars whose events could not be read for the overlaps (a quota, a refusal): the card
   * says it, rather than read as if they held none. Counted, like the overlaps, three of them
   * named at most, as the card shows them.
   */
  uncheckedCalendars: z
    .object({
      count: z.number().int().min(1),
      names: z.array(displayTextSchema).min(1).max(3),
    })
    .optional(),
  timeZone: z.string().min(1),
});
export type CalendarCard = z.infer<typeof calendarCardSchema>;
/** The event of a card, with its calendar. */
export type CalendarCardEvent = z.infer<typeof cardEventSchema>;
/** The values before, on the fields that change alone. */
export type CalendarCardBefore = Partial<CalendarCardEvent>;

/** The largest « toutes les N » a repetition may take. */
export const MAX_REPEAT_INTERVAL = 99;

/** The last year a repetition may end in: a rule never reads a year of five digits. */
export const MAX_REPEAT_UNTIL_YEAR = 2100;

/** The most occurrences a repetition that ends « après N fois » may bring. */
export const MAX_REPEAT_COUNT = 730;

/**
 * How a new event repeats, as the model and the panel « Modifier » give it: a frequency, every
 * `interval` of them (1 when left out), the days of the week of a weekly one (`0` is Sunday, the
 * day of the start when left out), and its end — never by default, at a day (`until`, included),
 * or after a number of occurrences (`count`). Plain settings, never a rule: the server writes the
 * RFC 5545 rule Google reads from them. What does not go together (days on a repetition that is
 * not weekly, an end at a day and after a number at once) is refused by the server, with words.
 */
export const calendarRepeatSchema = z.strictObject({
  frequency: z
    .enum(['daily', 'weekly', 'monthly', 'yearly'])
    .describe(
      'daily, weekly (on one or several days), monthly (the same date) or yearly (the same date).',
    ),
  interval: z
    .number()
    .int()
    .min(1)
    .max(MAX_REPEAT_INTERVAL)
    .optional()
    .describe('Every how many days, weeks, months or years: 1 when left out.'),
  weekdays: reminderWeekdaysSchema
    .optional()
    .describe(
      'weekly only: the days of the week, 0 is Sunday, 6 Saturday, each at most once; the day ' +
        'of the start must be one of them. The day of the start alone when left out.',
    ),
  until: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((day) => {
      // A day no calendar holds (the 30th of February) would be carried to another one.
      const instant = Date.parse(`${day}T12:00:00Z`);
      return !Number.isNaN(instant) && new Date(instant).toISOString().startsWith(day);
    }, 'A day no calendar holds.')
    .refine(
      (day) => Number(day.slice(0, 4)) <= MAX_REPEAT_UNTIL_YEAR,
      `A day after ${String(MAX_REPEAT_UNTIL_YEAR)}.`,
    )
    .optional()
    .describe(
      `The last day it may occur on, YYYY-MM-DD, included, ${String(MAX_REPEAT_UNTIL_YEAR)} at the latest. Never with count.`,
    ),
  count: z
    .number()
    .int()
    .min(1)
    .max(MAX_REPEAT_COUNT)
    .optional()
    .describe('How many times it occurs in all, the first included. Never with until.'),
});
export type CalendarRepeat = z.infer<typeof calendarRepeatSchema>;

/** A calendar of the owner's Google account, as the Settings list it. */
const calendarSummarySchema = z.object({
  name: z.string().min(1).max(CALENDAR_NAME_MAX_LENGTH),
  /** The primary calendar: the events Murphy creates go there, unless the owner names another. */
  primary: z.boolean(),
  /** Murphy may read it, never write to it. */
  readOnly: z.boolean(),
});

/**
 * The state of the Google Calendar for the Settings (`GET /calendar/status`). `disconnected`: never
 * connected, disconnected, or not configured on the server. `expired`: Google withdrew the access,
 * to connect again from the PC. `connected`: since `connectedAt`; the time zone of the primary
 * calendar and the calendars come along, except when Google could not be reached.
 */
export const calendarStatusResponseSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('disconnected') }),
  z.object({ state: z.literal('expired') }),
  z.object({
    state: z.literal('connected'),
    connectedAt: z.iso.datetime(),
    timeZone: z.string().min(1).optional(),
    calendars: z.array(calendarSummarySchema).optional(),
  }),
]);
export type CalendarStatusResponse = z.infer<typeof calendarStatusResponseSchema>;
