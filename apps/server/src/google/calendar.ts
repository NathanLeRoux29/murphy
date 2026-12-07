import { CALENDAR_NAME_MAX_LENGTH } from '@murphy/shared';
import { array, boolean, enum as zodEnum, object, string, unknown, type ZodType } from 'zod';

import type { Db } from '../db/client.js';
import { shortened } from '../text.js';
import type { Timers } from '../timers.js';
import { createGoogleAccess, type GoogleAccess, type GoogleLog } from './access.js';
import { createGoogleHttp, GoogleError, type GoogleHttp } from './http.js';
import type { GoogleClient } from './oauth.js';

/** Google Calendar's API, unless a test gives its fake's (`startFakeGoogle`). */
const GOOGLE_CALENDAR_API_URL = 'https://www.googleapis.com/calendar/v3';

/** The most calendars read: a page of the list, far more than an owner has. */
const MAX_CALENDARS = 250;

/** The most events read of one calendar: the cap the pages are followed to, whole pages kept. */
const MAX_EVENTS = 250;

/** A guard against a service answering empty pages forever; far above any real count of pages. */
const MAX_PAGES = MAX_EVENTS;

const ACCESS_ROLES = ['freeBusyReader', 'reader', 'writer', 'owner'] as const;

/** A calendar of the owner's list. */
export interface CalendarInfo {
  id: string;
  /** The name the owner gave it (`summaryOverride`), or its own; its id without either. */
  name: string;
  primary: boolean;
  /** What Murphy may do with it: `writer` and `owner` may be written to. */
  accessRole: (typeof ACCESS_ROLES)[number];
  /** Its time zone (IANA), `null` when Google gives none. */
  timeZone: string | null;
}

/** The period an events read covers: instants with their offset (RFC 3339), in a time zone. */
export interface EventsPeriod {
  timeMin: string;
  timeMax: string;
  timeZone: string;
}

/** The owner's seat at an event, when Google gives one (invitations). */
interface SelfAttendee {
  organizer: boolean;
  /** As Google writes it: `accepted`, `tentative`, `needsAction` or `declined`. */
  responseStatus: string;
}

/**
 * An event of a calendar, read tolerantly: what the tools need, nothing more. All-day long,
 * `start` and `end` hold `date` strings, the end excluded, as Google gives them.
 */
export interface EventInfo {
  id: string;
  status: 'confirmed' | 'tentative' | 'cancelled';
  summary?: string | undefined;
  start: { date?: string | undefined; dateTime?: string | undefined };
  end: { date?: string | undefined; dateTime?: string | undefined };
  location?: string | undefined;
  description?: string | undefined;
  /** Set on the instances of a recurring event: the id of the series. */
  recurringEventId?: string | undefined;
  /** The owner's seat at the event, when Google gave one. */
  self?: SelfAttendee | undefined;
}

/** The events of one calendar, as the pages of Google gave them. */
export interface EventsAnswer {
  events: EventInfo[];
  /** Google named a page after the last one read: the calendar holds more events. */
  more: boolean;
}

/** The owner's Google Calendar. #242 adds the writes. */
export interface CalendarClient {
  /**
   * Every calendar of the owner's list. Rejects with a `GoogleError` (`disconnected` once the
   * connection is lost), or with the reason of `signal` once it aborts.
   */
  listCalendars(signal: AbortSignal): Promise<CalendarInfo[]>;
  /**
   * The events of one calendar over `period`, sorted by start, its pages followed, whole pages
   * kept, until no page remains or `MAX_EVENTS` events are read; the unreadable ones left
   * aside, `more` telling whether the calendar holds more. Rejects like `listCalendars`.
   */
  listEvents(calendarId: string, period: EventsPeriod, signal: AbortSignal): Promise<EventsAnswer>;
}

const calendarSchema = object({
  id: string().min(1),
  summary: string().optional(),
  summaryOverride: string().optional(),
  primary: boolean().optional(),
  accessRole: zodEnum(ACCESS_ROLES),
  timeZone: string().min(1).optional(),
});

const listSchema = object({
  items: array(unknown()).default([]),
  nextPageToken: string().optional(),
});

const startSchema = object({ date: string().optional(), dateTime: string().optional() });

const eventSchema = object({
  id: string().min(1),
  status: zodEnum(['confirmed', 'tentative', 'cancelled']).optional(),
  summary: string().optional(),
  start: startSchema.optional(),
  end: startSchema.optional(),
  location: string().optional(),
  description: string().optional(),
  recurringEventId: string().optional(),
  attendees: array(
    object({
      self: boolean().optional(),
      organizer: boolean().optional(),
      responseStatus: string().optional(),
    }),
  ).optional(),
});

/** `text` trimmed, or `undefined` when nothing is left. */
function filled(text: string | undefined): string | undefined {
  const trimmed = text?.trim() ?? '';
  return trimmed === '' ? undefined : trimmed;
}

/**
 * One event of the answer, read tolerantly; `undefined` when Google gave nothing readable: an
 * event without an id, or without a start and an end, is left aside, not the whole answer.
 */
