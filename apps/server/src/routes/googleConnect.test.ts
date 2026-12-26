import {
  apiErrorSchema,
  googleConnectAttemptResponseSchema,
  googleConnectResponseSchema,
  googleDisconnectResponseSchema,
} from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FAKE_GOOGLE_CALENDAR_SCOPE,
  FAKE_GOOGLE_CLIENT_ID,
  FAKE_GOOGLE_CLIENT_SECRET,
  FAKE_GOOGLE_EMAIL,
  startFakeGoogle,
  type FakeGoogle,
} from '../../test/fakeGoogle.js';
import { buildTestApp, type TestAppOverrides } from '../../test/helpers.js';
import { GMAIL_KEY } from '../db/settings.js';

const REDIRECT = 'https://ton-pc.exemple.ts.net/google/callback';
const GOOGLE_ENV = {
  GOOGLE_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET: FAKE_GOOGLE_CLIENT_SECRET,
  GOOGLE_REDIRECT_URL: REDIRECT,
};
const EXPIRED_PAGE =
  'Cette page de connexion n’est plus valable : recommence depuis l’appli Murphy.';

describe('the connection of Google from the app', () => {
  let fake: FakeGoogle;

  beforeEach(async () => {
    fake = await startFakeGoogle();
  });
  afterEach(() => fake.close());

  async function app(overrides: TestAppOverrides = {}) {
    const test = await buildTestApp({
      env: GOOGLE_ENV,
      google: { oauthUrl: fake.oauthUrl, apiUrl: fake.apiUrl, consentUrl: fake.consentUrl },
      ...overrides,
    });
    const { authHeaders } = test;
    return {
      ...test,
      async start() {
        const response = await test.app.inject({
          method: 'POST',
          url: '/google/connect',
          headers: authHeaders,
        });
        expect(response.statusCode).toBe(200);
        expect(response.headers['cache-control']).toBe('no-store');
        return googleConnectResponseSchema.parse(response.json());
      },
      async outcome(id: string) {
        const response = await test.app.inject({
          method: 'GET',
          url: `/google/connect/${encodeURIComponent(id)}`,
          headers: authHeaders,
        });
        expect(response.statusCode).toBe(200);
        return googleConnectAttemptResponseSchema.parse(response.json()).outcome;
      },
      /** The browser, back from Google: the callback, without the access code. */
      callback(search: string) {
        return test.app.inject({ method: 'GET', url: `/google/callback${search}` });
      },
      async disconnect() {
        const response = await test.app.inject({
          method: 'DELETE',
          url: '/google/connection',
          headers: authHeaders,
        });
        expect(response.statusCode).toBe(200);
        return googleDisconnectResponseSchema.parse(response.json()).result;
      },
    };
  }

  /** Where Google sends the browser back for `address`: the search of the callback. */
  async function googleAnswer(address: string): Promise<string> {
    const back = await fetch(address, { redirect: 'manual' });
    const location = new URL(back.headers.get('location') ?? '');
    expect(`${location.origin}${location.pathname}`).toBe(REDIRECT);
    return location.search;
  }

  it('connects: the consent page, the callback, back to the app with the id of the attempt only', async () => {
    const test = await app();
    const { id, address } = await test.start();
    expect(new URL(address).searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(await test.outcome(id)).toBe('pending');

    const search = await googleAnswer(address);
    const back = await test.callback(search);
    expect(back.statusCode).toBe(302);
    expect(back.headers.location).toBe(`murphy://google?attempt=${id}`);
    expect(back.headers['cache-control']).toBe('no-store');
    expect(back.headers['referrer-policy']).toBe('no-referrer');
    const state = new URLSearchParams(search).get('state') ?? '';
    for (const secret of [...fake.issued, state])
      expect(back.headers.location).not.toContain(secret);

    expect(await test.outcome(id)).toBe('connected');
    expect(test.db.googleConnection.get()).toMatchObject({
      refreshToken: fake.refreshTokens[0],
      email: FAKE_GOOGLE_EMAIL,
    });
    const status = await test.app.inject({
      method: 'GET',
      url: '/google/status',
      headers: test.authHeaders,
    });
    expect(status.json()).toMatchObject({
      state: 'connected',
      email: FAKE_GOOGLE_EMAIL,
      appConnect: true,
    });
  });

  it('notes a refusal on the consent page, stores nothing, and still sends back to the app', async () => {
    fake.consent = 'deny';
    const test = await app();
    const { id, address } = await test.start();
    const back = await test.callback(await googleAnswer(address));
    expect(back.statusCode).toBe(302);
    expect(back.headers.location).toBe(`murphy://google?attempt=${id}`);
    expect(await test.outcome(id)).toBe('denied');
    expect(test.db.googleConnection.get()).toBeUndefined();
  });

  it('stores nothing without the calendar right', async () => {
    fake.consent = 'without-calendar';
    const test = await app();
    const { id, address } = await test.start();
    await test.callback(await googleAnswer(address));
    expect(await test.outcome(id)).toBe('noCalendarRight');
    expect(test.db.googleConnection.get()).toBeUndefined();
  });

  it('keeps the address of the account only when Google verified it', async () => {
    fake.idToken = 'unverified';
    const test = await app();
    const { id, address } = await test.start();
    await test.callback(await googleAnswer(address));
    expect(await test.outcome(id)).toBe('connected');
    expect(test.db.googleConnection.get()?.email).toBeNull();
  });

  it.each([
    ['an unknown state', '?state=inconnu&code=faux'],
    ['no state', '?code=faux'],
    ['no query at all', ''],
  ])('answers 404 and a page to start again for %s', async (_name, search) => {
    const test = await app();
    await test.start();
    const page = await test.callback(search);
    expect(page.statusCode).toBe(404);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.headers['referrer-policy']).toBe('no-referrer');
    expect(page.headers['x-content-type-options']).toBe('nosniff');
    expect(page.headers['content-security-policy']).toBe("default-src 'none'");
    expect(page.body).toContain(EXPIRED_PAGE);
    expect(fake.requests).toEqual([]);
  });

  it('serves a page of return once only', async () => {
    const test = await app();
    const { address } = await test.start();
    const search = await googleAnswer(address);
    expect((await test.callback(search)).statusCode).toBe(302);
    const again = await test.callback(search);
    expect(again.statusCode).toBe(404);
    expect(again.body).toContain(EXPIRED_PAGE);
  });

  it('gives expired for an attempt it does not know, never 404', async () => {
    const test = await app();
    expect(await test.outcome('inconnue')).toBe('expired');
  });

  it('asks for the access code everywhere but the callback', async () => {
    const test = await app();
    for (const [method, url] of [
      ['POST', '/google/connect'],
      ['GET', '/google/connect/une-tentative'],
      ['DELETE', '/google/connection'],
      ['HEAD', '/google/callback?state=x'],
      ['POST', '/google/callback?state=x'],
    ] as const) {
      expect((await test.app.inject({ method, url })).statusCode, `${method} ${url}`).toBe(401);
    }
    expect((await test.callback('?state=x')).statusCode).toBe(404);
  });

  it.each([
    [
      'without GOOGLE_REDIRECT_URL',
      { GOOGLE_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET: FAKE_GOOGLE_CLIENT_SECRET },
    ],
    ['without the Google client', {}],
  ])('refuses to start %s: 409 not_configured', async (_name, env) => {
    const test = await app({ env });
    const response = await test.app.inject({
      method: 'POST',
      url: '/google/connect',
      headers: test.authHeaders,
    });
    expect(response.statusCode).toBe(409);
    const { error } = apiErrorSchema.parse(response.json());
    expect(error).toMatchObject({ code: 'conflict', reason: 'not_configured' });
    expect(await test.outcome('inconnue')).toBe('expired');
    expect((await test.callback('?state=x&code=y')).statusCode).toBe(404);
  });

  it('starts 10 attempts a minute at most', async () => {
    const test = await app();
    for (let i = 0; i < 10; i += 1) await test.start();
    const response = await test.app.inject({
      method: 'POST',
      url: '/google/connect',
      headers: test.authHeaders,
    });
    expect(response.statusCode).toBe(429);
  });

  it('answers the callback 30 times a minute at most', async () => {
    const test = await app();
    for (let i = 0; i < 30; i += 1) expect((await test.callback('?state=x')).statusCode).toBe(404);
    expect((await test.callback('?state=x')).statusCode).toBe(429);
  });

  it('never writes the code nor the state of Google in the log', async () => {
    const lines: string[] = [];
    const test = await app({
      logLevel: 'trace',
      loggerStream: { write: (line: string) => lines.push(line) },
    });
    const { address } = await test.start();
    const search = await googleAnswer(address);
    await test.callback(search);
    await test.callback(search);
    const state = new URLSearchParams(search).get('state') ?? '';
    const code = new URLSearchParams(search).get('code') ?? '';
    expect(code).not.toBe('');
    const log = lines.join('');
    expect(log).toContain('/google/callback');
    for (const secret of [...fake.issued, state, code, FAKE_GOOGLE_CLIENT_SECRET]) {
      expect(log).not.toContain(secret);
    }
  });

  describe('DELETE /google/connection', () => {
    function save(test: Awaited<ReturnType<typeof app>>): void {
      test.db.googleConnection.save({
        refreshToken: 'faux-rafraichir',
        scope: FAKE_GOOGLE_CALENDAR_SCOPE,
      });
    }

    it('revokes the access at Google, then forgets it', async () => {
      const test = await app();
      fake.refreshTokens.push('faux-rafraichir');
      save(test);
      test.db.settings.put(GMAIL_KEY, JSON.stringify({ alerts: true }));
      expect(await test.disconnect()).toBe('revoked');
      expect(fake.revoked).toEqual(['faux-rafraichir']);
      expect(test.db.googleConnection.get()).toBeUndefined();
      const status = await test.app.inject({
        method: 'GET',
        url: '/google/status',
        headers: test.authHeaders,
      });
      expect(status.json()).toMatchObject({ state: 'disconnected', mailAlerts: false });
    });

    it('says alreadyGone when Google had already withdrawn it (400)', async () => {
      const test = await app();
      save(test);
      expect(await test.disconnect()).toBe('alreadyGone');
      expect(test.db.googleConnection.get()).toBeUndefined();
    });

    it('forgets it all the same when Google is down, and says failed', async () => {
      const test = await app();
      fake.refreshTokens.push('faux-rafraichir');
      save(test);
      fake.failures.push('error');
      expect(await test.disconnect()).toBe('failed');
      expect(test.db.googleConnection.get()).toBeUndefined();
    });

    it('says none when there was no connection', async () => {
      const test = await app();
      expect(await test.disconnect()).toBe('none');
      expect(fake.requests).toEqual([]);
    });

    it('disconnects even without GOOGLE_REDIRECT_URL, like the command', async () => {
      const test = await app({
        env: {
          GOOGLE_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID,
          GOOGLE_CLIENT_SECRET: FAKE_GOOGLE_CLIENT_SECRET,
        },
      });
      fake.refreshTokens.push('faux-rafraichir');
      save(test);
      expect(await test.disconnect()).toBe('revoked');
    });
  });
});
