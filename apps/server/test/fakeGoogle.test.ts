import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FAKE_GOOGLE_CALENDAR_SCOPE,
  FAKE_GOOGLE_CLIENT_ID,
  FAKE_GOOGLE_CLIENT_SECRET,
  FAKE_GOOGLE_GMAIL_SCOPE,
  FAKE_GOOGLE_OUTAGE_WORD,
  startFakeGoogle,
  type FakeGoogle,
} from './fakeGoogle.js';

const VERIFIER = 'v'.repeat(43);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const REDIRECT = 'http://127.0.0.1:9/';

describe('the fake Google', () => {
  let google: FakeGoogle;

  beforeEach(async () => {
    google = await startFakeGoogle();
  });
  afterEach(() => google.close());

  function consentUrl(overrides: Record<string, string> = {}): string {
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: FAKE_GOOGLE_CLIENT_ID,
      redirect_uri: REDIRECT,
      scope: FAKE_GOOGLE_CALENDAR_SCOPE,
      access_type: 'offline',
      prompt: 'consent',
      code_challenge: CHALLENGE,
      code_challenge_method: 'S256',
      state: 'etat',
      ...overrides,
    });
    return `${google.consentUrl}?${query.toString()}`;
  }

  /** Where the consent page sends the browser back. */
  async function consent(overrides: Record<string, string> = {}): Promise<URL> {
    const response = await fetch(consentUrl(overrides), { redirect: 'manual' });
    expect(response.status).toBe(302);
    return new URL(response.headers.get('location') ?? '');
  }

  const token = (form: Record<string, string>) =>
    fetch(`${google.oauthUrl}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: FAKE_GOOGLE_CLIENT_ID,
        client_secret: FAKE_GOOGLE_CLIENT_SECRET,
        ...form,
      }),
    });

  async function exchange(code: string, verifier = VERIFIER): Promise<Response> {
    return token({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
    });
  }

  it('sends the browser back with a code and the state', async () => {
    const back = await consent();
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect(back.searchParams.get('state')).toBe('etat');
    expect(back.searchParams.get('code')).toMatch(/.+/);
  });

  it('sends the browser back with access_denied when the owner refuses', async () => {
    google.consent = 'deny';
    const back = await consent();
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('code')).toBeNull();
  });

  it.each([
    ['a plain challenge', { code_challenge_method: 'plain' }],
    ['another client', { client_id: 'autre' }],
    ['no offline access', { access_type: 'online' }],
    ['an address that is not local', { redirect_uri: 'https://exemple.test/' }],
  ])('refuses a consent with %s', async (_, overrides) => {
    const response = await fetch(consentUrl(overrides), { redirect: 'manual' });
    expect(response.status).toBe(400);
  });

  it('exchanges a code once, with the verifier of its challenge', async () => {
    const code = (await consent()).searchParams.get('code') ?? '';
    expect((await exchange(code, 'w'.repeat(43))).status).toBe(400);
    const answer = await exchange(code);
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      scope: FAKE_GOOGLE_CALENDAR_SCOPE,
      token_type: 'Bearer',
      expires_in: 3599,
    });
    expect(google.refreshTokens).toEqual([body['refresh_token']]);
    expect(google.accessTokens).toEqual([body['access_token']]);
    expect((await exchange(code)).status).toBe(400);
  });

  it('grants the calendar and Gmail rights asked, or the calendar alone when Gmail is unticked', async () => {
    const both = `${FAKE_GOOGLE_CALENDAR_SCOPE} ${FAKE_GOOGLE_GMAIL_SCOPE}`;
    let code = (await consent({ scope: `${both} https://exemple.test/autre` })).searchParams.get(
      'code',
    );
    expect(((await (await exchange(code ?? '')).json()) as { scope: string }).scope).toBe(both);
    google.consent = 'without-gmail';
    code = (await consent({ scope: both })).searchParams.get('code');
    expect(((await (await exchange(code ?? '')).json()) as { scope: string }).scope).toBe(
      FAKE_GOOGLE_CALENDAR_SCOPE,
    );
  });

  it('grants another right, or no refresh token, when asked', async () => {
    google.consent = 'without-calendar';
    let code = (await consent()).searchParams.get('code') ?? '';
    expect(((await (await exchange(code)).json()) as { scope: string }).scope).toBe('openid');
    google.consent = 'without-refresh-token';
    code = (await consent()).searchParams.get('code') ?? '';
    expect(await (await exchange(code)).json()).not.toHaveProperty('refresh_token');
  });

  it('refreshes, revokes, and refuses a revoked token with invalid_grant', async () => {
    const code = (await consent()).searchParams.get('code') ?? '';
    const { refresh_token: refresh } = (await (await exchange(code)).json()) as {
      refresh_token: string;
    };
    expect((await token({ grant_type: 'refresh_token', refresh_token: refresh })).status).toBe(200);
    const revoke = await fetch(`${google.oauthUrl}/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: refresh }),
    });
    expect(revoke.status).toBe(200);
    expect(google.revoked).toEqual([refresh]);
    const refused = await token({ grant_type: 'refresh_token', refresh_token: refresh });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: 'invalid_grant' });
  });

  it('answers invalid_token to the revocation of a token it no longer knows, as Google does', async () => {
    const response = await fetch(`${google.oauthUrl}/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: 'faux-rafraichir-deja-revoque' }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_token' });
    expect(google.revoked).toEqual([]);
  });

  it('refuses another client secret', async () => {
    const response = await token({ client_secret: 'autre', grant_type: 'refresh_token' });
    expect(response.status).toBe(401);
  });

  it('lists the calendars with a valid access token only', async () => {
    const list = (accessToken: string) =>
      fetch(`${google.apiUrl}/users/me/calendarList`, {
        headers: { authorization: `Bearer ${accessToken}` },
      });
    expect((await list('inconnu')).status).toBe(401);
    const accessToken = google.issueAccessToken();
    const answer = await list(accessToken);
    expect(answer.status).toBe(200);
    expect(((await answer.json()) as { items: unknown[] }).items).toEqual(google.calendars);
    google.expireAccessTokens();
    expect((await list(accessToken)).status).toBe(401);
  });

  it('fails on demand: invalid_grant, an error, an unreadable answer', async () => {
    google.failures.push('invalid_grant', 'error', 'unreadable');
    expect(await (await token({ grant_type: 'refresh_token' })).json()).toEqual({
      error: 'invalid_grant',
    });
    expect((await token({ grant_type: 'refresh_token' })).status).toBe(500);
    expect(await (await token({ grant_type: 'refresh_token' })).text()).toBe('<html>');
  });

  it('holds a delayed request until released', async () => {
    google.failures.push('delay');
    let answered = false;
    const pending = fetch(`${google.apiUrl}/users/me/calendarList`).then((response) => {
      answered = true;
      return response.status;
    });
    await expect.poll(() => google.requests.length).toBe(1);
    expect(answered).toBe(false);
    google.release();
    expect(await pending).toBe(401);
  });
});

