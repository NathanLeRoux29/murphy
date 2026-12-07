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

/** The owner's Google Calendar. #240 and #242 add the events. */
export interface CalendarClient {
  /**
   * Every calendar of the owner's list. Rejects with a `GoogleError` (`disconnected` once the
   * connection is lost), or with the reason of `signal` once it aborts.
   */
  listCalendars(signal: AbortSignal): Promise<CalendarInfo[]>;
}

const calendarSchema = object({
  id: string().min(1),
  summary: string().optional(),
  summaryOverride: string().optional(),
  primary: boolean().optional(),
  accessRole: zodEnum(ACCESS_ROLES),
  timeZone: string().min(1).optional(),
});

const listSchema = object({ items: array(unknown()).default([]) });

/** `text` trimmed, or `undefined` when nothing is left. */
function filled(text: string | undefined): string | undefined {
  const trimmed = text?.trim() ?? '';
  return trimmed === '' ? undefined : trimmed;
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
