import { CALENDAR_COLOR_PATTERN, CALENDAR_NAME_MAX_LENGTH } from '@murphy/shared';
import { array, boolean, enum as zodEnum, object, string, unknown, type ZodType } from 'zod';

import type { Db } from '../db/client.js';
import { shortened } from '../text.js';
import type { Timers } from '../timers.js';
import { createGoogleAccess, type GoogleAccess, type GoogleLog } from './access.js';
import { createGoogleHttp, GoogleError, type GoogleHttp, type GoogleRequest } from './http.js';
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
  /** The color of its events, as Google gives it (`backgroundColor`, `#RRGGBB`), `null` without. */
  color: string | null;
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
 * An event read in full, as the writes need it: its version (`etag`), the rules of a series, and
 * what the card shows. All-day long, `start` and `end` hold `date` strings, the end excluded, as
 * Google gives them; timed, they hold `dateTime` instants.
 */
export interface CalendarEvent {
  id: string;
  /** The version of the event: what `If-Match` sends back on a change or a deletion. */
  etag: string;
  status: 'confirmed' | 'tentative' | 'cancelled';
  summary?: string;
  start: { date?: string; dateTime?: string; timeZone?: string };
  end: { date?: string; dateTime?: string; timeZone?: string };
  location?: string;
  description?: string;
  /** The recurrence rules of a series; none on an instance, which carries `recurringEventId`. */
  recurrence?: string[];
  /**
   * Set on the instances of a recurring event: the start the rule gives them, even when the
   * occurrence was moved elsewhere (`start` then differs).
   */
  originalStartTime?: { date?: string; dateTime?: string; timeZone?: string };
  /** The owner's seat at the event, when Google gave one (an invitation). */
  self?: { organizer: boolean; responseStatus: string };
  /** Set on the instances of a recurring event: the id of the series. */
  recurringEventId?: string;
  /** `transparent` on an event that shows the owner as available (`libre`). */
  transparency?: 'opaque' | 'transparent';
  /** The address of the event on Google Calendar itself, in https. */
  htmlLink?: string;
}

/** An event to create: what the model chose, with the zone of the calendar on its times. */
interface NewCalendarEvent {
  /** The identifier chosen by the server, for a creation that may be tried again. */
  id?: string;
  summary?: string;
  start: { date?: string; dateTime?: string; timeZone?: string };
  end: { date?: string; dateTime?: string; timeZone?: string };
  location?: string;
  description?: string;
  /** The rules of a series, when the creation starts one. */
  recurrence?: string[];
}

/** The fields an update changes: a field given as `''` is cleared, as Google's patch does. */
interface CalendarEventPatch {
  summary?: string;
  start?: { date?: string | null; dateTime?: string | null; timeZone?: string };
  end?: { date?: string | null; dateTime?: string | null; timeZone?: string };
  location?: string;
  description?: string;
  /** The rules of a series, when the change shortens it (`UNTIL` instead of `COUNT`). */
  recurrence?: string[];
}

/** The window of a read of the occurrences of a series: instants in RFC 3339, both optional. */
interface InstancesWindow {
  timeMin?: string;
  timeMax?: string;
  /** The occurrences deleted (`cancelled`) come along when true, as Google answers them. */
  showDeleted?: boolean;
  /** The first page alone: enough for a read that only asks what the series still holds. */
  firstPageOnly?: boolean;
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
  /** `transparent` on an event that shows the owner as available (`libre`). */
  transparency?: 'opaque' | 'transparent' | undefined;
  /** Set on the instances of a recurring event: the id of the series. */
  recurringEventId?: string | undefined;
  /**
   * Set on the instances of a recurring event: the start the rule gives them, even when the
   * occurrence was moved elsewhere (`start` then differs).
   */
  originalStartTime?: { date?: string | undefined; dateTime?: string | undefined } | undefined;
  /** The owner's seat at the event, when Google gave one. */
  self?: SelfAttendee | undefined;
}

/** The events of one calendar, as the pages of Google gave them. */
export interface EventsAnswer {
  events: EventInfo[];
  /** Google named a page after the last one read: the calendar holds more events. */
  more: boolean;
}

/**
 * The reads of the owner's Google Calendar: what a question needs. Everything rejects with a
 * `GoogleError` (`disconnected` once the connection is lost), or with the reason of `signal` once
 * it aborts.
 */
