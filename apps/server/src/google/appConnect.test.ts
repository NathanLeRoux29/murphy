import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FAKE_GOOGLE_CLIENT_ID,
  FAKE_GOOGLE_CLIENT_SECRET,
  FAKE_GOOGLE_EMAIL,
  startFakeGoogle,
  type FakeGoogle,
} from '../../test/fakeGoogle.js';
import { migrationsFolder } from '../../test/helpers.js';
import { createDb, type Db } from '../db/client.js';
import {
  appConnectReady,
  ATTEMPT_LIFETIME_MS,
  createAppConnect,
  MAX_ATTEMPTS,
  type AppConnect,
} from './appConnect.js';
import { createGoogleHttp } from './http.js';
import { CALENDAR_SCOPE, GMAIL_SCOPE } from './oauth.js';

const google = { clientId: FAKE_GOOGLE_CLIENT_ID, clientSecret: FAKE_GOOGLE_CLIENT_SECRET };
const REDIRECT = 'https://ton-pc.exemple.ts.net/google/callback';

describe('the attempts of the connection from the app', () => {
  let fake: FakeGoogle;
  let db: Db;
  let clock: number;
  let attempts: AppConnect;

  beforeEach(async () => {
    fake = await startFakeGoogle();
    db = createDb(':memory:', { migrationsFolder });
    clock = 1_000_000;
    attempts = createAppConnect({
      db,
      google,
      redirectUrl: REDIRECT,
      http: createGoogleHttp(),
      oauthUrl: fake.oauthUrl,
      consentUrl: fake.consentUrl,
      now: () => clock,
    });
  });
  afterEach(async () => {
    db.close();
    await fake.close();
  });

  /** What Google sends back to the callback for `address`: the query of its return address. */
  async function googleAnswer(address: string): Promise<URLSearchParams> {
    const back = await fetch(address, { redirect: 'manual' });
    const location = new URL(back.headers.get('location') ?? '');
    expect(`${location.origin}${location.pathname}`).toBe(REDIRECT);
    return location.searchParams;
  }

  it('starts an attempt: an id of its own, and the consent page sending back to the callback', () => {
    const { id, address } = attempts.start();
    expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const consent = new URL(address);
    expect(`${consent.origin}${consent.pathname}`).toBe(fake.consentUrl);
    expect(consent.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(consent.searchParams.get('code_challenge_method')).toBe('S256');
    expect(consent.searchParams.get('scope')).toBe(`${CALENDAR_SCOPE} ${GMAIL_SCOPE} openid email`);
    const state = consent.searchParams.get('state') ?? '';
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(state).not.toBe(id);
    expect(address).not.toContain(id);
    expect(attempts.outcome(id)).toBe('pending');
    expect(attempts.start().id).not.toBe(id);
  });

  it('exchanges the answer of Google once, and keeps its outcome for the app', async () => {
    const { id, address } = attempts.start();
    const answer = await googleAnswer(address);
    expect(await attempts.callback(answer)).toBe(id);
    expect(attempts.outcome(id)).toBe('connected');
    expect(db.googleConnection.get()).toMatchObject({
      refreshToken: fake.refreshTokens[0],
      email: FAKE_GOOGLE_EMAIL,
    });
    // Served once: the same answer again finds nothing, and changes nothing.
    expect(await attempts.callback(answer)).toBeUndefined();
    expect(attempts.outcome(id)).toBe('connected');
    expect(fake.refreshTokens).toHaveLength(1);
  });

  it('notes each outcome of the exchange: a refusal, the calendar unticked, Google refusing', async () => {
    fake.consent = 'deny';
    let started = attempts.start();
    expect(await attempts.callback(await googleAnswer(started.address))).toBe(started.id);
    expect(attempts.outcome(started.id)).toBe('denied');

    fake.consent = 'without-calendar';
    started = attempts.start();
    await attempts.callback(await googleAnswer(started.address));
    expect(attempts.outcome(started.id)).toBe('noCalendarRight');

    fake.consent = 'grant';
    fake.failures.push('invalid_grant');
    started = attempts.start();
    await attempts.callback(await googleAnswer(started.address));
    expect(attempts.outcome(started.id)).toBe('codeRefused');
    expect(db.googleConnection.get()).toBeUndefined();
  });

  it('keeps the former connection when the new one fails', async () => {
    db.googleConnection.save({ refreshToken: 'ancien', scope: CALENDAR_SCOPE });
    fake.consent = 'deny';
    const { address } = attempts.start();
    await attempts.callback(await googleAnswer(address));
    expect(db.googleConnection.get()?.refreshToken).toBe('ancien');
  });

  it('is pending while the exchange runs: served already, its outcome not known yet', async () => {
    fake.failures.push('delay');
    const { id, address } = attempts.start();
    const answer = await googleAnswer(address);
    const running = attempts.callback(answer);
    await expect
      .poll(() => fake.requests.filter((request) => request.path === '/token').length)
      .toBe(1);
    expect(attempts.outcome(id)).toBe('pending');
    expect(await attempts.callback(answer)).toBeUndefined();
    fake.release();
    expect(await running).toBe(id);
    expect(attempts.outcome(id)).toBe('connected');
  });

  it('settles an attempt whose exchange breaks unexpectedly: notStored, its place freed later', async () => {
    const { id, address } = attempts.start();
    const answer = await googleAnswer(address);
    // A query that breaks once the exchange reads it: a failure no outcome foresees.
    const breaking = new (class extends URLSearchParams {
      override get(name: string): string | null {
        if (name === 'state') return super.get(name);
        throw new Error('panne imprévue');
      }
    })(answer);
    expect(await attempts.callback(breaking)).toBe(id);
    expect(attempts.outcome(id)).toBe('notStored');
    expect(db.googleConnection.get()).toBeUndefined();
    clock += ATTEMPT_LIFETIME_MS;
    expect(attempts.outcome(id)).toBe('expired');
  });

  it.each([
    ['no state', new URLSearchParams({ code: 'faux-code' })],
    ['an unknown state', new URLSearchParams({ state: 'inconnu', code: 'faux-code' })],
    ['an empty state', new URLSearchParams({ state: '', code: 'faux-code' })],
  ])('finds nothing for %s, and asks Google nothing', async (_name, query) => {
    attempts.start();
    expect(await attempts.callback(query)).toBeUndefined();
    expect(fake.requests).toEqual([]);
  });

  it('forgets an attempt Google did not answer after 10 minutes', async () => {
    const { id, address } = attempts.start();
    const answer = await googleAnswer(address);
    clock += ATTEMPT_LIFETIME_MS - 1;
    expect(attempts.outcome(id)).toBe('pending');
    clock += 1;
    expect(attempts.outcome(id)).toBe('expired');
    expect(await attempts.callback(answer)).toBeUndefined();
    expect(fake.requests.filter((request) => request.path === '/token')).toEqual([]);
    expect(ATTEMPT_LIFETIME_MS).toBe(10 * 60_000);
  });

  it('keeps the outcome 10 minutes after it is known, then forgets it', async () => {
    const { id, address } = attempts.start();
    const answer = await googleAnswer(address);
    clock += 5 * 60_000;
    await attempts.callback(answer);
    clock += ATTEMPT_LIFETIME_MS - 1;
    expect(attempts.outcome(id)).toBe('connected');
    clock += 1;
    expect(attempts.outcome(id)).toBe('expired');
  });

  it('gives expired for an id it never gave', () => {
    expect(attempts.outcome('inconnu')).toBe('expired');
    expect(attempts.outcome('')).toBe('expired');
  });

  it('keeps 5 attempts at most: the oldest goes', async () => {
    const first = attempts.start();
    const answer = await googleAnswer(first.address);
    const others = Array.from({ length: MAX_ATTEMPTS }, () => {
      clock += 1;
      return attempts.start();
    });
    expect(MAX_ATTEMPTS).toBe(5);
    expect(attempts.outcome(first.id)).toBe('expired');
    expect(await attempts.callback(answer)).toBeUndefined();
    for (const other of others) expect(attempts.outcome(other.id)).toBe('pending');
  });
});

describe('appConnectReady', () => {
  it('holds with the client and the callback address, both', () => {
    expect(appConnectReady({ ...google, redirectUrl: REDIRECT })).toBe(true);
    expect(appConnectReady({ ...google, redirectUrl: null })).toBe(false);
    expect(appConnectReady(null)).toBe(false);
  });
});
