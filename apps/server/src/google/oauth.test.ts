import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FAKE_GOOGLE_CALENDAR_SCOPE,
  FAKE_GOOGLE_CLIENT_ID,
  FAKE_GOOGLE_CLIENT_SECRET,
  FAKE_GOOGLE_GMAIL_SCOPE,
  startFakeGoogle,
  type FakeGoogle,
} from '../../test/fakeGoogle.js';
import { createGoogleHttp, GoogleError } from './http.js';
import {
  CALENDAR_SCOPE,
  consentAddress,
  GMAIL_SCOPE,
  grantedRights,
  createGoogleOAuth,
  createPkce,
  GOOGLE_CONSENT_URL,
  GOOGLE_OAUTH_URL,
  newState,
  revokeGoogleToken,
  type GoogleOAuth,
} from './oauth.js';

const REDIRECT = 'http://127.0.0.1:9';
const google = { clientId: FAKE_GOOGLE_CLIENT_ID, clientSecret: FAKE_GOOGLE_CLIENT_SECRET };

describe('PKCE and state', () => {
  it('draws a verifier of 43 characters at least, and its S256 challenge', () => {
    const { verifier, challenge } = createPkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
    expect(createPkce().verifier).not.toBe(verifier);
  });

  it('draws a new state each time, long enough not to be guessed', () => {
    const state = newState();
    expect(state).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(newState()).not.toBe(state);
  });
});

describe('grantedRights', () => {
  it('reads the calendar and Gmail rights out of the scope stored', () => {
    expect(grantedRights(`${CALENDAR_SCOPE} ${GMAIL_SCOPE}`)).toEqual({
      calendar: true,
      gmail: true,
    });
    expect(grantedRights(CALENDAR_SCOPE)).toEqual({ calendar: true, gmail: false });
    expect(grantedRights(`openid ${GMAIL_SCOPE}`)).toEqual({ calendar: false, gmail: true });
    expect(grantedRights('')).toEqual({ calendar: false, gmail: false });
  });

  it('wants the exact rights, not a longer one that starts the same', () => {
    expect(
      grantedRights(
        'https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/gmail.modify.extra',
      ),
    ).toEqual({ calendar: false, gmail: false });
  });
});

describe('the consent address', () => {
  it("asks Google's page for a code, the calendar and Gmail rights, offline access, with PKCE and the state", () => {
    const address = new URL(
      consentAddress({
        clientId: 'client',
        redirectUri: REDIRECT,
        challenge: 'defi',
        state: 'etat',
      }),
    );
    expect(`${address.origin}${address.pathname}`).toBe(GOOGLE_CONSENT_URL);
    expect(Object.fromEntries(address.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'client',
      redirect_uri: REDIRECT,
      scope: `${CALENDAR_SCOPE} ${GMAIL_SCOPE}`,
      access_type: 'offline',
      prompt: 'consent',
      code_challenge: 'defi',
      code_challenge_method: 'S256',
      state: 'etat',
    });
    expect(CALENDAR_SCOPE).toBe('https://www.googleapis.com/auth/calendar');
    // Read, compose, send and tidy up; never delete for good (that takes https://mail.google.com/).
    expect(GMAIL_SCOPE).toBe('https://www.googleapis.com/auth/gmail.modify');
  });

  it('uses the consent page given', () => {
    const address = consentAddress({
      consentUrl: 'http://127.0.0.1:9/auth',
      clientId: 'client',
      redirectUri: REDIRECT,
      challenge: 'defi',
      state: 'etat',
    });
    expect(address.startsWith('http://127.0.0.1:9/auth?')).toBe(true);
  });

  it("points at Google's own endpoints by default", () => {
    expect(GOOGLE_CONSENT_URL).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(GOOGLE_OAUTH_URL).toBe('https://oauth2.googleapis.com');
  });
});

describe('the OAuth client', () => {
  let fake: FakeGoogle;
  let oauth: GoogleOAuth;
  const signal = new AbortController().signal;

  beforeEach(async () => {
    fake = await startFakeGoogle();
    oauth = createGoogleOAuth({ google, http: createGoogleHttp(), oauthUrl: fake.oauthUrl });
  });
  afterEach(() => fake.close());

  /** Goes through the fake consent page: the code it gives for `challenge`. */
  async function codeFor(challenge: string): Promise<string> {
    const address = consentAddress({
      consentUrl: fake.consentUrl,
      clientId: FAKE_GOOGLE_CLIENT_ID,
      redirectUri: REDIRECT,
      challenge,
      state: 'etat',
    });
    const back = await fetch(address, { redirect: 'manual' });
    return new URL(back.headers.get('location') ?? '').searchParams.get('code') ?? '';
  }

  it('exchanges the code for a refresh token and the rights granted', async () => {
    const { verifier, challenge } = createPkce();
    const code = await codeFor(challenge);
    const exchanged = await oauth.exchangeCode({ code, verifier, redirectUri: REDIRECT }, signal);
    expect(exchanged).toEqual({
      refreshToken: fake.refreshTokens[0],
      scopes: [FAKE_GOOGLE_CALENDAR_SCOPE, FAKE_GOOGLE_GMAIL_SCOPE],
    });
    const sent = fake.requests.at(-1);
    expect(sent?.method).toBe('POST');
    expect(sent?.path).toBe('/token');
  });

  it('gives no refresh token when Google gave none', async () => {
    fake.consent = 'without-refresh-token';
    const { verifier, challenge } = createPkce();
    const code = await codeFor(challenge);
    await expect(
      oauth.exchangeCode({ code, verifier, redirectUri: REDIRECT }, signal),
    ).resolves.toEqual({
      refreshToken: null,
      scopes: [FAKE_GOOGLE_CALENDAR_SCOPE, FAKE_GOOGLE_GMAIL_SCOPE],
    });
  });

  it('fails as disconnected with a wrong verifier: invalid_grant', async () => {
    const { challenge } = createPkce();
    const code = await codeFor(challenge);
    const error: unknown = await oauth
      .exchangeCode({ code, verifier: createPkce().verifier, redirectUri: REDIRECT }, signal)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GoogleError);
    expect(error).toMatchObject({ reason: 'disconnected' });
  });

  it('refreshes an access token, with its lifetime in milliseconds', async () => {
    fake.refreshTokens.push('rafraichir');
    const refreshed = await oauth.refresh('rafraichir', signal);
    expect(refreshed).toEqual({ accessToken: fake.accessTokens[0], expiresInMs: 3_599_000 });
  });

  it('fails as disconnected when the refresh token was revoked', async () => {
    await expect(oauth.refresh('revoque', signal)).rejects.toMatchObject({
      reason: 'disconnected',
    });
  });

  it('fails as unreadable on an answer without an access token', async () => {
    fake.failures.push('unreadable');
    await expect(oauth.refresh('rafraichir', signal)).rejects.toMatchObject({
      reason: 'unreadable',
    });
  });

  it('revokes a token, without the client', async () => {
    fake.refreshTokens.push('rafraichir');
    const http = createGoogleHttp();
    await revokeGoogleToken({ http, oauthUrl: fake.oauthUrl }, 'rafraichir', signal);
    expect(fake.revoked).toEqual(['rafraichir']);
    expect(fake.requests.at(-1)?.path).toBe('/revoke');
  });

  it('fails a revocation Google refuses', async () => {
    const http = createGoogleHttp();
    await expect(
      revokeGoogleToken({ http, oauthUrl: fake.oauthUrl }, 'inconnu', signal),
    ).rejects.toMatchObject({ reason: 'unavailable' });
  });
});
