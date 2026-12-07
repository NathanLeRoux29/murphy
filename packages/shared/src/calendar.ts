import { z } from 'zod';

/** The longest name of a calendar the server gives, in code points: a longer one is cut. */
export const CALENDAR_NAME_MAX_LENGTH = 200;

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
