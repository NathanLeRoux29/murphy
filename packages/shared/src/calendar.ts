import { z } from 'zod';
import { displayTextSchema } from './display';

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
  timeZone: z.string().min(1),
});
export type CalendarCard = z.infer<typeof calendarCardSchema>;
/** The event of a card, with its calendar. */
export type CalendarCardEvent = z.infer<typeof cardEventSchema>;
/** The values before, on the fields that change alone. */
export type CalendarCardBefore = Partial<CalendarCardEvent>;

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
