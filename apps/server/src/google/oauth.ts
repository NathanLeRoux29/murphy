import { createHash, randomBytes } from 'node:crypto';
import { boolean, number, object, string, unknown } from 'zod';

import type { GoogleHttp } from './http.js';

/** The right to read and write the owner's calendars. */
export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar';

/**
 * The right to read, write, send and tidy up the owner's mails (labels, trash). It excludes the
 * deletion for good, which takes `https://mail.google.com/`: Murphy never asks for that one.
 */
export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';

/**
 * Asked along with the rights: Google then gives an `id_token` holding the address of the
 * account, shown in the Settings. Not rights of Murphy: `grantedRights` ignores them.
 */
const IDENTITY_SCOPES = 'openid email';

/** The rights a connection holds, read out of the scope Google granted (space-separated). */
export function grantedRights(scope: string): { calendar: boolean; gmail: boolean } {
  const granted = new Set(scope.split(' '));
  return { calendar: granted.has(CALENDAR_SCOPE), gmail: granted.has(GMAIL_SCOPE) };
}

/** Google's consent page, unless a test gives its fake's. */
export const GOOGLE_CONSENT_URL = 'https://accounts.google.com/o/oauth2/v2/auth';

/** The base of Google's token and revocation endpoints, unless a test gives its fake's. */
export const GOOGLE_OAUTH_URL = 'https://oauth2.googleapis.com';

/** The OAuth client of the config (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`). */
export interface GoogleClient {
  readonly clientId: string;
  readonly clientSecret: string;
}

/**
 * A PKCE pair (RFC 7636): a verifier of 43 characters drawn at random (32 bytes, base64url), and
 * its `S256` challenge, the one the consent page gets.
 */
export function createPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/** The `state` of one consent, drawn at random: the answer must bring it back. */
export function newState(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * The address of Google's consent page for the calendar and Gmail rights, and the address of the
 * account, with PKCE and `state`. Google shows one box per right: the owner may untick Gmail and
 * keep the calendar.
 */
export function consentAddress({
  consentUrl = GOOGLE_CONSENT_URL,
  clientId,
  redirectUri,
  challenge,
  state,
}: {
  consentUrl?: string;
  clientId: string;
  redirectUri: string;
  challenge: string;
  state: string;
}): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: `${CALENDAR_SCOPE} ${GMAIL_SCOPE} ${IDENTITY_SCOPES}`,
    // A refresh token, every time: `prompt=consent` makes Google give a new one at each connection.
    access_type: 'offline',
    prompt: 'consent',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  });
  return `${consentUrl}?${query.toString()}`;
}

const exchangeSchema = object({
  refresh_token: string().min(1).optional(),
  scope: string().default(''),
  // Read apart, leniently: without it, or unreadable, the connection works all the same.
  id_token: unknown().optional(),
});

/** What the payload of an `id_token` holds of the account, when Google verified the address. */
const verifiedEmailSchema = object({
  email: string().min(1).max(320),
  email_verified: boolean().refine((verified) => verified),
});

/**
 * The address of the account in the payload of `idToken`, when Google verified it; `null` for
 * anything else. The signature is not checked: the token comes straight from Google's token
 * endpoint, over TLS, in the answer to the exchange of the code.
 */
export function accountEmail(idToken: unknown): string | null {
  if (typeof idToken !== 'string') return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const verified = verifiedEmailSchema.safeParse(payload);
  return verified.success ? verified.data.email : null;
}

const refreshSchema = object({
  access_token: string().min(1),
  expires_in: number().positive(),
});

export interface GoogleOAuth {
  /**
   * Exchanges the code of the consent for a refresh token (`null` when Google gave none), the
   * rights granted and the address of the account (`null` when unknown or not verified). A wrong
   * or expired code, or a wrong verifier, fails as `disconnected`.
   */
  exchangeCode(
    exchange: { code: string; verifier: string; redirectUri: string },
    signal: AbortSignal,
  ): Promise<{ refreshToken: string | null; scopes: string[]; email: string | null }>;
  /** A new access token and its lifetime; `disconnected` when Google refused the refresh token. */
  refresh(
    refreshToken: string,
    signal: AbortSignal,
  ): Promise<{ accessToken: string; expiresInMs: number }>;
}

/**
 * Revokes `token` at Google: the access it gave ends. Needs no client: `google:disconnect` works
 * even once `GOOGLE_CLIENT_ID` and its secret are gone. The token goes in the body only.
 */
export function revokeGoogleToken(
  { http, oauthUrl = GOOGLE_OAUTH_URL }: { http: GoogleHttp; oauthUrl?: string | undefined },
  token: string,
  signal: AbortSignal,
): Promise<void> {
  return http.send({ url: `${oauthUrl}/revoke`, form: { token } }, signal);
}

/**
 * Google's OAuth endpoints, for the client of the config. The secret and the tokens go in the
 * body of the requests only, never in an address, a log or an error.
 */
export function createGoogleOAuth({
  google,
  http,
  oauthUrl = GOOGLE_OAUTH_URL,
}: {
  google: GoogleClient;
  http: GoogleHttp;
  oauthUrl?: string;
}): GoogleOAuth {
  const client = { client_id: google.clientId, client_secret: google.clientSecret };
  const tokenUrl = `${oauthUrl}/token`;
  return {
    async exchangeCode({ code, verifier, redirectUri }, signal) {
      const answer = await http.json(
        {
          url: tokenUrl,
          form: {
            ...client,
            grant_type: 'authorization_code',
            code,
            code_verifier: verifier,
            redirect_uri: redirectUri,
          },
        },
        exchangeSchema,
        signal,
      );
      return {
        refreshToken: answer.refresh_token ?? null,
        scopes: answer.scope.split(' ').filter((scope) => scope !== ''),
        email: accountEmail(answer.id_token),
      };
    },
    async refresh(refreshToken, signal) {
      const answer = await http.json(
        {
          url: tokenUrl,
          form: { ...client, grant_type: 'refresh_token', refresh_token: refreshToken },
        },
        refreshSchema,
        signal,
      );
      return { accessToken: answer.access_token, expiresInMs: answer.expires_in * 1000 };
    },
  };
}
