import { googleStatusResponseSchema } from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { FAKE_GOOGLE_CLIENT_ID, FAKE_GOOGLE_CLIENT_SECRET } from '../../test/fakeGoogle.js';
import { buildTestApp, type TestAppOverrides } from '../../test/helpers.js';
import { GMAIL_KEY } from '../db/settings.js';
import { CALENDAR_SCOPE, GMAIL_SCOPE } from '../google/oauth.js';

const GOOGLE_ENV = {
  GOOGLE_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET: FAKE_GOOGLE_CLIENT_SECRET,
};

/** 2026-12-20T09:15:00.000Z */
const CONNECTED_AT = Date.UTC(2026, 11, 20, 9, 15);

const BOTH = `${CALENDAR_SCOPE} ${GMAIL_SCOPE}`;

describe('GET /google/status', () => {
  async function app(overrides: TestAppOverrides = {}) {
    const test = await buildTestApp({
      env: GOOGLE_ENV,
      dbOptions: { now: () => CONNECTED_AT },
      ...overrides,
    });
    const status = async () => {
      const response = await test.app.inject({
        method: 'GET',
        url: '/google/status',
        headers: test.authHeaders,
      });
      expect(response.statusCode).toBe(200);
      return googleStatusResponseSchema.parse(response.json());
    };
    return { ...test, status };
  }

  it('asks for the access code, like every route', async () => {
    const { app: built } = await app();
    const response = await built.inject({ method: 'GET', url: '/google/status' });
    expect(response.statusCode).toBe(401);
  });

  it('is disconnected before any connection', async () => {
    const { status } = await app();
    expect(await status()).toEqual({
      state: 'disconnected',
      calendar: false,
      gmail: false,
      mailAlerts: false,
      appConnect: false,
    });
  });

  it('offers the connection from the app once GOOGLE_REDIRECT_URL is set, whatever the state', async () => {
    const { db, status } = await app({
      env: { ...GOOGLE_ENV, GOOGLE_REDIRECT_URL: 'https://ton-pc.exemple.ts.net/google/callback' },
    });
    expect(await status()).toMatchObject({ state: 'disconnected', appConnect: true });
    db.googleConnection.save({ refreshToken: 'faux-rafraichir', scope: BOTH });
    expect(await status()).toMatchObject({ state: 'connected', appConnect: true });
    db.googleConnection.markExpired('faux-rafraichir');
    expect(await status()).toMatchObject({ state: 'expired', appConnect: true });
  });

  it('gives the address of the account, connected or expired', async () => {
    const { db, status } = await app();
    db.googleConnection.save({
      refreshToken: 'faux-rafraichir',
      scope: BOTH,
      email: 'ton.adresse@exemple.fr',
    });
    expect(await status()).toMatchObject({ state: 'connected', email: 'ton.adresse@exemple.fr' });
    db.googleConnection.markExpired('faux-rafraichir');
    expect(await status()).toMatchObject({ state: 'expired', email: 'ton.adresse@exemple.fr' });
  });

  it('is disconnected without GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, whatever is stored', async () => {
    const { db, status } = await app({ env: {} });
    db.googleConnection.save({ refreshToken: 'faux-rafraichir', scope: BOTH });
    expect(await status()).toMatchObject({ state: 'disconnected', calendar: false, gmail: false });
  });

  it('is connected with the calendar and Gmail, since the connection', async () => {
    const { db, status } = await app();
    db.googleConnection.save({ refreshToken: 'faux-rafraichir', scope: BOTH });
    expect(await status()).toEqual({
      state: 'connected',
      connectedAt: '2026-12-20T09:15:00.000Z',
      email: null,
      calendar: true,
      gmail: true,
      mailAlerts: false,
      appConnect: false,
    });
  });

  it('keeps a connection made for the calendar alone: Gmail is not connected', async () => {
    const { db, status } = await app();
    db.googleConnection.save({ refreshToken: 'faux-rafraichir', scope: CALENDAR_SCOPE });
    expect(await status()).toMatchObject({ state: 'connected', calendar: true, gmail: false });
  });

  it('is expired once Google refused the access: neither the calendar nor Gmail work', async () => {
    const { db, status } = await app();
    db.googleConnection.save({ refreshToken: 'faux-rafraichir', scope: BOTH });
    db.googleConnection.markExpired('faux-rafraichir');
    expect(await status()).toEqual({
      state: 'expired',
      connectedAt: '2026-12-20T09:15:00.000Z',
      email: null,
      calendar: false,
      gmail: false,
      mailAlerts: false,
      appConnect: false,
    });
  });

  it('gives the switch of the mail alerts as stored, off when unreadable', async () => {
    const { db, status } = await app();
    db.googleConnection.save({ refreshToken: 'faux-rafraichir', scope: BOTH });
    db.settings.put(GMAIL_KEY, JSON.stringify({ alerts: true }));
    expect(await status()).toMatchObject({ mailAlerts: true });
    db.settings.put(GMAIL_KEY, '{pas du json');
    expect(await status()).toMatchObject({ mailAlerts: false });
  });

  it('never gives the refresh token nor asks Google', async () => {
    const { app: built, db, authHeaders } = await app();
    db.googleConnection.save({ refreshToken: 'faux-rafraichir-secret', scope: BOTH });
    const response = await built.inject({
      method: 'GET',
      url: '/google/status',
      headers: authHeaders,
    });
    expect(response.body).not.toContain('faux-rafraichir-secret');
    expect(response.body).not.toContain('googleapis');
  });
});
