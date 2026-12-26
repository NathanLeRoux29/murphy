import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FAKE_GOOGLE_CALENDAR_SCOPE,
  FAKE_GOOGLE_CLIENT_ID,
  FAKE_GOOGLE_CLIENT_SECRET,
  FAKE_GOOGLE_EMAIL,
  startFakeGoogle,
  type FakeGoogle,
} from '../../test/fakeGoogle.js';
import { migrationsFolder } from '../../test/helpers.js';
import { createDb, type Db } from '../db/client.js';
import { GMAIL_KEY } from '../db/settings.js';
import { readGmailSettings } from '../gmail/watch.js';
import { exchangeConsent, forgetConnection } from './connection.js';
import { createGoogleHttp, type GoogleHttp } from './http.js';
import { consentAddress, createPkce } from './oauth.js';

const google = { clientId: FAKE_GOOGLE_CLIENT_ID, clientSecret: FAKE_GOOGLE_CLIENT_SECRET };
const REDIRECT = 'https://ton-pc.exemple.ts.net/google/callback';

/** The answer of the fake consent page, for a verifier of its own, sent back to `REDIRECT`. */
async function answer(fake: FakeGoogle): Promise<{ query: URLSearchParams; verifier: string }> {
  const { verifier, challenge } = createPkce();
  const address = consentAddress({
    consentUrl: fake.consentUrl,
    clientId: FAKE_GOOGLE_CLIENT_ID,
    redirectUri: REDIRECT,
    challenge,
    state: 'etat',
  });
  const back = await fetch(address, { redirect: 'manual' });
  const location = new URL(back.headers.get('location') ?? '');
  expect(`${location.origin}${location.pathname}`).toBe(REDIRECT);
  return { query: location.searchParams, verifier };
}

/** A whole consent through the fake Google, exchanged and stored in `db`. */
async function exchangeThrough(fake: FakeGoogle, db: Db): Promise<string> {
  const { query, verifier } = await answer(fake);
  return exchangeConsent(query, {
    db,
    google,
    http: createGoogleHttp(),
    oauthUrl: fake.oauthUrl,
    verifier,
    redirectUri: REDIRECT,
  });
}

describe('exchangeConsent', () => {
  let fake: FakeGoogle;
  let db: Db;

  beforeEach(async () => {
    fake = await startFakeGoogle();
    db = createDb(':memory:', { migrationsFolder });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    db.close();
    await fake.close();
  });

  const exchange = () => exchangeThrough(fake, db);

  it('stores the connection with the address of the account, verified by Google', async () => {
    expect(await exchange()).toBe('connected');
    expect(db.googleConnection.get()).toMatchObject({
      refreshToken: fake.refreshTokens[0],
      state: 'connected',
      email: FAKE_GOOGLE_EMAIL,
    });
  });

  it.each(['unverified', 'missing', 'unreadable'] as const)(
    'stores the connection without the address when the id_token is %s',
    async (idToken) => {
      fake.idToken = idToken;
      expect(await exchange()).toBe('connected');
      expect(db.googleConnection.get()).toMatchObject({ state: 'connected', email: null });
    },
  );

  it('says the calendar alone is connected when Gmail was unticked', async () => {
    fake.consent = 'without-gmail';
    expect(await exchange()).toBe('connectedWithoutGmail');
    expect(db.googleConnection.get()).toMatchObject({ email: FAKE_GOOGLE_EMAIL });
    expect(db.googleConnection.get()?.scope.split(' ')).toContain(FAKE_GOOGLE_CALENDAR_SCOPE);
  });

  it.each([
    ['denied', 'deny'],
    ['noCalendarRight', 'without-calendar'],
    ['noRefreshToken', 'without-refresh-token'],
  ] as const)('stores nothing and says %s when the consent was %s', async (outcome, consent) => {
    fake.consent = consent;
    expect(await exchange()).toBe(outcome);
    expect(db.googleConnection.get()).toBeUndefined();
  });

  it('says refusedByGoogle for another error, or an answer without code', async () => {
    const outcome = await exchangeConsent(new URLSearchParams({ error: 'invalid_scope' }), {
      db,
      google,
      http: createGoogleHttp(),
      oauthUrl: fake.oauthUrl,
      verifier: 'v',
      redirectUri: REDIRECT,
    });
    expect(outcome).toBe('refusedByGoogle');
    expect(fake.requests).toEqual([]);
  });

  it('says codeRefused when Google refuses the code, unavailable when it does not answer', async () => {
    fake.failures.push('invalid_grant');
    expect(await exchange()).toBe('codeRefused');
    fake.failures.push('error');
    expect(await exchange()).toBe('unavailable');
    expect(db.googleConnection.get()).toBeUndefined();
  });

  it('says notStored when the base refuses the write', async () => {
    vi.spyOn(db.googleConnection, 'save').mockImplementation(() => {
      throw new Error('disque plein');
    });
    expect(await exchange()).toBe('notStored');
  });
});

