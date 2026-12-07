import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { startLocalHttpServer, type RecordedRequest } from './httpServer.js';

/** The OAuth client of the fake Google: test values, never real ones. */
export const FAKE_GOOGLE_CLIENT_ID = 'client-de-test.apps.exemple';
export const FAKE_GOOGLE_CLIENT_SECRET = 'secret-de-test-google';

/** The right Murphy asks for: reading and writing the calendars. */
export const FAKE_GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar';

/** A calendar of the owner's list, as the API gives it. */
interface FakeCalendar {
  id: string;
  summary: string;
  summaryOverride?: string;
  primary?: boolean;
  accessRole: 'freeBusyReader' | 'reader' | 'writer' | 'owner';
  timeZone: string;
}

/**
 * What the consent page does: grant the right asked, refuse (`access_denied`), grant another
 * right only (the owner unticked the calendar), or grant it without any refresh token.
 */
type FakeConsent = 'grant' | 'deny' | 'without-calendar' | 'without-refresh-token';

/**
 * How the next request goes wrong (the consent page aside): `invalid_grant` (a 400 as the token
 * endpoint gives it), an error answer, no answer at all, an answer that is no JSON, an answer
 * held until `release()`, or a 429 (`too-many`, another 4xx than 400).
 */
type FakeGoogleFailure = 'invalid_grant' | 'error' | 'hang' | 'unreadable' | 'delay' | 'too-many';

/** A code the consent page gave, waiting for its exchange. */
interface PendingCode {
  challenge: string;
  redirectUri: string;
  scope: string;
  withRefreshToken: boolean;
}

export interface FakeGoogle {
  /** The base of its OAuth endpoints (`/token`, `/revoke`), instead of Google's. */
  oauthUrl: string;
  /** Its consent page, instead of Google's. */
  consentUrl: string;
  /** The base of its calendar API, instead of Google's. */
  apiUrl: string;
  consent: FakeConsent;
  /** The owner's calendars. */
  calendars: FakeCalendar[];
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
  /** The failures of the next requests, one per request, in order: `undefined` lets one through. */
  failures: (FakeGoogleFailure | undefined)[];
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

const defaultCalendars = (): FakeCalendar[] => [
  {
    id: 'proprietaire@exemple.test',
    summary: 'proprietaire@exemple.test',
    summaryOverride: 'Perso',
    primary: true,
    accessRole: 'owner',
    timeZone: 'Europe/Paris',
  },
  {
    id: 'famille@group.calendar.exemple.test',
    summary: 'Famille',
    accessRole: 'writer',
    timeZone: 'Europe/Paris',
  },
  {
    id: 'anniversaires@group.v.calendar.exemple.test',
    summary: 'Anniversaires',
    accessRole: 'reader',
    timeZone: 'Europe/Paris',
  },
];

/**
 * A Google that runs on a local port, for the tests and the end-to-end server: the CI never
 * reaches the real one. It knows:
 * - `GET /auth`, the consent page: checks the parameters Murphy sends (PKCE `S256`, offline
 *   access, local address), then sends the browser back to `redirect_uri` with a code and the
 *   `state`, or `error=access_denied` (`consent`);
 * - `POST /token`: exchanges a code once against its PKCE verifier, or refreshes a valid refresh
 *   token; `invalid_grant` otherwise, `invalid_client` without the right client;
 * - `POST /revoke`: revokes a refresh token;
 * - `GET /calendar/v3/users/me/calendarList`: the calendars, with a valid access token.
 *
 * Plain code, without vitest: the e2e server runs outside.
 */
export async function startFakeGoogle(): Promise<FakeGoogle> {
  const codes = new Map<string, PendingCode>();
  const held: (() => void)[] = [];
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
      /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(redirectUri);
    if (!valid) return [400, 'Requête de consentement invalide.'];
    const back = new URL(redirectUri);
    back.searchParams.set('state', query.get('state') ?? '');
    if (fake.consent === 'deny') {
      back.searchParams.set('error', 'access_denied');
      return [302, back.toString()];
    }
    const code = next('faux-code');
    const scope = fake.consent === 'without-calendar' ? 'openid' : FAKE_GOOGLE_CALENDAR_SCOPE;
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
      },
    ];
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
    if (req.method === 'GET' && url.pathname === '/calendar/v3/users/me/calendarList') {
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
      if (!fake.accessTokens.includes(bearer)) return [401, { error: { code: 401 } }];
      return [200, { kind: 'calendar#calendarList', items: fake.calendars }];
    }
    return [404, { error: 'not_found' }];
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
    if (failure === 'unreadable') {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<html>');
      return;
    }
    const [status, body] = await carriedOut(req, url);
    sendJson(res, status, body);
  }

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
    consent: 'grant',
    calendars: defaultCalendars(),
    expiresIn: 3599,
    refreshTokens: [],
    accessTokens: [],
    revoked: [],
    issued: [],
    requests: server.requests,
    failures: [],
    release() {
      for (const resolve of held.splice(0)) resolve();
    },
    issueAccessToken,
    expireAccessTokens() {
      fake.accessTokens.splice(0);
    },
    close: () => server.close(),
  };
  return fake;
}
