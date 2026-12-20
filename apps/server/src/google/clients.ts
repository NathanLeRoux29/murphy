import type { Db } from '../db/client.js';
import type { Timers } from '../timers.js';
import type { Extractor } from '../web/extraction.js';
import { createGoogleAccess, type GoogleLog } from './access.js';
import { createCalendarClient, type WritableCalendarClient } from './calendar.js';
import { createGmailClient, type GmailClient } from './gmail.js';
import { createGoogleHttp } from './http.js';
import type { GoogleClient } from './oauth.js';

/** The owner's Google for the server: the calendar and Gmail of the one connection. */
export interface GoogleClients {
  calendar: WritableCalendarClient;
  gmail: GmailClient;
}

/**
 * The clients of the owner's Google: the stored connection, one set of access tokens for the
 * calendar and Gmail (one renewal for both), and the requests of the APIs, all on Google's own
 * addresses unless a test gives its fake's. Whether Gmail may be used is the connection's rights
 * (`grantedRights`): a connection made for the calendar alone gets `disconnected` from Gmail.
 */
export function createGoogleClients({
  db,
  google,
  oauthUrl,
  calendarApiUrl,
  gmailApiUrl,
  extractor,
  timers,
  log,
}: {
  db: Pick<Db, 'googleConnection'>;
  google: GoogleClient;
  oauthUrl?: string | undefined;
  calendarApiUrl?: string | undefined;
  gmailApiUrl?: string | undefined;
  /** Reads the HTML of a mail without plain text, in its sandbox. */
  extractor: Extractor;
  timers?: Timers | undefined;
  log: GoogleLog;
}): GoogleClients {
  // One assistant for the renewals of the access token and the requests of the APIs alike.
  const http = createGoogleHttp(timers === undefined ? {} : { timers });
  const access = createGoogleAccess({
    db,
    google,
    log,
    http,
    ...(timers === undefined ? {} : { timers }),
    ...(oauthUrl === undefined ? {} : { oauthUrl }),
  });
  return {
    calendar: createCalendarClient({
      access,
      http,
      ...(calendarApiUrl === undefined ? {} : { apiUrl: calendarApiUrl }),
    }),
    gmail: createGmailClient({
      access,
      http,
      extractor,
      ...(gmailApiUrl === undefined ? {} : { apiUrl: gmailApiUrl }),
    }),
  };
}
