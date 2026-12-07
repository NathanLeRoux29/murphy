import type { CalendarStatusResponse } from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import { primaryTimeZone, type CalendarClient, type CalendarInfo } from '../google/calendar.js';
import { GOOGLE_TIMEOUT_MS, GoogleError } from '../google/http.js';
import type { Timers } from '../timers.js';

interface CalendarRoutesOptions {
  db: Db;
  /** The owner's Google Calendar; `undefined` when `GOOGLE_CLIENT_ID` and its secret are unset. */
  calendar: CalendarClient | undefined;
  timers: Timers;
}

/** The calendars as the Settings list them: the primary first, then in Google's order. */
function summaries(calendars: readonly CalendarInfo[]) {
  return [...calendars]
    .sort((a, b) => Number(b.primary) - Number(a.primary))
    .map(({ name, primary, accessRole }) => ({
      name,
      primary,
      readOnly: accessRole !== 'writer' && accessRole !== 'owner',
    }));
}

/** Why the calendar list could not be read, for the log: never a token, nor Google's answer. */
function failureReason(error: unknown): string {
  return error instanceof GoogleError ? error.reason : 'timeout';
}

export const calendarRoutes: FastifyPluginCallback<CalendarRoutesOptions> = (
  app,
  { db, calendar, timers },
  done,
) => {
  /**
   * The state of the calendar for the Settings. Connected, Google is asked for the calendars: the
   * renewal of the access token and the list share one delay of 10 s in all, and without an answer
   * the state comes without the detail. The state is read again once Google answered: a renewal
   * refused meanwhile makes it `expired`, a connection removed `disconnected`.
   */
  app.get('/calendar/status', async (request): Promise<CalendarStatusResponse> => {
    if (calendar === undefined) return { state: 'disconnected' };
    const before = db.googleConnection.get();
    if (before?.state !== 'connected') return { state: before?.state ?? 'disconnected' };
    const timeout = new AbortController();
    const timer = timers.setTimeout(() => {
      timeout.abort(new Error('Google calendar status timed out.'));
    }, GOOGLE_TIMEOUT_MS);
    let calendars: CalendarInfo[] | undefined;
    try {
      calendars = await calendar.listCalendars(timeout.signal);
    } catch (error) {
      if (!(error instanceof GoogleError && error.reason === 'disconnected')) {
        request.log.warn({ reason: failureReason(error) }, 'google calendar unavailable');
      }
    } finally {
      timers.clearTimeout(timer);
    }
    const after = db.googleConnection.get();
    if (after?.state !== 'connected') return { state: after?.state ?? 'disconnected' };
    const connectedAt = new Date(after.connectedAt).toISOString();
    if (calendars === undefined) return { state: 'connected', connectedAt };
    const timeZone = primaryTimeZone(calendars);
    return {
      state: 'connected',
      connectedAt,
      ...(timeZone === null ? {} : { timeZone }),
      calendars: summaries(calendars),
    };
  });

  done();
};
