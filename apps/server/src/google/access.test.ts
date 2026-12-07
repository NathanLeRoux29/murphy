import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FAKE_GOOGLE_CLIENT_ID,
  FAKE_GOOGLE_CLIENT_SECRET,
  startFakeGoogle,
  type FakeGoogle,
} from '../../test/fakeGoogle.js';
import { migrationsFolder } from '../../test/helpers.js';
import { createDb, type Db } from '../db/client.js';
import { createGoogleAccess, type GoogleAccess } from './access.js';
import { GoogleError } from './http.js';
import { CALENDAR_SCOPE } from './oauth.js';

const google = { clientId: FAKE_GOOGLE_CLIENT_ID, clientSecret: FAKE_GOOGLE_CLIENT_SECRET };

describe('the access tokens of the calendar', () => {
  let fake: FakeGoogle;
  let db: Db;
  let clock: number;
  let warnings: string[];
  let access: GoogleAccess;
  const signal = new AbortController().signal;

  beforeEach(async () => {
    fake = await startFakeGoogle();
    clock = 1_000_000;
    db = createDb(':memory:', { migrationsFolder, now: () => clock });
    warnings = [];
    access = createGoogleAccess({
      db,
      google,
      oauthUrl: fake.oauthUrl,
      now: () => clock,
      log: { warn: (message) => warnings.push(message) },
    });
  });
  afterEach(async () => {
    db.close();
    await fake.close();
  });

  /** Connects the calendar with a refresh token the fake Google knows. */
  function connect(refreshToken = 'faux-rafraichir-a'): string {
    fake.refreshTokens.push(refreshToken);
    db.googleConnection.save({ refreshToken, scope: CALENDAR_SCOPE });
    return refreshToken;
  }

  const tokenRequests = () => fake.requests.filter((request) => request.path === '/token').length;

  it('fails as disconnected without a connection, without asking Google', async () => {
    const error: unknown = await access.accessToken(signal).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GoogleError);
    expect(error).toMatchObject({ reason: 'disconnected' });
    expect(fake.requests).toEqual([]);
  });

  it('fails as disconnected once the connection expired, without asking Google', async () => {
    db.googleConnection.markExpired(connect());
    await expect(access.accessToken(signal)).rejects.toMatchObject({ reason: 'disconnected' });
    expect(fake.requests).toEqual([]);
  });

  it('gets an access token, then keeps it while it lasts', async () => {
    connect();
    const first = await access.accessToken(signal);
    expect(first).toBe(fake.accessTokens[0]);
    expect(await access.accessToken(signal)).toBe(first);
    expect(tokenRequests()).toBe(1);
  });

  it('renews it one minute before it expires', async () => {
    connect();
    const first = await access.accessToken(signal);
    // 3599 s of life: kept until one minute before its end.
    clock += 3_599_000 - 60_000 - 1;
    expect(await access.accessToken(signal)).toBe(first);
    clock += 1;
    const second = await access.accessToken(signal);
    expect(second).not.toBe(first);
    expect(tokenRequests()).toBe(2);
  });

  it('shares one renewal between two calls at the same time', async () => {
    connect();
    const [first, second] = await Promise.all([
      access.accessToken(signal),
      access.accessToken(signal),
    ]);
    expect(first).toBe(second);
    expect(tokenRequests()).toBe(1);
  });

  it('lets a caller give up without stopping the renewal the others wait for', async () => {
    connect();
    fake.failures.push('delay');
    const controller = new AbortController();
    const reason = new Error('assez attendu');
    const leaving = access.accessToken(controller.signal).catch((caught: unknown) => caught);
    const staying = access.accessToken(signal);
    await expect.poll(() => fake.requests.length).toBe(1);
    controller.abort(reason);
    expect(await leaving).toBe(reason);
    fake.release();
    expect(await staying).toBe(fake.accessTokens[0]);
  });

  it('rejects at once with the reason of a signal already aborted', async () => {
    connect();
    const controller = new AbortController();
    const reason = new Error('déjà fini');
    controller.abort(reason);
    await expect(access.accessToken(controller.signal)).rejects.toBe(reason);
  });

  it('marks the connection expired on invalid_grant, with a log line without the token', async () => {
    const refreshToken = connect();
    fake.refreshTokens.splice(0);
    const error: unknown = await access.accessToken(signal).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ reason: 'disconnected' });
    expect(db.googleConnection.get()?.state).toBe('expired');
    expect(warnings).toEqual(['google calendar connection expired']);
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(refreshToken);
    // Expired: Google is not asked again.
    await expect(access.accessToken(signal)).rejects.toMatchObject({ reason: 'disconnected' });
    expect(tokenRequests()).toBe(1);
  });

  it.each([
    ['an error answer', 'error', 'unavailable'],
    ['an unreadable answer', 'unreadable', 'unreadable'],
  ] as const)('leaves the connection alone on %s', async (_, failure, reason) => {
    connect();
    fake.failures.push(failure);
    await expect(access.accessToken(signal)).rejects.toMatchObject({ reason });
    expect(db.googleConnection.get()?.state).toBe('connected');
    expect(warnings).toEqual([]);
    // The next call tries again.
    expect(await access.accessToken(signal)).toBe(fake.accessTokens[0]);
  });

  it('forgets the token kept once the owner connects again, without a restart', async () => {
    connect('faux-rafraichir-a');
    const first = await access.accessToken(signal);
    connect('faux-rafraichir-b');
    const second = await access.accessToken(signal);
    expect(second).not.toBe(first);
    const lastToken = fake.requests.filter((request) => request.path === '/token');
    expect(lastToken).toHaveLength(2);
  });

  it('uses the token kept no more once the connection is removed', async () => {
    connect();
    await access.accessToken(signal);
    db.googleConnection.remove();
    await expect(access.accessToken(signal)).rejects.toMatchObject({ reason: 'disconnected' });
  });

  it('does not mark a new connection expired when the old token fails during the renewal', async () => {
    connect('faux-rafraichir-a');
    fake.refreshTokens.splice(0);
    fake.failures.push('delay');
    const attempt = access.accessToken(signal).catch((caught: unknown) => caught);
    await expect.poll(() => fake.requests.length).toBe(1);
    connect('faux-rafraichir-b');
    fake.release();
    expect(await attempt).toMatchObject({ reason: 'disconnected' });
    expect(db.googleConnection.get()).toMatchObject({
      refreshToken: 'faux-rafraichir-b',
      state: 'connected',
    });
  });

  it('does not let a renewal of a connection since replaced overwrite the token kept', async () => {
    connect('faux-rafraichir-a');
    fake.failures.push('delay'); // the renewal for a is held at the fake
    const stale = access.accessToken(signal).catch((caught: unknown) => caught);
    await expect.poll(() => fake.requests.length).toBe(1);
    connect('faux-rafraichir-b');
    const second = await access.accessToken(signal); // renewed for b at once
    expect(second).toBe(fake.accessTokens[0]);
    fake.release(); // the old renewal for a ends after b's token is kept
    await stale;
    // b's token is still kept: no new request to Google.
    expect(await access.accessToken(signal)).toBe(second);
    expect(tokenRequests()).toBe(2);
  });

  it('renews a token forgotten after Google refused it', async () => {
    connect();
    const first = await access.accessToken(signal);
    access.forget(first);
    const second = await access.accessToken(signal);
    expect(second).not.toBe(first);
    // Forgetting a token no longer kept changes nothing.
    access.forget(first);
    expect(await access.accessToken(signal)).toBe(second);
  });
});
