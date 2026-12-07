import { calendarStatusResponseSchema } from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FAKE_GOOGLE_CLIENT_ID,
  FAKE_GOOGLE_CLIENT_SECRET,
  startFakeGoogle,
  type FakeGoogle,
} from '../../test/fakeGoogle.js';
import { buildTestApp, type TestAppOverrides } from '../../test/helpers.js';
import { manualTimers } from '../../test/timers.js';
import { CALENDAR_SCOPE } from '../google/oauth.js';

const GOOGLE_ENV = {
  GOOGLE_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET: FAKE_GOOGLE_CLIENT_SECRET,
};

/** 2026-12-06T18:30:00.000Z */
const CONNECTED_AT = Date.UTC(2026, 11, 6, 18, 30);

describe('GET /calendar/status', () => {
  let fake: FakeGoogle;
  let lines: string[];

  beforeEach(async () => {
    fake = await startFakeGoogle();
    lines = [];
  });
  afterEach(() => fake.close());

  async function app(overrides: TestAppOverrides = {}) {
    const test = await buildTestApp({
      env: GOOGLE_ENV,
      google: { oauthUrl: fake.oauthUrl, apiUrl: fake.apiUrl },
      dbOptions: { now: () => CONNECTED_AT },
      logLevel: 'info',
      loggerStream: { write: (line) => void lines.push(line) },
      ...overrides,
    });
    const status = async () => {
      const response = await test.app.inject({
        method: 'GET',
        url: '/calendar/status',
        headers: test.authHeaders,
      });
      expect(response.statusCode).toBe(200);
      return { body: calendarStatusResponseSchema.parse(response.json()), raw: response.body };
    };
    return { ...test, status };
  }

  function connect(db: Awaited<ReturnType<typeof app>>['db']): string {
    const refreshToken = 'faux-rafraichir-route';
    fake.refreshTokens.push(refreshToken);
    db.googleConnection.save({ refreshToken, scope: CALENDAR_SCOPE });
    return refreshToken;
  }

  it('asks for the access code, like every route', async () => {
    const { app: built } = await app();
    const response = await built.inject({ method: 'GET', url: '/calendar/status' });
    expect(response.statusCode).toBe(401);
  });

  it('is disconnected without GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, whatever is stored', async () => {
    const { db, status } = await app({ env: {} });
    connect(db);
    expect((await status()).body).toEqual({ state: 'disconnected' });
    expect(fake.requests).toEqual([]);
  });

  it('is disconnected before any connection', async () => {
    const { status } = await app();
    expect((await status()).body).toEqual({ state: 'disconnected' });
    expect(fake.requests).toEqual([]);
  });

  it('is expired once Google refused the access, without asking Google', async () => {
    const { db, status } = await app();
    db.googleConnection.markExpired(connect(db));
    expect((await status()).body).toEqual({ state: 'expired' });
    expect(fake.requests).toEqual([]);
  });

  it('is connected with its date, the time zone and the calendars, the primary first', async () => {
    fake.calendars.reverse();
    fake.calendars.push({
      id: 'occupe',
      summary: 'Disponibilités',
      accessRole: 'freeBusyReader',
      timeZone: 'Europe/Paris',
    });
    const { db, status } = await app();
    connect(db);
    expect((await status()).body).toEqual({
      state: 'connected',
      connectedAt: '2026-12-06T18:30:00.000Z',
      timeZone: 'Europe/Paris',
      calendars: [
        { name: 'proprietaire@exemple.test', primary: true, readOnly: false },
        { name: 'anniversaires@group.v.calendar.exemple.test', primary: false, readOnly: true },
        { name: 'Famille', primary: false, readOnly: false },
        { name: 'Disponibilités', primary: false, readOnly: true },
      ],
    });
  });

  it('leaves the time zone out when no calendar is primary', async () => {
    fake.calendars = fake.calendars.filter((calendar) => calendar.primary !== true);
    const { db, status } = await app();
    connect(db);
    const { body } = await status();
    expect(body).not.toHaveProperty('timeZone');
    expect(body).toMatchObject({ state: 'connected', calendars: [{ name: 'Famille' }, {}] });
  });

  it.each(['error', 'unreadable'] as const)(
    'is connected without the detail when Google fails (%s), with a log line',
    async (failure) => {
      const { db, status } = await app();
      connect(db);
      fake.failures.push(failure);
      expect((await status()).body).toEqual({
        state: 'connected',
        connectedAt: '2026-12-06T18:30:00.000Z',
      });
      const warned = lines
        .map((line) => JSON.parse(line) as { msg?: string; reason?: string })
        .find((entry) => entry.msg === 'google calendar unavailable');
      expect(warned?.reason).toBe(failure === 'error' ? 'unavailable' : 'unreadable');
      expect(db.googleConnection.get()?.state).toBe('connected');
    },
  );

  it('becomes expired when Google refuses the refresh token meanwhile', async () => {
    const { db, status } = await app();
    connect(db);
    fake.refreshTokens.splice(0);
    expect((await status()).body).toEqual({ state: 'expired' });
    expect(lines.join('')).toContain('google calendar connection expired');
  });

  it('becomes disconnected when the connection is removed during the request', async () => {
    const { db, status } = await app();
    connect(db);
    fake.failures.push('delay');
    const pending = status();
    await expect.poll(() => fake.requests.length).toBe(1);
    db.googleConnection.remove();
    fake.release();
    // Google answered, but the state is read once it has: the connection is gone.
    expect((await pending).body).toEqual({ state: 'disconnected' });
  });

  it('answers within 10 s in all, the renewal and the calendar list together', async () => {
    const timers = manualTimers();
    const { db, status } = await app({ timers });
    connect(db);
    // The renewal takes 6 s, then the calendar list hangs: 10 s each would wait 16 s.
    fake.failures.push('delay', 'hang');
    const pending = status();
    await expect.poll(() => fake.requests.length).toBe(1);
    timers.advance(6_000);
    fake.release();
    await expect.poll(() => fake.requests.length).toBe(2);
    timers.advance(4_000);
    expect((await pending).body).toEqual({
      state: 'connected',
      connectedAt: '2026-12-06T18:30:00.000Z',
    });
    expect(timers.pending()).toBe(0);
  });

  it('never gives a token, in its answer nor in the log', async () => {
    const { db, status } = await app();
    connect(db);
    const answers = [(await status()).raw];
    fake.failures.push('error');
    fake.expireAccessTokens();
    answers.push((await status()).raw);
    fake.refreshTokens.splice(0);
    fake.expireAccessTokens();
    answers.push((await status()).raw);
    expect(fake.issued.length).toBeGreaterThan(0);
    for (const token of [...fake.issued, 'faux-rafraichir-route']) {
      for (const text of [...answers, ...lines]) expect(text).not.toContain(token);
    }
  });
});
