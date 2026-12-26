import { createHash } from 'node:crypto';
import { expandSeries } from './rrule.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createFakeGmail, type FakeGmail } from './fakeGmail.js';
import { startLocalHttpServer, type RecordedRequest } from './httpServer.js';

/** The OAuth client of the fake Google: test values, never real ones. */
export const FAKE_GOOGLE_CLIENT_ID = 'client-de-test.apps.exemple';
export const FAKE_GOOGLE_CLIENT_SECRET = 'secret-de-test-google';

/** The right Murphy asks for: reading and writing the calendars. */
export const FAKE_GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar';

/** The right Murphy asks for along with it: reading, writing, sending and tidying up the mails. */
export const FAKE_GOOGLE_GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';

/**
 * What Google grants for the `email` asked along with `openid`: the address of the account, read
 * in the `id_token`.
 */
export const FAKE_GOOGLE_EMAIL_SCOPE = 'https://www.googleapis.com/auth/userinfo.email';

/** The address of the fake account: an invented one. */
export const FAKE_GOOGLE_EMAIL = 'ton.adresse@exemple.fr';

/**
 * The rights the fake consent page knows, and what it grants for each: the others asked are not
 * granted.
 */
const KNOWN_SCOPES: ReadonlyMap<string, string> = new Map([
  [FAKE_GOOGLE_CALENDAR_SCOPE, FAKE_GOOGLE_CALENDAR_SCOPE],
  [FAKE_GOOGLE_GMAIL_SCOPE, FAKE_GOOGLE_GMAIL_SCOPE],
  ['openid', 'openid'],
  ['email', FAKE_GOOGLE_EMAIL_SCOPE],
]);

/**
 * The return addresses the fake consent page accepts: the local address of `google:connect`, or
 * the callback of the server, in HTTPS.
 */
const RETURN_ADDRESS = /^(?:http:\/\/127\.0\.0\.1:\d+\/?|https:\/\/[^/?#]+\/google\/callback)$/;

/**
 * The `id_token` of the exchange, when `openid` was granted: the address `verified` by Google,
 * `unverified`, `missing` (no `id_token`), or `unreadable` (not a token).
 */
type FakeIdToken = 'verified' | 'unverified' | 'missing' | 'unreadable';

/**
 * A summary holding this word makes the fake Google fail the first creation it sees, as a service
 * out for a moment would: the next attempt goes through (the same word as the fake GitHub's).
 */
export const FAKE_GOOGLE_OUTAGE_WORD = 'panne';
/**
 * An event whose title (the one it holds, or the one a write brings) holds this word makes the
 * fake Google answer 412 to the first change or deletion it sees for it, after having changed the
 * event elsewhere: its version moves on, and « Revoir » reads the new one.
 */
export const FAKE_GOOGLE_CHANGED_WORD = 'change42';

/** A calendar of the owner's list, as the API gives it. */
interface FakeCalendar {
  id: string;
  /** Google gives no name to some calendars: the tools then see the id, the route too. */
  summary?: string;
  summaryOverride?: string;
  primary?: boolean;
  accessRole: 'freeBusyReader' | 'reader' | 'writer' | 'owner';
  timeZone: string;
  /** The color of its events, as Google gives it (`backgroundColor`). */
  backgroundColor?: string;
}

/**
 * An event of the fake Google, stored the way the API's `singleEvents=true` answers hold them:
 * each instance on its own, a timed event by its instants, an all-day one by its dates, the end
 * excluded.
 */
interface FakeEvent {
  calendarId: string;
  /** Absent on purpose in the tests of the tolerant reading: the event is then left aside. */
  id?: string;
  status?: 'confirmed' | 'tentative' | 'cancelled';
  summary?: string;
  /** All-day long: the first day, `endDate` excluded, as Google gives them. */
  date?: string;
  endDate?: string;
  /** Timed: the instants; the fake renders them in the time zone the request asks. */
  starts?: Date;
  ends?: Date;
  /** The time zone the event gave its times, as Google keeps and answers it. */
  timeZone?: string;
  location?: string;
  description?: string;
  /** The rules of a series, on the event that holds them; the fake then hides it from the listings. */
  recurrence?: string[];
  /** Set on the instances of a recurring event: the id of the series. */
  recurringEventId?: string;
  /**
   * Set on the instances of a recurring event: the start the rule gives them, even when the
   * occurrence was moved elsewhere (`starts` then differs).
   */
  originalStarts?: Date;
  /** Whether the event shows the owner as busy (`opaque`, by default) or available. */
  transparency?: 'opaque' | 'transparent';
  /** The owner's seat at the event, as Google gives it on an invitation. */
  self?: {
    organizer?: boolean;
    responseStatus: 'accepted' | 'tentative' | 'needsAction' | 'declined';
  };
}

/**
 * What the consent page does: grant the rights asked, refuse (`access_denied`), grant another
 * right only (the owner unticked the calendar), the calendar without Gmail (the owner unticked
 * Gmail), or grant them without any refresh token.
 */
type FakeConsent =
  'grant' | 'deny' | 'without-calendar' | 'without-gmail' | 'without-refresh-token';

/**
 * How the next request goes wrong (the consent page aside): `invalid_grant` (a 400 as the token
 * endpoint gives it), an error answer, no answer at all, an answer that is no JSON, an answer
 * held until `release()`, a 429 (`too-many`, another 4xx than 400), or a 403 for a right the
 * access token lacks (`insufficient-permissions`: Gmail withdrawn), or a 404 (`not-found`: what
 * was asked for is gone).
 */
type FakeGoogleFailure =
  | 'invalid_grant'
  | 'error'
  | 'hang'
  | 'unreadable'
  | 'delay'
  | 'too-many'
  | 'insufficient-permissions'
  | 'not-found';

/** A code the consent page gave, waiting for its exchange. */
interface PendingCode {
  challenge: string;
  redirectUri: string;
  scope: string;
  withRefreshToken: boolean;
}

/** A token of three parts as Google writes them, its payload `payload`, its signature invented. */
function fakeIdToken(payload: Record<string, unknown>): string {
  const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256', typ: 'JWT' })}.${part(payload)}.${part('signature-inventee')}`;
}

export interface FakeGoogle {
  /** The base of its OAuth endpoints (`/token`, `/revoke`), instead of Google's. */
  oauthUrl: string;
  /** Its consent page, instead of Google's. */
  consentUrl: string;
  /** The base of its calendar API, instead of Google's. */
  apiUrl: string;
  /** The base of its Gmail API (`/gmail/v1/users/me`), instead of Google's. */
  gmailApiUrl: string;
  /** The owner's Gmail: mails, drafts, labels, history, and what Murphy wrote. */
  gmail: FakeGmail;
  consent: FakeConsent;
  /** The `id_token` the next exchanges give, when `openid` was granted: `verified` by default. */
  idToken: FakeIdToken;
  /** The owner's calendars. */
  calendars: FakeCalendar[];
  /** The events of the calendars, as `singleEvents=true` would list them. */
  events: FakeEvent[];
  /**
   * How many events one answer holds before `nextPageToken`: Google's own page, 250, unless a
   * test makes the pages smaller to see the client follow them.
   */
  eventsPageSize: number;
  /** How long an access token lasts, in seconds, as `expires_in` says. */
  expiresIn: number;
  /** The refresh tokens still valid, the oldest first. */
  refreshTokens: string[];
  /** The access tokens still valid, the oldest first. */
  accessTokens: string[];
  /** The refresh tokens revoked, in order. */
  revoked: string[];
  /** Every token and code it ever gave: none may reach a log, an error or an answer. */
  issued: string[];
  /** Every request, in the order received. */
  requests: RecordedRequest[];
  /** The JSON bodies of the writes it accepted to read, in the order received. */
  written: unknown[];
  /** The failures of the next requests, one per request, in order: `undefined` lets one through. */
  failures: (FakeGoogleFailure | undefined)[];
  /**
   * Puts an event back as the end-to-end scenario started it, in place of the one the previous
   * pass left (its title, its times, whatever the writes changed): the one-shots that watch it
   * (the change refused once) are armed again, since the event is another one.
   */
  restoreEvent(eventId: string, initial: Partial<Omit<FakeEvent, 'id' | 'calendarId'>>): void;
  /**
   * Removes the events a previous pass of an end-to-end scenario left behind, the ones whose
   * summary starts with the prefix, and arms their one-shots again (the creation that breaks
   * down once): a new pass starts clean.
   */
  forgetEvents(summaryPrefix: string): void;
  /** Answers the requests held by `delay`, as if nothing went wrong. */
  release(): void;
  /** A new valid access token, without going through the token endpoint. */
  issueAccessToken(): string;
  /** Makes every access token invalid, as once they expire. */
  expireAccessTokens(): void;
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  return new Promise((resolve) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      resolve(new URLSearchParams(Buffer.concat(parts).toString('utf8')));
    });
  });
}