export interface CalendarClient {
  /**
   * Every calendar of the owner's list.
   */
  listCalendars(signal: AbortSignal): Promise<CalendarInfo[]>;
  /**
   * The events of one calendar over `period`, sorted by start, its pages followed, whole pages
   * kept, until no page remains or `MAX_EVENTS` events are read; the unreadable ones left
   * aside, `more` telling whether the calendar holds more.
   */
  listEvents(calendarId: string, period: EventsPeriod, signal: AbortSignal): Promise<EventsAnswer>;
}

/**
 * The reads and the writes of the owner's Google Calendar. The writes carry an action out, each
 * marked `sendUpdates=none` (no guest is ever told), and never send a reminder, a guest nor a
 * link of visio: the defaults of the calendar hold. Everything rejects with a `GoogleError`
 * (`disconnected` once the connection is lost, `status` holding the HTTP status of an error
 * answer: 409 on an identifier already taken, 412 on a version changed elsewhere, 404 and 410 on
 * an event no longer there), or with the reason of `signal` once it aborts.
 */
export interface WritableCalendarClient extends CalendarClient {
  /**
   * One event, read in full; `undefined` when the calendar does not hold it any more (404, 410).
   */
  getEvent(
    calendarId: string,
    eventId: string,
    signal: AbortSignal,
  ): Promise<CalendarEvent | undefined>;
  /** Creates an event, under the identifier `event.id` when given (409 when already taken). */
  insertEvent(
    calendarId: string,
    event: NewCalendarEvent,
    signal: AbortSignal,
  ): Promise<CalendarEvent>;
  /**
   * Changes the fields given, protected by `ifMatch`: a 412 when the event changed elsewhere,
   * nothing written.
   */
  patchEvent(
    calendarId: string,
    eventId: string,
    patch: CalendarEventPatch,
    guard: { ifMatch?: string },
    signal: AbortSignal,
  ): Promise<CalendarEvent>;
  /** Deletes an event, protected by `ifMatch`: 404 or 410 when it is no longer there. */
  deleteEvent(
    calendarId: string,
    eventId: string,
    guard: { ifMatch?: string },
    signal: AbortSignal,
  ): Promise<void>;
  /**
   * Moves an event to `destination`, its identifier kept. Google's move takes no `If-Match`: the
   * version is read again just before, and a 412 stands for a change made elsewhere.
   */
  moveEvent(
    calendarId: string,
    eventId: string,
    destination: string,
    guard: { ifMatch?: string },
    signal: AbortSignal,
  ): Promise<CalendarEvent>;
  /**
   * The occurrences of a recurring event over `window`, sorted by start, each carrying the id of
   * its series, its pages followed; `more` says when the answer was cut at 730 occurrences
   * while pages remained.
   */
  instances(
    calendarId: string,
    eventId: string,
    window: InstancesWindow,
    signal: AbortSignal,
  ): Promise<{ events: CalendarEvent[]; more: boolean }>;
}

/** How many occurrences a read of the occurrences of a series follows, at most. */
const INSTANCE_MAX = 730;

const calendarSchema = object({
  id: string().min(1),
  summary: string().optional(),
  summaryOverride: string().optional(),
  primary: boolean().optional(),
  accessRole: zodEnum(ACCESS_ROLES),
  timeZone: string().min(1).optional(),
  backgroundColor: string().regex(CALENDAR_COLOR_PATTERN).optional(),
});

const listSchema = object({
  items: array(unknown()).default([]),
  nextPageToken: string().optional(),
});

const startSchema = object({
  date: string().optional(),
  dateTime: string().optional(),
  timeZone: string().optional(),
});

/** An event as the reads and writes of the API answer it, read tolerantly. */
const fullEventSchema = object({
  id: string().min(1),
  etag: string().min(1),
  status: zodEnum(['confirmed', 'tentative', 'cancelled']).optional(),
  summary: string().optional(),
  start: startSchema.optional(),
  end: startSchema.optional(),
  location: string().optional(),
  description: string().optional(),
  recurrence: array(string()).optional(),
  recurringEventId: string().optional(),
  originalStartTime: startSchema.optional(),
  transparency: zodEnum(['opaque', 'transparent']).optional(),
  htmlLink: string().optional(),
  attendees: array(
    object({
      self: boolean().optional(),
      organizer: boolean().optional(),
      responseStatus: string().optional(),
    }),
  ).optional(),
});