describe('forgetConnection', () => {
  let fake: FakeGoogle;
  let db: Db;

  beforeEach(async () => {
    fake = await startFakeGoogle();
    db = createDb(':memory:', { migrationsFolder });
  });
  afterEach(async () => {
    db.close();
    await fake.close();
  });

  const forget = () => forgetConnection({ db, http: createGoogleHttp(), oauthUrl: fake.oauthUrl });
  const save = () => {
    db.googleConnection.save({
      refreshToken: 'faux-rafraichir',
      scope: FAKE_GOOGLE_CALENDAR_SCOPE,
    });
  };

  it('revokes the token at Google, then forgets the connection', async () => {
    fake.refreshTokens.push('faux-rafraichir');
    save();
    expect(await forget()).toBe('revoked');
    expect(fake.revoked).toEqual(['faux-rafraichir']);
    expect(db.googleConnection.get()).toBeUndefined();
  });

  it('says alreadyGone when Google no longer knows the token (400)', async () => {
    save();
    expect(await forget()).toBe('alreadyGone');
    expect(db.googleConnection.get()).toBeUndefined();
  });

  it.each(['error', 'too-many'] as const)(
    'forgets the connection all the same when Google fails (%s), and says failed',
    async (failure) => {
      fake.refreshTokens.push('faux-rafraichir');
      save();
      fake.failures.push(failure);
      expect(await forget()).toBe('failed');
      expect(db.googleConnection.get()).toBeUndefined();
    },
  );

  it('turns the notifications of the mails off: a new connection never turns them on', async () => {
    fake.refreshTokens.push('faux-rafraichir');
    save();
    db.settings.put(GMAIL_KEY, JSON.stringify({ alerts: true }));
    fake.failures.push('error');
    expect(await forget()).toBe('failed');
    expect(readGmailSettings(db).alerts).toBe(false);
  });

  it('leaves alone a connection made while Google revoked the former one', async () => {
    fake.refreshTokens.push('faux-rafraichir');
    save();
    const http = createGoogleHttp();
    // The revocation answers only once a connection from the app was stored meanwhile.
    const slowRevocation: GoogleHttp = {
      json: (request, schema, signal) => http.json(request, schema, signal),
      send: async (request, signal) => {
        await http.send(request, signal);
        expect(await exchangeThrough(fake, db)).toBe('connected');
      },
    };
    const outcome = await forgetConnection({ db, http: slowRevocation, oauthUrl: fake.oauthUrl });
    expect(outcome).toBe('revoked');
    expect(fake.revoked).toEqual(['faux-rafraichir']);
    const kept = db.googleConnection.get();
    expect(kept).toMatchObject({ state: 'connected', email: FAKE_GOOGLE_EMAIL });
    expect(kept?.refreshToken).not.toBe('faux-rafraichir');
    expect(fake.refreshTokens).toContain(kept?.refreshToken);
  });

  it('says none, without asking Google, when there is no connection', async () => {
    expect(await forget()).toBe('none');
    expect(fake.requests).toEqual([]);
  });
});
