import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FAKE_GOOGLE_CLIENT_ID,
  FAKE_GOOGLE_CLIENT_SECRET,
  startFakeGoogle,
  type FakeGoogle,
} from '../../test/fakeGoogle.js';
import { migrationsFolder } from '../../test/helpers.js';
import { createDb, type Db } from '../db/client.js';
import { createGoogleClients } from './clients.js';
import { CALENDAR_SCOPE, GMAIL_SCOPE } from './oauth.js';

const google = { clientId: FAKE_GOOGLE_CLIENT_ID, clientSecret: FAKE_GOOGLE_CLIENT_SECRET };

describe('the Google clients of the server', () => {
  let fake: FakeGoogle;
  let db: Db;
  let warnings: string[];
  const signal = new AbortController().signal;

  beforeEach(async () => {
    fake = await startFakeGoogle();
    db = createDb(':memory:', { migrationsFolder });
    warnings = [];
    fake.refreshTokens.push('faux-rafraichir-clients');
    db.googleConnection.save({
      refreshToken: 'faux-rafraichir-clients',
      scope: `${CALENDAR_SCOPE} ${GMAIL_SCOPE}`,
    });
  });
  afterEach(async () => {
    db.close();
    await fake.close();
  });

  function clients() {
    return createGoogleClients({
      db,
      google,
      oauthUrl: fake.oauthUrl,
      calendarApiUrl: fake.apiUrl,
      gmailApiUrl: fake.gmailApiUrl,
      extractor: { extractArticle: () => Promise.resolve(null) },
      log: { warn: (message) => void warnings.push(message) },
    });
  }

  it('gives the calendar and Gmail one access token, renewed once for both', async () => {
    const { calendar, gmail } = clients();
    const [calendars, profile] = await Promise.all([
      calendar.listCalendars(signal),
      gmail.profile(signal),
    ]);
    expect(calendars.length).toBeGreaterThan(0);
    expect(profile.emailAddress).toBe(fake.gmail.account);
    const renewals = fake.requests.filter((request) => request.path === '/token');
    expect(renewals).toHaveLength(1);
  });

  it('marks the connection expired once, whichever client finds out, and logs no token', async () => {
    fake.refreshTokens.splice(0);
    const { gmail } = clients();
    await expect(gmail.profile(signal)).rejects.toMatchObject({ reason: 'disconnected' });
    expect(db.googleConnection.get()?.state).toBe('expired');
    expect(warnings).toEqual(['google connection expired']);
  });
});