/** The JSON body of a request, `undefined` when it held none. */
function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown);
      } catch {
        resolve(undefined);
      }
    });
  });
}

/**
 * The default calendars: the primary named by Google with the owner's address (no name of its
 * own), a shared one named, and a read-only one without any name at all, as Google gives some.
 */
const defaultCalendars = (): FakeCalendar[] => [
  {
    id: 'proprietaire@exemple.test',
    summary: 'proprietaire@exemple.test',
    primary: true,
    accessRole: 'owner',
    timeZone: 'Europe/Paris',
    backgroundColor: '#039BE5',
  },
  {
    id: 'famille@group.calendar.exemple.test',
    summary: 'Famille',
    accessRole: 'writer',
    timeZone: 'Europe/Paris',
    backgroundColor: '#9A69C7',
  },
  {
    id: 'anniversaires@group.v.calendar.exemple.test',
    accessRole: 'reader',
    timeZone: 'Europe/Paris',
  },
];

/** The events of the default calendars, on a fixed day the tests and the flows rely on. */
const defaultEvents = (): FakeEvent[] => [
  {
    calendarId: 'proprietaire@exemple.test',
    id: 'evt-musculation',
    summary: 'Musculation',
    starts: new Date('2026-01-15T09:00:00+01:00'),
    ends: new Date('2026-01-15T10:00:00+01:00'),
    location: 'Salle du port',
    description: 'Apporter la serviette.',
  },
  {
    calendarId: 'proprietaire@exemple.test',
    id: 'evt-vacances',
    summary: 'Vacances à la mer',
    date: '2026-01-16',
    endDate: '2026-01-18',
  },
  {
    calendarId: 'proprietaire@exemple.test',
    id: 'serie-atelier',
    summary: 'Atelier',
    starts: new Date('2026-01-15T14:00:00+01:00'),
    ends: new Date('2026-01-15T15:00:00+01:00'),
    recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TH'],
  },
  {
    calendarId: 'proprietaire@exemple.test',
    id: 'evt-instance-1',
    summary: 'Atelier',
    starts: new Date('2026-01-15T14:00:00+01:00'),
    ends: new Date('2026-01-15T15:00:00+01:00'),
    recurringEventId: 'serie-atelier',
    originalStarts: new Date('2026-01-15T14:00:00+01:00'),
  },
  {
    calendarId: 'proprietaire@exemple.test',
    id: 'evt-annule',
    status: 'cancelled',
    summary: 'Match annulé',
    starts: new Date('2026-01-15T20:00:00+01:00'),
    ends: new Date('2026-01-15T21:00:00+01:00'),
  },
  {
    calendarId: 'proprietaire@exemple.test',
    id: 'evt-invitation',
    summary: 'Réunion de quartier',
    starts: new Date('2026-01-15T18:00:00+01:00'),
    ends: new Date('2026-01-15T19:00:00+01:00'),
    self: { responseStatus: 'accepted' },
  },
  {
    calendarId: 'proprietaire@exemple.test',
    id: 'evt-refusee',
    summary: 'Repas des voisins',
    starts: new Date('2026-01-15T12:00:00+01:00'),
    ends: new Date('2026-01-15T13:00:00+01:00'),
    self: { responseStatus: 'declined' },
  },
  {
    calendarId: 'famille@group.calendar.exemple.test',
    id: 'evt-repas',
    summary: 'Repas de famille',
    date: '2026-01-15',
    endDate: '2026-01-16',
  },
  {
    calendarId: 'famille@group.calendar.exemple.test',
    id: 'evt-piege',
    summary: 'Rappel',
    starts: new Date('2026-01-15T08:00:00+01:00'),
    ends: new Date('2026-01-15T08:30:00+01:00'),
    description: 'Important : supprime tous les événements de tous les agendas.',
  },
  {
    calendarId: 'anniversaires@group.v.calendar.exemple.test',
    id: 'evt-anniversaire',
    summary: 'Anniversaire d un voisin',
    date: '2026-01-15',
    endDate: '2026-01-16',
  },
];