describe('the fake Google, delayed for the end-to-end flows', () => {
  it('answers the listing of the events only once the delay asked is over', async () => {
    const google = await startFakeGoogle({ eventsDelayMs: 1000 });
    try {
      let answered = false;
      const pending = fetch(`${google.apiUrl}/calendars/proprietaire%40exemple.test/events`, {
        headers: { authorization: `Bearer ${google.issueAccessToken()}` },
      }).then((response) => {
        answered = true;
        return response.status;
      });
      await expect.poll(() => google.requests.length).toBe(1);
      // The listing is on its way: the status line of the flows stays long enough to be seen.
      expect(answered).toBe(false);
      expect(await pending).toBe(200);
    } finally {
      await google.close();
    }
  });
});

describe('the fake Google, writing', () => {
  let google: FakeGoogle;

  beforeEach(async () => {
    google = await startFakeGoogle();
  });
  afterEach(() => google.close());

  const bearer = () => `Bearer ${google.issueAccessToken()}`;

  const create = async (body: Record<string, unknown>, calendar = 'proprietaire@exemple.test') =>
    fetch(`${google.apiUrl}/calendars/${encodeURIComponent(calendar)}/events?sendUpdates=none`, {
      method: 'POST',
      headers: { authorization: bearer(), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('creates an event, with an identifier of its own when the request gave none', async () => {
    const response = await create({ summary: 'Sans identifiant' });
    expect(response.status).toBe(200);
    const created = (await response.json()) as { id?: string; etag?: string; htmlLink?: string };
    expect(created.id).toMatch(/^faux-evenement-/);
    expect(created.etag).toMatch(/^"/);
    expect(created.htmlLink).toMatch(/^https:\/\/calendar\.google\.com\//);
    expect(google.events.some(({ id }) => id === created.id)).toBe(true);
  });

  it('answers 409 when the identifier is already taken, and writes nothing', async () => {
    const response = await create({ id: 'evt-musculation', summary: 'Doublon' });
    expect(response.status).toBe(409);
    expect(google.events.some(({ summary }) => summary === 'Doublon')).toBe(false);
  });

  it(`breaks down at the first creation of a summary holding ${FAKE_GOOGLE_OUTAGE_WORD}, once`, async () => {
    const body = { summary: `Rendez-vous en ${FAKE_GOOGLE_OUTAGE_WORD}` };
    expect((await create(body)).status).toBe(503);
    const again = await create(body);
    expect(again.status).toBe(200);
    const created = (await again.json()) as { id?: string };
    expect(created.id).toBeTruthy();
    // The breakdown happened once: a further event of the same name is created at once.
    expect((await create(body)).status).toBe(200);
  });

  it('answers 401 without a valid access token, on a write like on a read', async () => {
    const response = await fetch(`${google.apiUrl}/calendars/proprietaire%40exemple.test/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(401);
  });

  describe('the fixtures of the end-to-end scenarios, put back between two passes', () => {
    /** Reads the one event whose summary starts with the prefix, typed loosely. */
    function eventOf(prefix: string): { summary?: string } | undefined {
      return google.events.find((event) => (event.summary ?? '').startsWith(prefix));
    }

    const bearer = () => `Bearer ${google.issueAccessToken()}`;

    const patch = async (eventId: string, body: Record<string, unknown>): Promise<Response> =>
      fetch(
        `${google.apiUrl}/calendars/proprietaire%40exemple.test/events/${encodeURIComponent(eventId)}`,
        {
          method: 'PATCH',
          headers: { authorization: bearer(), 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
      );

    it('restoreEvent puts an event back as it is given, and re-arms the change refused once', async () => {
      // The first change of an event whose title holds the changed word is refused, changed
      // elsewhere; the retry goes through.
      expect((await patch('evt-musculation', { summary: 'Musculation change42' })).status).toBe(
        412,
      );
      expect((await patch('evt-musculation', { summary: 'Musculation change42' })).status).toBe(
        200,
      );

      google.restoreEvent('evt-musculation', {
        summary: 'Musculation',
        starts: new Date('2026-01-15T09:00:00+01:00'),
        ends: new Date('2026-01-15T10:00:00+01:00'),
      });
      const restored = eventOf('Musculation');
      expect(restored).toMatchObject({ summary: 'Musculation' });
      // The one-shot of the changed word is armed again: the first change is refused once more.
      expect((await patch('evt-musculation', { summary: 'Musculation change42' })).status).toBe(
        412,
      );
      expect((await patch('evt-musculation', { summary: 'Musculation change42' })).status).toBe(
        200,
      );
    });

    it('forgetEvents removes the events a pass left behind, and re-arms the outage refused once', async () => {
      const body = { summary: `Garage en ${FAKE_GOOGLE_OUTAGE_WORD}` };
      expect((await create(body)).status).toBe(503);
      expect((await create(body)).status).toBe(200);
      expect(eventOf('Garage')).toBeDefined();

      google.forgetEvents('Garage');
      expect(eventOf('Garage')).toBeUndefined();
      // The one-shot of the outage word is armed again: the first creation breaks down once more.
      expect((await create(body)).status).toBe(503);
      expect((await create(body)).status).toBe(200);
    });
  });
});

describe('the fake Gmail', () => {
  let google: FakeGoogle;

  beforeEach(async () => {
    google = await startFakeGoogle();
  });
  afterEach(() => google.close());

  const call = (path: string, init: RequestInit = {}, token = google.issueAccessToken()) =>
    fetch(`${google.gmailApiUrl}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    });

  it('wants a valid access token', async () => {
    expect((await call('/profile', {}, 'jeton-inconnu')).status).toBe(401);
    expect((await call('/profile')).status).toBe(200);
  });

  it('refuses every deletion for good, as Gmail does under gmail.modify', async () => {
    expect((await call('/messages/m-diner', { method: 'DELETE' })).status).toBe(403);
    expect((await call('/threads/t-diner', { method: 'DELETE' })).status).toBe(403);
    const batch = await call('/messages/batchDelete', {
      method: 'POST',
      body: JSON.stringify({ ids: ['m-diner'] }),
    });
    expect(batch.status).toBe(403);
    expect(google.gmail.mails.some(({ id }) => id === 'm-diner')).toBe(true);
  });

  it('refuses a label that already exists, whatever its case', async () => {
    const create = (name: string) =>
      call('/labels', { method: 'POST', body: JSON.stringify({ name }) });
    expect((await create('Maison')).status).toBe(200);
    expect((await create('maison')).status).toBe(409);
    expect((await create(' ')).status).toBe(400);
  });

  it('receives a mail in the inbox, unread, with its record in the history', async () => {
    const mail = google.gmail.receive({ from: 'a@exemple.test', subject: 'Nouveau' });
    expect(mail.labelIds).toEqual(['INBOX', 'UNREAD']);
    expect(google.gmail.historyId).toBe(1001);
    const history = (await (await call('/history?startHistoryId=1000&labelId=INBOX')).json()) as {
      history: { messagesAdded: { message: { id: string } }[] }[];
    };
    expect(history.history[0]?.messagesAdded[0]?.message.id).toBe(mail.id);
  });

  it('answers 404 on a mail, a thread or an attachment it does not hold', async () => {
    expect((await call('/messages/inconnu')).status).toBe(404);
    expect((await call('/threads/inconnu')).status).toBe(404);
    expect((await call('/messages/m-devis-1/attachments/inconnue')).status).toBe(404);
    expect((await call('/inconnu')).status).toBe(404);
  });

  it('refuses a sending without recipient, and a batch of no mail', async () => {
    const raw = Buffer.from('Subject: Rien\r\n\r\n').toString('base64url');
    const sent = await call('/messages/send', { method: 'POST', body: JSON.stringify({ raw }) });
    expect(sent.status).toBe(400);
    const batch = await call('/messages/batchModify', {
      method: 'POST',
      body: JSON.stringify({ ids: [], addLabelIds: ['STARRED'] }),
    });
    expect(batch.status).toBe(400);
  });
});