const eventSchema = object({
  id: string().min(1),
  status: zodEnum(['confirmed', 'tentative', 'cancelled']).optional(),
  summary: string().optional(),
  start: startSchema.optional(),
  end: startSchema.optional(),
  location: string().optional(),
  description: string().optional(),
  transparency: zodEnum(['opaque', 'transparent']).optional(),
  recurringEventId: string().optional(),
  originalStartTime: startSchema.optional(),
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
  const {
    id,
    status,
    summary,
    start,
    end,
    location,
    description,
    transparency,
    recurringEventId,
    originalStartTime,
    attendees,
  } = parsed.data;
  // An occurrence cancelled may come without its times, the original start it carries alone:
  // it stands for them, so that the cancelled occurrence is never lost.
  const timesOf = (
    given:
      | { date?: string | undefined; dateTime?: string | undefined; timeZone?: string | undefined }
      | undefined,
    fallback: { date?: string | undefined; dateTime?: string | undefined } | undefined,
  ): { date?: string | undefined; dateTime?: string | undefined } | undefined => {
    if (given !== undefined && (given.date !== undefined || given.dateTime !== undefined)) {
      return given;
    }
    if (parsed.data.status !== 'cancelled' || fallback === undefined) return undefined;
    return {
      ...(fallback.date === undefined ? {} : { date: fallback.date }),
      ...(fallback.dateTime === undefined ? {} : { dateTime: fallback.dateTime }),
    };
  };
  const originalTimes: { date?: string; dateTime?: string } | undefined =
    originalStartTime === undefined
      ? undefined
      : {
          ...(originalStartTime.date === undefined ? {} : { date: originalStartTime.date }),
          ...(originalStartTime.dateTime === undefined
            ? {}
            : { dateTime: originalStartTime.dateTime }),
        };
  const keptStart = timesOf(start, originalTimes);
  const keptEnd = timesOf(end, originalTimes);
  if (
    keptStart === undefined ||
    (keptStart.date === undefined && keptStart.dateTime === undefined)
  ) {
    return undefined;
  }
  if (keptEnd === undefined || (keptEnd.date === undefined && keptEnd.dateTime === undefined)) {
    return undefined;
  }
  const self = attendees?.find((attendee) => attendee.self === true);
  const title = filled(summary);
  const place = filled(location);
  const text = filled(description);
  const pair = (given: {
    date?: string | undefined;
    dateTime?: string | undefined;
    timeZone?: string | undefined;
  }) => ({
    ...(given.date === undefined ? {} : { date: given.date }),
    ...(given.dateTime === undefined ? {} : { dateTime: given.dateTime }),
    ...(given.timeZone === undefined ? {} : { timeZone: given.timeZone }),
  });
  return {
    id,
    status: status ?? 'confirmed',
    ...(title === undefined ? {} : { summary: title }),
    start: pair(keptStart),
    end: pair(keptEnd),
    ...(place === undefined ? {} : { location: place }),
    ...(text === undefined ? {} : { description: text }),
    ...(transparency === undefined ? {} : { transparency }),
    ...(recurringEventId === undefined ? {} : { recurringEventId }),
    ...(originalStartTime === undefined ? {} : { originalStartTime: pair(originalStartTime) }),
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
  const { id, summary, summaryOverride, primary, accessRole, timeZone, backgroundColor } =
    parsed.data;
  const name = shortened(
    filled(summaryOverride) ?? filled(summary) ?? id,
    CALENDAR_NAME_MAX_LENGTH,
  );
  return {
    id,
    name,
    primary: primary ?? false,
    accessRole,
    timeZone: timeZone ?? null,
    color: backgroundColor ?? null,
  };
}

/** One event as the API answer holds it, in full; `undefined` when Google gave nothing readable. */
function readFullEvent(raw: unknown): CalendarEvent | undefined {
  const parsed = fullEventSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const {
    id,
    etag,
    status,
    summary,
    start,
    end,
    location,
    description,
    recurrence,
    recurringEventId,
    transparency,
    htmlLink,
    attendees,
    originalStartTime,
  } = parsed.data;
  // An occurrence cancelled may come without its times, the original start it carries alone:
  // it stands for them, so that the cancelled occurrence is never lost.
  const timesOf = (
    given:
      | { date?: string | undefined; dateTime?: string | undefined; timeZone?: string | undefined }
      | undefined,
    fallback: { date?: string | undefined; dateTime?: string | undefined } | undefined,
  ): { date?: string | undefined; dateTime?: string | undefined } | undefined => {
    if (given !== undefined && (given.date !== undefined || given.dateTime !== undefined)) {
      return given;
    }
    if (parsed.data.status !== 'cancelled' || fallback === undefined) return undefined;
    return {
      ...(fallback.date === undefined ? {} : { date: fallback.date }),
      ...(fallback.dateTime === undefined ? {} : { dateTime: fallback.dateTime }),
    };
  };
  const originalTimes: { date?: string; dateTime?: string } | undefined =
    originalStartTime === undefined
      ? undefined
      : {
          ...(originalStartTime.date === undefined ? {} : { date: originalStartTime.date }),
          ...(originalStartTime.dateTime === undefined
            ? {}
            : { dateTime: originalStartTime.dateTime }),
        };
  const keptStart = timesOf(start, originalTimes);
  const keptEnd = timesOf(end, originalTimes);
  if (
    keptStart === undefined ||
    (keptStart.date === undefined && keptStart.dateTime === undefined)
  ) {
    return undefined;
  }
  if (keptEnd === undefined || (keptEnd.date === undefined && keptEnd.dateTime === undefined)) {
    return undefined;
  }
  const pair = (given: {
    date?: string | undefined;
    dateTime?: string | undefined;
    timeZone?: string | undefined;
  }) => ({
    ...(given.date === undefined ? {} : { date: given.date }),
    ...(given.dateTime === undefined ? {} : { dateTime: given.dateTime }),
    ...(given.timeZone === undefined ? {} : { timeZone: given.timeZone }),
  });
  return {
    id,
    etag,
    status: status ?? 'confirmed',
    ...(summary === undefined ? {} : { summary }),
    start: pair(keptStart),
    end: pair(keptEnd),
    ...(location === undefined ? {} : { location }),
    ...(description === undefined ? {} : { description }),
    ...(recurrence === undefined ? {} : { recurrence }),
    ...(recurringEventId === undefined ? {} : { recurringEventId }),
    ...(originalStartTime === undefined ? {} : { originalStartTime: pair(originalStartTime) }),
    ...(transparency === undefined ? {} : { transparency }),
    ...(htmlLink === undefined ? {} : { htmlLink }),
    ...(attendees === undefined
      ? {}
      : (() => {
          const self = attendees.find((attendee) => attendee.self === true);
          return self === undefined
            ? {}
            : {
                self: {
                  organizer: self.organizer ?? false,
                  responseStatus: self.responseStatus ?? 'needsAction',
                },
              };
        })()),
  };
}

/** The time zone of the primary calendar, the one the calendar's times follow; `null` without. */
export function primaryTimeZone(calendars: readonly CalendarInfo[]): string | null {
  return calendars.find((calendar) => calendar.primary)?.timeZone ?? null;
}

/** An event the API answered, or a bug of the reading: the write does not go on. */
function readFullEventOrThrow(event: unknown): CalendarEvent {
  const read = readFullEvent(event);
  if (read === undefined) throw new GoogleError('unreadable');
  return read;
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
}): WritableCalendarClient {
  /** One request of the API, its answer as JSON, with one more try after a refused token. */
  async function call<T>(
    request: GoogleRequest,
    schema: ZodType<T>,
    signal: AbortSignal,
  ): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      const accessToken = await access.accessToken(signal);
      try {
        return await http.json({ ...request, accessToken }, schema, signal);
      } catch (error) {
        if (!(error instanceof GoogleError) || error.status !== 401) throw error;
        access.forget(accessToken);
        if (attempt === 2) throw new GoogleError('unavailable', 401);
      }
    }
  }

  /** One request of the API whose answer is not read, with the same one more try. */
  async function requestVoid(request: GoogleRequest, signal: AbortSignal): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      const accessToken = await access.accessToken(signal);
      try {
        await http.send({ ...request, accessToken }, signal);
        return;
      } catch (error) {
        if (!(error instanceof GoogleError) || error.status !== 401) throw error;
        access.forget(accessToken);
        if (attempt === 2) throw new GoogleError('unavailable', 401);
      }
    }
  }

  /** The address of one event of a calendar. */
  const eventUrl = (calendarId: string, eventId: string): string =>
    `${apiUrl}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;

  /** `NO_UPDATES`: no guest is ever told of a write. */
  const NO_UPDATES = 'sendUpdates=none';

  return {
    async listCalendars(signal) {
      const { items } = await call(
        { url: `${apiUrl}/users/me/calendarList?maxResults=${String(MAX_CALENDARS)}` },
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
        const answer = await call(
          {
            url: `${apiUrl}/calendars/${encodeURIComponent(calendarId)}/events?${query.toString()}`,
          },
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

    async getEvent(calendarId, eventId, signal) {
      try {
        return readFullEvent(
          await call({ url: eventUrl(calendarId, eventId) }, fullEventSchema, signal),
        );
      } catch (error) {
        // Gone, whatever the reason Google gives: the calendar does not hold the event any more.
        if (error instanceof GoogleError && (error.status === 404 || error.status === 410)) {
          return undefined;
        }
        throw error;
      }
    },

    async insertEvent(calendarId, event, signal) {
      // Only what the tool chose: never a reminder, a guest nor a link of visio.
      const body = {
        ...(event.id === undefined ? {} : { id: event.id }),
        ...(event.summary === undefined ? {} : { summary: event.summary }),
        start: event.start,
        end: event.end,
        ...(event.location === undefined ? {} : { location: event.location }),
        ...(event.description === undefined ? {} : { description: event.description }),
        ...(event.recurrence === undefined ? {} : { recurrence: event.recurrence }),
      };
      return readFullEventOrThrow(
        await call(
          {
            url: `${apiUrl}/calendars/${encodeURIComponent(calendarId)}/events?${NO_UPDATES}`,
            method: 'POST',
            json: body,
          },
          fullEventSchema,
          signal,
        ),
      );
    },

    async patchEvent(calendarId, eventId, patch, { ifMatch }, signal) {
      const body = {
        ...(patch.summary === undefined ? {} : { summary: patch.summary }),
        ...(patch.start === undefined ? {} : { start: patch.start }),
        ...(patch.end === undefined ? {} : { end: patch.end }),
        ...(patch.location === undefined ? {} : { location: patch.location }),
        ...(patch.description === undefined ? {} : { description: patch.description }),
        ...(patch.recurrence === undefined ? {} : { recurrence: patch.recurrence }),
      };
      return readFullEventOrThrow(
        await call(
          {
            url: `${eventUrl(calendarId, eventId)}?${NO_UPDATES}`,
            method: 'PATCH',
            json: body,
            ...(ifMatch === undefined ? {} : { ifMatch }),
          },
          fullEventSchema,
          signal,
        ),
      );
    },

    async deleteEvent(calendarId, eventId, { ifMatch }, signal) {
      await requestVoid(
        {
          url: `${eventUrl(calendarId, eventId)}?${NO_UPDATES}`,
          method: 'DELETE',
          ...(ifMatch === undefined ? {} : { ifMatch }),
        },
        signal,
      );
    },

    async moveEvent(calendarId, eventId, destination, { ifMatch }, signal) {
      // Google's move takes no `If-Match`: the version is read again just before, and refused
      // when it is no longer the one the action promised to act on.
      const read = await this.getEvent(calendarId, eventId, signal);
      if (read === undefined) throw new GoogleError('unavailable', 404);
      if (ifMatch !== undefined && read.etag !== ifMatch) {
        throw new GoogleError('unavailable', 412);
      }
      const query = new URLSearchParams({ destination, sendUpdates: 'none' });
      return readFullEventOrThrow(
        await call(
          { url: `${eventUrl(calendarId, eventId)}/move?${query.toString()}`, method: 'POST' },
          fullEventSchema,
          signal,
        ),
      );
    },

    async instances(calendarId, eventId, { timeMin, timeMax, showDeleted, firstPageOnly }, signal) {
      const events: CalendarEvent[] = [];
      let pageToken: string | undefined;
      for (;;) {
        const query = new URLSearchParams({ maxResults: String(MAX_EVENTS) });
        if (timeMin !== undefined) query.set('timeMin', timeMin);
        if (timeMax !== undefined) query.set('timeMax', timeMax);
        if (showDeleted === true) query.set('showDeleted', 'true');
        if (pageToken !== undefined) query.set('pageToken', pageToken);
        const answer = await call(
          { url: `${eventUrl(calendarId, eventId)}/instances?${query.toString()}` },
          listSchema,
          signal,
        );
        events.push(...answer.items.flatMap((raw) => readFullEvent(raw) ?? []));
        if (firstPageOnly === true) {
          return {
            events: events.slice(0, INSTANCE_MAX),
            more: answer.nextPageToken !== undefined,
          };
        }
        if (answer.nextPageToken === undefined || events.length >= INSTANCE_MAX) {
          // The page may have held the end of the series without a page after it, past the cap:
          // what was read tells it too, not the name of the next page alone.
          const read = events.length;
          return {
            events: events.slice(0, INSTANCE_MAX),
            more: answer.nextPageToken !== undefined || read > INSTANCE_MAX,
          };
        }
        pageToken = answer.nextPageToken;
      }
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
}): WritableCalendarClient {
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