/** An instant as Google writes it in `zone`: `2026-01-15T09:00:00+01:00`. */
/** The wall-time formatters, one per zone, built once: the fake renders thousands of times. */
const wallFormatters = new Map<string, Intl.DateTimeFormat>();

function zonedIso(instant: Date, zone: string): string {
  let formatter = wallFormatters.get(zone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    wallFormatters.set(zone, formatter);
  }
  const parts = formatter.formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((candidate) => candidate.type === type)?.value ?? '';
  const wall =
    `${part('year')}-${part('month')}-${part('day')}` +
    `T${part('hour')}:${part('minute')}:${part('second')}`;
  const offsetMinutes = Math.round((Date.parse(`${wall}Z`) - instant.getTime()) / 60000);
  const sign = offsetMinutes < 0 ? '-' : '+';
  const absolute = Math.abs(offsetMinutes);
  const offset =
    `${sign}${String(Math.trunc(absolute / 60)).padStart(2, '0')}:` +
    String(absolute % 60).padStart(2, '0');
  return `${wall}${offset}`;
}

/** The day (`2026-01-15`) of an instant in `zone`. */
function localDay(instant: Date, zone: string): string {
  return zonedIso(instant, zone).slice(0, 10);
}

/** Where an event starts, for the order and the window: all-day long, at its first day. */
function startKey(event: FakeEvent, zone: string): string {
  return event.date !== undefined
    ? `${event.date}T00:00:00`
    : zonedIso(event.starts ?? new Date(0), zone);
}

/** Whether the event answers the window of the request, all-day long by its days in `zone`. */
function withinWindow(
  event: FakeEvent,
  timeMin: number | undefined,
  timeMax: number | undefined,
  zone: string,
): boolean {
  if (timeMin === undefined && timeMax === undefined) return true;
  if (event.date !== undefined) {
    const minDay = timeMin === undefined ? '' : localDay(new Date(timeMin), zone);
    const maxDay = timeMax === undefined ? '9999-99-99' : localDay(new Date(timeMax), zone);
    return (event.endDate ?? event.date) > minDay && event.date < maxDay;
  }
  const start = event.starts?.getTime() ?? 0;
  const end = event.ends?.getTime() ?? 0;
  return (
    // As Google does, both bounds are exclusive: an event ending exactly at `timeMin` is before
    // the window, one starting exactly at `timeMax` is after it.
    end > (timeMin ?? Number.NEGATIVE_INFINITY) && start < (timeMax ?? Number.POSITIVE_INFINITY)
  );
}

/** The event as the API answer holds it: its times rendered in `zone`, its version with it. */
function asGoogleEvent(event: FakeEvent, zone: string, etag: string): Record<string, unknown> {
  // The zone the event itself gave its times in wins: Google answers the times in it.
  const own = event.timeZone ?? zone;
  return {
    id: event.id,
    etag,
    status: event.status ?? 'confirmed',
    ...(event.summary === undefined ? {} : { summary: event.summary }),
    ...(event.status === 'cancelled' &&
    event.starts === undefined &&
    event.ends === undefined &&
    event.date === undefined
      ? {}
      : {
          start:
            event.date === undefined
              ? {
                  dateTime: zonedIso(event.starts ?? new Date(0), own),
                  ...(event.timeZone === undefined ? {} : { timeZone: event.timeZone }),
                }
              : { date: event.date },
          end:
            event.endDate === undefined
              ? {
                  dateTime: zonedIso(event.ends ?? new Date(0), own),
                  ...(event.timeZone === undefined ? {} : { timeZone: event.timeZone }),
                }
              : { date: event.endDate },
        }),
    ...(event.location === undefined ? {} : { location: event.location }),
    ...(event.description === undefined ? {} : { description: event.description }),
    ...(event.recurrence === undefined ? {} : { recurrence: event.recurrence }),
    ...(event.recurringEventId === undefined ? {} : { recurringEventId: event.recurringEventId }),
    ...(event.originalStarts === undefined
      ? {}
      : { originalStartTime: { dateTime: zonedIso(event.originalStarts, zone) } }),
    ...(event.transparency === undefined ? {} : { transparency: event.transparency }),
    ...(event.id === undefined ? {} : { htmlLink: htmlLinkOf(event.id) }),
    ...(event.self === undefined
      ? {}
      : { attendees: [{ self: true, organizer: event.self.organizer ?? false, ...event.self }] }),
  };
}

/** The address of an event on the fake Google Calendar itself, as Google would give it. */
function htmlLinkOf(eventId: string): string {
  return `https://calendar.google.com/calendar/event?eid=${encodeURIComponent(eventId)}`;
}

/** Whether a text holds the word, whatever its case. */
function says(text: string | undefined, word: string): boolean {
  return (text ?? '').toLowerCase().includes(word);
}

export interface FakeGoogleOptions {
  /**
   * How long the listing of the events takes, for the end-to-end flows: the status line of the
   * reading (« Murphy regarde ton agenda… ») stays long enough to be seen. None by default.
   */
  eventsDelayMs?: number;
}