function readEvent(raw: unknown): EventInfo | undefined {
  const parsed = eventSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const { id, status, summary, start, end, location, description, recurringEventId, attendees } =
    parsed.data;
  if (start === undefined || (start.date === undefined && start.dateTime === undefined)) {
    return undefined;
  }
  if (end === undefined || (end.date === undefined && end.dateTime === undefined)) {
    return undefined;
  }
  const self = attendees?.find((attendee) => attendee.self === true);
  const title = filled(summary);
  const place = filled(location);
  const text = filled(description);
  const pair = (given: { date?: string | undefined; dateTime?: string | undefined }) => ({
    ...(given.date === undefined ? {} : { date: given.date }),
    ...(given.dateTime === undefined ? {} : { dateTime: given.dateTime }),
  });
  return {
    id,
    status: status ?? 'confirmed',
    ...(title === undefined ? {} : { summary: title }),
    start: pair(start),
    end: pair(end),
    ...(place === undefined ? {} : { location: place }),
    ...(text === undefined ? {} : { description: text }),
    ...(recurringEventId === undefined ? {} : { recurringEventId }),
    ...(self === undefined
      ? {}
      : {
          self: {
            organizer: self.organizer ?? false,
            responseStatus: self.responseStatus ?? 'needsAction',
          },
        }),
  };
}

function readCalendar(raw: unknown): CalendarInfo | undefined {
  const parsed = calendarSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const { id, summary, summaryOverride, primary, accessRole, timeZone } = parsed.data;
  const name = shortened(
    filled(summaryOverride) ?? filled(summary) ?? id,
    CALENDAR_NAME_MAX_LENGTH,
  );
  return { id, name, primary: primary ?? false, accessRole, timeZone: timeZone ?? null };
}

/** The time zone of the primary calendar, the one the calendar's times follow; `null` without. */
export function primaryTimeZone(calendars: readonly CalendarInfo[]): string | null {
  return calendars.find((calendar) => calendar.primary)?.timeZone ?? null;
}

/**
 * The client of Google Calendar's API, with the access tokens of `access`. An access token Google
 * refuses (401) is forgotten and renewed once, never more.
 */
export function createCalendarClient({
  access,
  http,
  apiUrl = GOOGLE_CALENDAR_API_URL,
}: {
  access: GoogleAccess;
  http: GoogleHttp;
  apiUrl?: string;
}): CalendarClient {
  /** A `GET` of the API, with one more try after a refused access token. */
  async function get<T>(url: string, schema: ZodType<T>, signal: AbortSignal): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      const accessToken = await access.accessToken(signal);
      try {
        return await http.json({ url, accessToken }, schema, signal);
      } catch (error) {
        if (!(error instanceof GoogleError) || error.status !== 401) throw error;
        access.forget(accessToken);
        if (attempt === 2) throw new GoogleError('unavailable', 401);
      }
    }
  }

  return {
    async listCalendars(signal) {
      const { items } = await get(
        `${apiUrl}/users/me/calendarList?maxResults=${String(MAX_CALENDARS)}`,
        listSchema,
        signal,
      );
      return items.flatMap((raw) => readCalendar(raw) ?? []);
    },

    async listEvents(calendarId, { timeMin, timeMax, timeZone }, signal) {
      const base = new URLSearchParams({
        singleEvents: 'true',
        orderBy: 'startTime',
        maxResults: String(MAX_EVENTS),
        timeZone,
        timeMin,
        timeMax,
      });
      const events: EventInfo[] = [];
      // The pages are followed while Google names the next one; the cap counts the raw events,
      // so an unreadable one never hides the rest of the list.
      let raw = 0;
      let pageToken: string | undefined;
      for (let page = 0; page <= MAX_PAGES; page += 1) {
        const query = new URLSearchParams(base);
        if (pageToken !== undefined) query.set('pageToken', pageToken);
        const answer = await get(
          `${apiUrl}/calendars/${encodeURIComponent(calendarId)}/events?${query.toString()}`,
          listSchema,
          signal,
        );
        events.push(...answer.items.flatMap((rawEvent) => readEvent(rawEvent) ?? []));
        raw += answer.items.length;
        if (answer.nextPageToken === undefined) return { events, more: false };
        if (raw >= MAX_EVENTS) return { events, more: true };
        pageToken = answer.nextPageToken;
      }
      return { events, more: true };
    },
  };
}

/**
 * The owner's Google Calendar for the server: the stored connection, its access tokens, and the
 * client of the API, all on Google's own addresses unless a test gives its fake's.
 */
export function createGoogleCalendar({
  db,
  google,
  oauthUrl,
  apiUrl,
  timers,
  log,
}: {
  db: Pick<Db, 'googleConnection'>;
  google: GoogleClient;
  oauthUrl?: string | undefined;
  apiUrl?: string | undefined;
  timers?: Timers | undefined;
  log: GoogleLog;
}): CalendarClient {
  const seams = {
    ...(timers === undefined ? {} : { timers }),
    ...(oauthUrl === undefined ? {} : { oauthUrl }),
  };
  // One assistant for the renewals of the access token and the requests of the API alike.
  const http = createGoogleHttp(timers === undefined ? {} : { timers });
  return createCalendarClient({
    access: createGoogleAccess({ db, google, log, http, ...seams }),
    http,
    ...(apiUrl === undefined ? {} : { apiUrl }),
  });
}