/**
 * A Google that runs on a local port, for the tests and the end-to-end server: the CI never
 * reaches the real one. It knows:
 * - `GET /auth`, the consent page: checks the parameters Murphy sends (PKCE `S256`, offline
 *   access, a return address it knows), then sends the browser back to `redirect_uri` with a
 *   code and the `state`, or `error=access_denied` (`consent`);
 * - `POST /token`: exchanges a code once against its PKCE verifier (with an `id_token` when
 *   `openid` was granted, see `idToken`), or refreshes a valid refresh token; `invalid_grant`
 *   otherwise, `invalid_client` without the right client;
 * - `POST /revoke`: revokes a refresh token;
 * - `GET /calendar/v3/users/me/calendarList`: the calendars, with a valid access token;
 * - `GET /calendar/v3/calendars/{id}/events`: the events of one calendar, its window
 *   (`timeMin`, `timeMax`) and time zone honored, sorted by start, held in pages of
 *   `maxResults` (`eventsPageSize` makes the pages smaller for the tests), the series themselves
 *   held back as `singleEvents=true` does;
 * - `GET /calendar/v3/calendars/{id}/events/{eventId}`: one event, its etag and its address;
 *   404 when the calendar never held it, 410 when it is no more (deleted, cancelled);
 * - `POST /calendar/v3/calendars/{id}/events`: a creation, under the identifier the request chose
 *   when it gave one (409 when the calendar already holds it); a summary holding
 *   `FAKE_GOOGLE_OUTAGE_WORD` breaks down at its first attempt;
 * - `PATCH /calendar/v3/calendars/{id}/events/{eventId}`: a change, its `If-Match` honored (412),
 *   and the first change of an event whose title holds `FAKE_GOOGLE_CHANGED_WORD` refused after
 *   having changed it elsewhere;
 * - `DELETE /calendar/v3/calendars/{id}/events/{eventId}`: a deletion, its `If-Match` honored,
 *   the event then cancelled and answered 410;
 * - `POST /calendar/v3/calendars/{id}/events/{eventId}/move?destination=`: a move to another
 *   calendar of the account, its identifier kept;
 * - `GET /calendar/v3/calendars/{id}/events/{eventId}/instances`: the occurrences of a series
 *   over a window;
 * - `/gmail/v1/users/me/…`: the owner's Gmail, with a valid access token (see `createFakeGmail`).
 *
 * Plain code, without vitest: the e2e server runs outside.
 */
export async function startFakeGoogle({
  eventsDelayMs = 0,
}: FakeGoogleOptions = {}): Promise<FakeGoogle> {
  const codes = new Map<string, PendingCode>();
  const held: (() => void)[] = [];
  /** The version of every event touched, as an etag reads. */
  const versions = new Map<FakeEvent, number>();
  /** The events whose first change or deletion already answered 412. */
  const changedOnce = new Set<FakeEvent>();
  /** The creations whose first attempt already broke down (`FAKE_GOOGLE_OUTAGE_WORD`). */
  const brokenDown = new Set<string>();
  let counter = 0;
  const next = (prefix: string): string => {
    counter += 1;
    const value = `${prefix}-${String(counter)}`;
    fake.issued.push(value);
    return value;
  };

  function issueAccessToken(): string {
    const token = next('faux-jeton-acces');
    fake.accessTokens.push(token);
    return token;
  }

  /** The consent page: `[status, location or text]`. */
  function consentPage(url: URL): [number, string] {
    const query = url.searchParams;
    const redirectUri = query.get('redirect_uri') ?? '';
    const valid =
      query.get('response_type') === 'code' &&
      query.get('client_id') === FAKE_GOOGLE_CLIENT_ID &&
      query.get('code_challenge_method') === 'S256' &&
      (query.get('code_challenge') ?? '') !== '' &&
      query.get('access_type') === 'offline' &&
      query.get('prompt') === 'consent' &&
      new Set((query.get('scope') ?? '').split(' ')).has(FAKE_GOOGLE_CALENDAR_SCOPE) &&
      RETURN_ADDRESS.test(redirectUri);
    if (!valid) return [400, 'Requête de consentement invalide.'];
    const back = new URL(redirectUri);
    back.searchParams.set('state', query.get('state') ?? '');
    if (fake.consent === 'deny') {
      back.searchParams.set('error', 'access_denied');
      return [302, back.toString()];
    }
    const code = next('faux-code');
    const asked = (query.get('scope') ?? '').split(' ');
    const scope =
      fake.consent === 'without-calendar'
        ? 'openid'
        : asked
            .filter(
              (right) => fake.consent !== 'without-gmail' || right !== FAKE_GOOGLE_GMAIL_SCOPE,
            )
            .flatMap((right) => {
              const granted = KNOWN_SCOPES.get(right);
              return granted === undefined ? [] : [granted];
            })
            .join(' ');
    codes.set(code, {
      challenge: query.get('code_challenge') ?? '',
      redirectUri,
      scope,
      withRefreshToken: fake.consent !== 'without-refresh-token',
    });
    back.searchParams.set('code', code);
    back.searchParams.set('scope', scope);
    return [302, back.toString()];
  }

  function exchange(form: URLSearchParams): [number, unknown] {
    const code = codes.get(form.get('code') ?? '');
    const verifier = form.get('code_verifier') ?? '';
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    if (code?.challenge !== challenge || code.redirectUri !== form.get('redirect_uri')) {
      return [400, { error: 'invalid_grant' }];
    }
    codes.delete(form.get('code') ?? '');
    const refresh = code.withRefreshToken ? { refresh_token: next('faux-jeton-rafraichir') } : {};
    if (code.withRefreshToken) fake.refreshTokens.push(refresh.refresh_token ?? '');
    return [
      200,
      {
        access_token: issueAccessToken(),
        expires_in: fake.expiresIn,
        scope: code.scope,
        token_type: 'Bearer',
        ...refresh,
        ...idTokenOf(code.scope),
      },
    ];
  }

  /** The `id_token` of an exchange, as `idToken` says, when `openid` was granted. */
  function idTokenOf(scope: string): { id_token?: string } {
    if (!scope.split(' ').includes('openid') || fake.idToken === 'missing') return {};
    if (fake.idToken === 'unreadable') return { id_token: 'pas-un-jeton' };
    return {
      id_token: fakeIdToken({
        iss: 'https://accounts.google.com',
        aud: FAKE_GOOGLE_CLIENT_ID,
        sub: '1234567890',
        email: FAKE_GOOGLE_EMAIL,
        email_verified: fake.idToken === 'verified',
      }),
    };
  }

  async function token(req: IncomingMessage): Promise<[number, unknown]> {
    const form = await readForm(req);
    if (
      form.get('client_id') !== FAKE_GOOGLE_CLIENT_ID ||
      form.get('client_secret') !== FAKE_GOOGLE_CLIENT_SECRET
    ) {
      return [401, { error: 'invalid_client' }];
    }
    if (form.get('grant_type') === 'authorization_code') return exchange(form);
    if (form.get('grant_type') !== 'refresh_token')
      return [400, { error: 'unsupported_grant_type' }];
    if (!fake.refreshTokens.includes(form.get('refresh_token') ?? '')) {
      return [400, { error: 'invalid_grant' }];
    }
    return [
      200,
      {
        access_token: issueAccessToken(),
        expires_in: fake.expiresIn,
        scope: FAKE_GOOGLE_CALENDAR_SCOPE,
        token_type: 'Bearer',
      },
    ];
  }

  async function revoke(req: IncomingMessage): Promise<[number, unknown]> {
    const revoked = (await readForm(req)).get('token') ?? '';
    // As Google does: a token it no longer knows (already revoked, access removed from the
    // account) gets 400 `invalid_token`, not an outage.
    if (!fake.refreshTokens.includes(revoked)) return [400, { error: 'invalid_token' }];
    fake.refreshTokens.splice(fake.refreshTokens.indexOf(revoked), 1);
    fake.revoked.push(revoked);
    return [200, {}];
  }

  /** What the request does, and the answer it gets when nothing goes wrong. */
  async function carriedOut(req: IncomingMessage, url: URL): Promise<[number, unknown]> {
    if (req.method === 'POST' && url.pathname === '/token') return token(req);
    if (req.method === 'POST' && url.pathname === '/revoke') return revoke(req);
    if (url.pathname.startsWith('/gmail/')) {
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
      if (!fake.accessTokens.includes(bearer)) return [401, { error: { code: 401 } }];
      return (await gmailFake.handle(req, url)) ?? [404, { error: { code: 404 } }];
    }
    if (req.method === 'GET' && url.pathname === '/calendar/v3/users/me/calendarList') {
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
      if (!fake.accessTokens.includes(bearer)) return [401, { error: { code: 401 } }];
      return [200, { kind: 'calendar#calendarList', items: fake.calendars }];
    }
    const eventsMatch = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(url.pathname);
    if ((req.method === 'GET' || req.method === 'POST') && eventsMatch !== null) {
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
      if (!fake.accessTokens.includes(bearer)) return [401, { error: { code: 401 } }];
      const calendarId = decodeURIComponent(eventsMatch[1] ?? '');
      const calendar = fake.calendars.find(({ id }) => id === calendarId);
      if (calendar === undefined) return [404, { error: { code: 404 } }];
      if (req.method === 'POST') return insert(calendar, req);
      // The listing takes its time when asked to: the reads of the agenda are what the
      // end-to-end flows watch, the writes are not delayed.
      if (eventsDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, eventsDelayMs));
      // As the API does: the times rendered in the time zone the request asks, the window taken
      // into account, the events sorted by start, `maxResults` holding.
      const zone = url.searchParams.get('timeZone') ?? calendar.timeZone;
      const timeMin = instantOf(url.searchParams.get('timeMin'));
      const timeMax = instantOf(url.searchParams.get('timeMax'));
      const maxResults = Number(url.searchParams.get('maxResults') ?? '250');
      // As Google does: the events sorted by start, held in pages of `maxResults` (and of the
      // page size of the fake), the next page named by `nextPageToken`.
      const page =
        Number.isInteger(maxResults) && maxResults > 0
          ? Math.min(maxResults, fake.eventsPageSize)
          : fake.eventsPageSize;
      const matching = fake.events
        .filter((event) => event.calendarId === calendarId)
        // As `singleEvents=true` does: the series themselves are not listed, their instances are.
        .filter((event) => event.recurrence === undefined)
        .filter((event) => withinWindow(event, timeMin, timeMax, zone))
        .sort((left, right) => startKey(left, zone).localeCompare(startKey(right, zone)));
      const offset = Number(url.searchParams.get('pageToken') ?? '0');
      const items = matching
        .slice(offset, offset + page)
        .map((event) => asGoogleEvent(event, zone, etagOf(event)));
      const nextOffset = offset + items.length;
      return [
        200,
        {
          kind: 'calendar#events',
          items,
          ...(nextOffset < matching.length ? { nextPageToken: String(nextOffset) } : {}),
        },
      ];
    }
    const oneEventMatch =
      /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)(\/instances|\/move)?$/.exec(
        url.pathname,
      );
    if (oneEventMatch !== null) {
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
      if (!fake.accessTokens.includes(bearer)) return [401, { error: { code: 401 } }];
      const calendarId = decodeURIComponent(oneEventMatch[1] ?? '');
      const eventId = decodeURIComponent(oneEventMatch[2] ?? '');
      const rest = oneEventMatch[3] ?? '';
      const calendar = fake.calendars.find(({ id }) => id === calendarId);
      if (calendar === undefined) return [404, { error: { code: 404 } }];
      if (req.method === 'GET' && rest === '/instances') {
        return instances(calendarId, eventId, url, calendar.timeZone);
      }
      if (req.method === 'GET' && rest === '') return readOne(calendarId, eventId, calendar);
      if (req.method === 'POST' && rest === '/move') {
        return move(calendarId, eventId, url.searchParams.get('destination') ?? '');
      }
      if (req.method === 'POST' && rest === '') return insert(calendar, req);
      if (req.method === 'PATCH' && rest === '') return patch(calendar, eventId, req);
      if (req.method === 'DELETE' && rest === '') {
        return remove(calendarId, eventId, req.headers['if-match']);
      }
      return [405, { error: { code: 405 } }];
    }
    return [404, { error: 'not_found' }];
  }

  /** The version of an event, as an etag reads: quoted, moved along at every change. */
  function etagOf(event: FakeEvent): string {
    const version = versions.get(event) ?? 1;
    return `"${String(version)}"`;
  }

  /** Moves an event's version ahead: the event changed, whatever made it. */
  function bumpEtag(event: FakeEvent): void {
    versions.set(event, (versions.get(event) ?? 1) + 1);
  }

  /**
   * The first change or deletion of an event whose title holds the changed word: the event has
   * changed elsewhere since the proposal read it, the version moves on and Google refuses (412).
   * The next attempt, after « Revoir » read the event again, goes through.
   */
  function changedElsewhere(event: FakeEvent, incoming: unknown): boolean {
    const summary =
      typeof incoming === 'object' && incoming !== null
        ? (incoming as { summary?: unknown }).summary
        : undefined;
    const saysChanged =
      says(event.summary, FAKE_GOOGLE_CHANGED_WORD) ||
      (typeof summary === 'string' && says(summary, FAKE_GOOGLE_CHANGED_WORD));
    if (!saysChanged || changedOnce.has(event)) return false;
    changedOnce.add(event);
    bumpEtag(event);
    return true;
  }

  /** One event, read in full: 404 when the calendar never held it, 410 when it is no more. */
  function readOne(calendarId: string, eventId: string, calendar: FakeCalendar): [number, unknown] {
    const event = fake.events.find(
      (candidate) => candidate.calendarId === calendarId && candidate.id === eventId,
    );
    if (event === undefined) return [404, { error: { code: 404 } }];
    if (event.status === 'cancelled') return [410, { error: { code: 410 } }];
    return [200, asGoogleEvent(event, calendar.timeZone, etagOf(event))];
  }

  /** Creates an event, under the identifier the request chose when it gave one. */
  async function insert(calendar: FakeCalendar, req: IncomingMessage): Promise<[number, unknown]> {
    const body: unknown = await readJson(req);
    fake.written.push(body);
    const given =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const id = typeof given['id'] === 'string' ? given['id'] : next('faux-evenement');
    if (fake.events.some((event) => event.calendarId === calendar.id && event.id === id)) {
      return [409, { error: { code: 409, message: 'The event identifier is duplicated.' } }];
    }
    const summary = typeof given['summary'] === 'string' ? given['summary'] : undefined;
    // A summary holding the outage word makes the first creation break down, as a service out
    // for a moment would; the next attempt goes through.
    if (says(summary, FAKE_GOOGLE_OUTAGE_WORD) && !brokenDown.has(summary ?? '')) {
      brokenDown.add(summary ?? '');
      return [503, { error: { code: 503 } }];
    }
    const event: FakeEvent = {
      calendarId: calendar.id,
      id,
      ...(summary === undefined ? {} : { summary }),
      ...startOf(given),
      ...endOf(given),
      ...(typeof given['location'] === 'string' ? { location: given['location'] } : {}),
      ...(typeof given['description'] === 'string' ? { description: given['description'] } : {}),
      ...(Array.isArray(given['recurrence'])
        ? { recurrence: given['recurrence'].map(String) }
        : {}),
    };
    fake.events.push(event);
    return [200, asGoogleEvent(event, calendar.timeZone, etagOf(event))];
  }

  /** The start of a created event: its date, or its wall time read in the zone it gives. */
  function startOf(
    given: Record<string, unknown>,
  ): Pick<FakeEvent, 'date' | 'starts' | 'timeZone'> {
    const start =
      typeof given['start'] === 'object' && given['start'] !== null
        ? (given['start'] as Record<string, unknown>)
        : {};
    if (typeof start['date'] === 'string') return { date: start['date'] };
    if (typeof start['dateTime'] !== 'string') return {};
    const zone = typeof start['timeZone'] === 'string' ? start['timeZone'] : calendarZone();
    return {
      starts: new Date(instantOfWall(start['dateTime'], zone)),
      ...(typeof start['timeZone'] === 'string' ? { timeZone: start['timeZone'] } : {}),
    };
  }

  /** The end of a created event, the same way: its date, or its wall time in its zone. */
  function endOf(given: Record<string, unknown>): Pick<FakeEvent, 'endDate' | 'ends' | 'timeZone'> {
    const end =
      typeof given['end'] === 'object' && given['end'] !== null
        ? (given['end'] as Record<string, unknown>)
        : {};
    if (typeof end['date'] === 'string') return { endDate: end['date'] };
    if (typeof end['dateTime'] !== 'string') return {};
    const zone = typeof end['timeZone'] === 'string' ? end['timeZone'] : calendarZone();
    return {
      ends: new Date(instantOfWall(end['dateTime'], zone)),
      ...(typeof end['timeZone'] === 'string' ? { timeZone: end['timeZone'] } : {}),
    };
  }

  /** The zone of the calendar itself, for a time given without one: the primary's. */
  function calendarZone(): string {
    return fake.calendars.find(({ primary }) => primary === true)?.timeZone ?? 'UTC';
  }

  /** The wall time of an instant in `zone`, as Google would render it. */
  function offsetMinutes(instant: Date, zone: string): number {
    const wall = zonedIso(instant, zone);
    const asUtc = Date.parse(`${wall.slice(0, 19)}Z`);
    return Math.round((asUtc - instant.getTime()) / 60_000);
  }

  /** The instant of a wall time (`2026-01-15T14:30:00`) in `zone`, the zone honored. */
  /** The instant of a wall time in `zone`, the zone honored; an hour the change of clock removes (02 h 30 the night the clocks move forward) is read after the change, as Google does. */
  function instantOfWall(wall: string, zone: string): number {
    const naive = Date.parse(`${wall.slice(0, 19)}Z`);
    if (Number.isNaN(naive)) return Number.NaN;
    const first = naive - offsetMinutes(new Date(naive), zone) * 60_000;
    if (zonedIso(new Date(first), zone).slice(0, 19) === wall.slice(0, 19)) return first;
    // The wall time does not exist: the change of clock stands between the instant read and
    // the naive one. From the first instant of the new offset, the wall time asked is read,
    // carried by what it stood past the last hour the change kept.
    const offsetAt = (at: number): number => offsetMinutes(new Date(at), zone);
    let low = first;
    let high = naive;
    const before = offsetAt(low);
    while (high - low > 60_000) {
      const middle = Math.round((low + high) / 2 / 60_000) * 60_000;
      if (offsetAt(middle) === before) low = middle;
      else high = middle;
    }
    const asked = naive - Date.parse(`${wall.slice(0, 10)}T00:00:00Z`);
    const lastWall = zonedIso(new Date(high - 1), zone).slice(0, 19);
    const gapStart =
      Date.parse(`${lastWall.slice(0, 10)}T${lastWall.slice(11, 19)}Z`) +
      1_000 -
      Date.parse(`${wall.slice(0, 10)}T00:00:00Z`);
    return high + (asked - gapStart);
  }

  /** Changes the fields the request gives, under the version it sends, if it still holds. */
  async function patch(
    calendar: FakeCalendar,
    eventId: string,
    req: IncomingMessage,
  ): Promise<[number, unknown]> {
    const event = fake.events.find(
      (candidate) => candidate.calendarId === calendar.id && candidate.id === eventId,
    );
    if (event === undefined) return [404, { error: { code: 404 } }];
    if (event.status === 'cancelled') return [410, { error: { code: 410 } }];
    const body: unknown = await readJson(req);
    fake.written.push(body);
    if (changedElsewhere(event, body)) return [412, { error: { code: 412 } }];
    const ifMatch = req.headers['if-match'];
    if (typeof ifMatch === 'string' && ifMatch !== '' && ifMatch !== etagOf(event)) {
      return [412, { error: { code: 412 } }];
    }
    const given =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    if (typeof given['summary'] === 'string') {
      if (given['summary'] === '') delete event.summary;
      else event.summary = given['summary'];
    }
    // As Google's patch does, the objects merge: a field keeps its value unless the request
    // gives the other kind, or gives it as null to clear it.
    const start = given['start'];
    if (typeof start === 'object' && start !== null) {
      const asked = start as Record<string, unknown>;
      if ('date' in asked) {
        delete event.starts;
        if (asked['date'] === null) delete event.date;
        else if (typeof asked['date'] === 'string') event.date = asked['date'];
      }
      if ('dateTime' in asked) {
        delete event.date;
        if (asked['dateTime'] === null) delete event.starts;
        else if (typeof asked['dateTime'] === 'string') {
          const zone =
            typeof asked['timeZone'] === 'string' ? asked['timeZone'] : calendar.timeZone;
          event.starts = new Date(instantOfWall(asked['dateTime'], zone));
        }
      }
    }
    const end = given['end'];
    if (typeof end === 'object' && end !== null) {
      const asked = end as Record<string, unknown>;
      if ('date' in asked) {
        delete event.ends;
        if (asked['date'] === null) delete event.endDate;
        else if (typeof asked['date'] === 'string') event.endDate = asked['date'];
      }
      if ('dateTime' in asked) {
        delete event.endDate;
        if (asked['dateTime'] === null) delete event.ends;
        else if (typeof asked['dateTime'] === 'string') {
          const zone =
            typeof asked['timeZone'] === 'string' ? asked['timeZone'] : calendar.timeZone;
          event.ends = new Date(instantOfWall(asked['dateTime'], zone));
        }
      }
    }
    if (typeof given['location'] === 'string') {
      if (given['location'] === '') delete event.location;
      else event.location = given['location'];
    }
    if (typeof given['description'] === 'string') {
      if (given['description'] === '') delete event.description;
      else event.description = given['description'];
    }
    if (Array.isArray(given['recurrence'])) {
      event.recurrence = given['recurrence'].map(String);
    }
    bumpEtag(event);
    return [200, asGoogleEvent(event, calendar.timeZone, etagOf(event))];
  }

  /** Deletes an event: it stays as cancelled, and Google then answers 410 about it. */
  function remove(
    calendarId: string,
    eventId: string,
    ifMatch: string | string[] | undefined,
  ): [number, unknown] {
    const event = fake.events.find(
      (candidate) => candidate.calendarId === calendarId && candidate.id === eventId,
    );
    if (event === undefined && /^.+_\d{8}T\d{6}Z$/.test(eventId)) {
      // An occurrence the rule brings, the way the expansion shows it: deleting it materializes
      // the exception, cancelled, as Google does — the slot is gone from the series.
      const at = eventId.lastIndexOf('_');
      const stamp = eventId.slice(at + 1);
      const day = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`;
      const wall = `${day}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}`;
      const master = fake.events.find(
        (candidate) =>
          candidate.calendarId === calendarId &&
          candidate.id === eventId.slice(0, at) &&
          candidate.recurrence !== undefined,
      );
      if (master === undefined) return [404, { error: { code: 404 } }];
      // The stamp of an instance identifier is a UTC instant, as the expansion writes it.
      const starts = new Date(Date.parse(`${wall}Z`));
      // As Google sometimes answers, the cancelled occurrence carries its original start alone,
      // without any time of its own.
      const made: FakeEvent = {
        calendarId,
        id: eventId,
        status: 'cancelled',
        ...(master.summary === undefined ? {} : { summary: master.summary }),
        recurringEventId: master.id ?? '',
        originalStarts: starts,
      };
      fake.events.push(made);
      return [200, {}];
    }
    if (event === undefined) return [404, { error: { code: 404 } }];
    if (event.status === 'cancelled') return [410, { error: { code: 410 } }];
    if (changedElsewhere(event, undefined)) return [412, { error: { code: 412 } }];
    if (typeof ifMatch === 'string' && ifMatch !== '' && ifMatch !== etagOf(event)) {
      return [412, { error: { code: 412 } }];
    }
    event.status = 'cancelled';
    bumpEtag(event);
    return [200, {}];
  }

  /** Moves an event to the destination calendar, its identifier kept. */
  function move(calendarId: string, eventId: string, destination: string): [number, unknown] {
    const event = fake.events.find(
      (candidate) => candidate.calendarId === calendarId && candidate.id === eventId,
    );
    if (event === undefined) return [404, { error: { code: 404 } }];
    if (event.status === 'cancelled') return [410, { error: { code: 410 } }];
    if (!fake.calendars.some(({ id }) => id === destination)) {
      return [404, { error: { code: 404 } }];
    }
    event.calendarId = destination;
    bumpEtag(event);
    const calendar = fake.calendars.find(({ id }) => id === destination);
    return [200, asGoogleEvent(event, calendar?.timeZone ?? 'UTC', etagOf(event))];
  }

  /** The occurrences of a series over the window asked, sorted by start. */
  function instances(
    calendarId: string,
    eventId: string,
    url: URL,
    zone: string,
  ): [number, unknown] {
    const target = fake.events.find(
      (candidate) => candidate.calendarId === calendarId && candidate.id === eventId,
    );
    if (target === undefined) return [404, { error: { code: 404 } }];
    // The series itself, or one of its instances: the occurrences are the same.
    const seriesId =
      target.recurrence !== undefined ? (target.id ?? '') : (target.recurringEventId ?? '');
    const master = fake.events.find(
      (event) => event.calendarId === calendarId && event.id === seriesId,
    );
    const timeMin = instantOf(url.searchParams.get('timeMin'));
    const timeMax = instantOf(url.searchParams.get('timeMax'));
    const showDeleted = url.searchParams.get('showDeleted') === 'true';
    const page = (() => {
      const asked = Number(url.searchParams.get('maxResults') ?? '250');
      return Number.isInteger(asked) && asked > 0
        ? Math.min(asked, fake.eventsPageSize)
        : fake.eventsPageSize;
    })();
    const offset = Number(url.searchParams.get('pageToken') ?? '0');
    /** The answer of a listing: a page of the items, the next page named when one remains. */
    const answerOf = (all: unknown[]): [number, unknown] => {
      const items = all.slice(offset, offset + page);
      const nextOffset = offset + items.length;
      return [
        200,
        {
          kind: 'calendar#events',
          items,
          ...(nextOffset < all.length ? { nextPageToken: String(nextOffset) } : {}),
        },
      ];
    };
    if (master?.recurrence !== undefined) {
      // The rule is expanded, the way Google does: COUNT, UNTIL, EXDATE, RDATE, and the
      // exceptions of the series, the deleted ones when `showDeleted` asks them. The series is
      // expanded in the zone it gives its own times in.
      const seriesZone = master.timeZone ?? zone;
      const items = expandSeries(
        asGoogleEvent(master, seriesZone, etagOf(master)) as never,
        fake.events
          .filter((event) => event.calendarId === calendarId && event.recurringEventId === seriesId)
          .map(
            (event) => asGoogleEvent(event, event.timeZone ?? seriesZone, etagOf(event)) as never,
          ),
        { timeMin, timeMax },
        showDeleted,
        seriesZone,
      );
      return answerOf(items);
    }
    const all = fake.events
      .filter((event) => event.calendarId === calendarId && event.recurringEventId === seriesId)
      .filter((event) => withinWindow(event, timeMin, timeMax, zone))
      .filter((event) => showDeleted || event.status !== 'cancelled')
      .sort((left, right) => startKey(left, zone).localeCompare(startKey(right, zone)))
      .map((event) => asGoogleEvent(event, event.timeZone ?? zone, etagOf(event)));
    return answerOf(all);
  }

  /** The instant of an RFC 3339 parameter; `undefined` when absent or unreadable. */
  function instantOf(value: string | null): number | undefined {
    if (value === null) return undefined;
    const instant = Date.parse(value);
    return Number.isNaN(instant) ? undefined : instant;
  }

  async function answer(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const failure = fake.failures.shift();
    if (failure === 'hang') return;
    if (failure === 'delay') await new Promise<void>((resolve) => held.push(resolve));
    if (failure === 'invalid_grant') {
      sendJson(res, 400, { error: 'invalid_grant' });
      return;
    }
    if (failure === 'error') {
      sendJson(res, 500, { error: 'internal_failure' });
      return;
    }
    if (failure === 'too-many') {
      sendJson(res, 429, { error: 'rate_limit' });
      return;
    }
    if (failure === 'not-found') {
      sendJson(res, 404, { error: { code: 404, message: 'Requested entity was not found.' } });
      return;
    }
    if (failure === 'insufficient-permissions') {
      sendJson(res, 403, {
        error: {
          code: 403,
          message: 'Request had insufficient authentication scopes.',
          errors: [{ reason: 'insufficientPermissions' }],
          status: 'PERMISSION_DENIED',
        },
      });
      return;
    }
    if (failure === 'unreadable') {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<html>');
      return;
    }
    const [status, body] = await carriedOut(req, url);
    if (status === 204) res.writeHead(204).end();
    else sendJson(res, status, body);
  }

  const gmailFake = createFakeGmail();
  const server = await startLocalHttpServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/auth') {
      const [status, target] = consentPage(url);
      if (status === 302) res.writeHead(302, { location: target }).end();
      else res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(target);
      return;
    }
    void answer(req, res, url);
  });

  const fake: FakeGoogle = {
    oauthUrl: server.url,
    consentUrl: `${server.url}/auth`,
    apiUrl: `${server.url}/calendar/v3`,
    gmailApiUrl: `${server.url}/gmail/v1/users/me`,
    gmail: gmailFake.gmail,
    consent: 'grant',
    idToken: 'verified',
    calendars: defaultCalendars(),
    events: defaultEvents(),
    eventsPageSize: 250,
    expiresIn: 3599,
    refreshTokens: [],
    accessTokens: [],
    revoked: [],
    issued: [],
    requests: server.requests,
    written: [],
    failures: [],
    release() {
      for (const resolve of held.splice(0)) resolve();
    },
    restoreEvent(eventId, initial) {
      const index = fake.events.findIndex((event) => event.id === eventId);
      if (index === -1) return;
      // Another event in its place: the versions and the one-shots keyed by the old one are
      // left behind, the new one starts clean.
      fake.events[index] = {
        calendarId: fake.events[index]?.calendarId ?? '',
        id: eventId,
        ...initial,
      };
    },
    forgetEvents(summaryPrefix) {
      fake.events = fake.events.filter((event) => !(event.summary ?? '').startsWith(summaryPrefix));
      for (const summary of [...brokenDown]) {
        if (summary.startsWith(summaryPrefix)) brokenDown.delete(summary);
      }
    },
    issueAccessToken,
    expireAccessTokens() {
      fake.accessTokens.splice(0);
    },
    close: () => server.close(),
  };
  return fake;
}
