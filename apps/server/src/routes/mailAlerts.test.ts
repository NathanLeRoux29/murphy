import {
  apiErrorSchema,
  mailAlertsClaimResponseSchema,
  mailBatchConversationResponseSchema,
} from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { FAKE_GOOGLE_CLIENT_ID, FAKE_GOOGLE_CLIENT_SECRET } from '../../test/fakeGoogle.js';
import { buildTestApp, type TestAppOverrides } from '../../test/helpers.js';
import type { ImportantMail } from '../db/mailAlerts.js';
import { GMAIL_KEY } from '../db/settings.js';
import { CALENDAR_SCOPE, GMAIL_SCOPE } from '../google/oauth.js';
import { CLAIM_RATE_LIMIT_MAX } from './mailAlerts.js';

const GOOGLE_ENV = {
  GOOGLE_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET: FAKE_GOOGLE_CLIENT_SECRET,
};

const BOTH = `${CALENDAR_SCOPE} ${GMAIL_SCOPE}`;
const NOW = Date.UTC(2026, 11, 20, 9, 0);
const CLAIM_ID = '7b0c5d3e-2f1a-4c8b-9d6e-1a2b3c4d5e6f';
const OTHER_CLAIM_ID = '8c1d6e4f-3a2b-4d9c-8e7f-2b3c4d5e6f70';
const NOT_CONNECTED =
  "Gmail n'est pas connecté : refais la connexion Google depuis le PC avant d'allumer les notifications.";

function important(messageId: string, subject = 'Votre relevé'): ImportantMail {
  return {
    messageId,
    threadId: `t-${messageId}`,
    sender: 'Banque Exemple',
    subject,
    summary: 'Un prélèvement à vérifier.',
    reason: 'tu veux toujours être prévenu pour la banque',
    receivedAt: NOW - 3_600_000,
  };
}

async function app(overrides: TestAppOverrides = {}) {
  const test = await buildTestApp({ env: GOOGLE_ENV, dbOptions: { now: () => NOW }, ...overrides });
  const inject = async (method: 'GET' | 'PUT' | 'POST', url: string, payload?: unknown) =>
    test.app.inject({
      method,
      url,
      headers: test.authHeaders,
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
  const claim = async (claimId = CLAIM_ID) => {
    const response = await inject('POST', '/mail/alerts/claim', { claimId });
    expect(response.statusCode).toBe(200);
    return mailAlertsClaimResponseSchema.parse(response.json());
  };
  return { ...test, inject, claim };
}

function expectError(body: unknown, code: string, message: string): void {
  expect(apiErrorSchema.parse(body).error).toEqual({ code, message });
}

describe('GET and PUT /gmail/settings', () => {
  it('asks for the access code, like every route', async () => {
    const { app: built } = await app();
    expect((await built.inject({ method: 'GET', url: '/gmail/settings' })).statusCode).toBe(401);
    expect(
      (await built.inject({ method: 'POST', url: '/mail/alerts/claim', payload: {} })).statusCode,
    ).toBe(401);
  });

  it('is off by default, and turns on once Gmail is connected', async () => {
    const { db, inject } = await app();
    expect((await inject('GET', '/gmail/settings')).json()).toEqual({ alerts: false });
    db.googleConnection.save({ refreshToken: 'r', scope: BOTH });

    const put = await inject('PUT', '/gmail/settings', { alerts: true, other: 1 });

    expect(put.statusCode).toBe(200);
    expect(put.json()).toEqual({ alerts: true });
    expect(JSON.parse(db.settings.get(GMAIL_KEY) ?? 'null')).toEqual({ alerts: true });
    expect((await inject('GET', '/google/status')).json()).toMatchObject({ mailAlerts: true });
  });

  it('refuses to turn on while Gmail is not connected, expired, or Google not configured', async () => {
    for (const [scope, expired, env] of [
      [undefined, false, GOOGLE_ENV],
      [CALENDAR_SCOPE, false, GOOGLE_ENV],
      [BOTH, true, GOOGLE_ENV],
      [BOTH, false, {}],
    ] as const) {
      const { db, inject } = await app({ env });
      if (scope !== undefined) db.googleConnection.save({ refreshToken: 'r', scope });
      if (expired) db.googleConnection.markExpired('r');

      const put = await inject('PUT', '/gmail/settings', { alerts: true });

      expect(put.statusCode).toBe(409);
      expectError(put.json(), 'conflict', NOT_CONNECTED);
      expect(db.settings.get(GMAIL_KEY)).toBeUndefined();
    }
  });

  it('sends the owner to Réglages › Google once the app can connect Google (#570)', async () => {
    const { inject } = await app({
      env: { ...GOOGLE_ENV, GOOGLE_REDIRECT_URL: 'https://ton-pc.exemple.ts.net/google/callback' },
    });

    const put = await inject('PUT', '/gmail/settings', { alerts: true });

    expect(put.statusCode).toBe(409);
    expectError(
      put.json(),
      'conflict',
      "Gmail n'est pas connecté : refais la connexion Google dans Réglages › Google avant d'allumer les notifications.",
    );
  });

  it('turns off whatever the connection, and drops what was waiting', async () => {
    const { db, inject, claim } = await app();
    db.googleConnection.save({ refreshToken: 'r', scope: BOTH });
    await inject('PUT', '/gmail/settings', { alerts: true });
    db.mailAlerts.markImportant(important('m1'));
    db.googleConnection.remove();

    const put = await inject('PUT', '/gmail/settings', { alerts: false });

    expect(put.json()).toEqual({ alerts: false });
    expect((await claim()).batch).toBeNull();
  });

  it('refuses a body without the switch', async () => {
    const { inject } = await app();
    const put = await inject('PUT', '/gmail/settings', { alerts: 'oui' });
    expect(put.statusCode).toBe(400);
    expectError(
      put.json(),
      'invalid_request',
      'Les réglages de Gmail doivent indiquer si les notifications sont allumées.',
    );
  });
});

describe('POST /mail/alerts/claim', () => {
  it('gives every alert not delivered in one batch, then nothing more', async () => {
    const { db, claim } = await app();
    db.mailAlerts.markImportant(important('m1', 'Premier'));
    db.mailAlerts.markImportant(important('m2', 'Deuxième'));

    const first = await claim();

    expect(first).toEqual({
      batch: {
        id: expect.any(String) as string,
        alerts: [
          {
            sender: 'Banque Exemple',
            subject: 'Premier',
            summary: 'Un prélèvement à vérifier.',
            receivedAt: new Date(NOW - 3_600_000).toISOString(),
          },
          expect.objectContaining({ subject: 'Deuxième' }),
        ],
      },
      accessExpired: false,
    });
    // Neither the reason nor any id of Gmail reaches the phone.
    expect(JSON.stringify(first)).not.toMatch(/m1|t-m1|banque\b|prévenu/);
    expect(await claim()).toEqual(first);
    expect(await claim(OTHER_CLAIM_ID)).toEqual({ batch: null, accessExpired: false });
  });

  it('tells an expired access once, only while the switch is on', async () => {
    const { db, claim, inject } = await app();
    db.googleConnection.save({ refreshToken: 'r', scope: BOTH });
    db.googleConnection.markExpired('r');
    expect((await claim()).accessExpired).toBe(false);

    db.googleConnection.save({ refreshToken: 'r', scope: BOTH });
    await inject('PUT', '/gmail/settings', { alerts: true });
    db.googleConnection.markExpired('r');

    expect((await claim(OTHER_CLAIM_ID)).accessExpired).toBe(true);
    expect((await claim(OTHER_CLAIM_ID)).accessExpired).toBe(true);
    expect((await claim('9d2e7f50-4b3c-4ead-9f80-3c4d5e6f7081')).accessExpired).toBe(false);
  });

  it('refuses a claim without its uuid', async () => {
    const { inject } = await app();
    const response = await inject('POST', '/mail/alerts/claim', { claimId: 'abc' });
    expect(response.statusCode).toBe(400);
    expectError(response.json(), 'invalid_request', 'La demande doit porter un claimId (uuid).');
  });

  it(`takes ${String(CLAIM_RATE_LIMIT_MAX)} claims a minute at most`, async () => {
    const { inject } = await app();
    for (let index = 0; index < CLAIM_RATE_LIMIT_MAX; index += 1) {
      expect((await inject('POST', '/mail/alerts/claim', { claimId: CLAIM_ID })).statusCode).toBe(
        200,
      );
    }
    expect((await inject('POST', '/mail/alerts/claim', { claimId: CLAIM_ID })).statusCode).toBe(
      429,
    );
  });
});

describe('POST /mail/alerts/batches/:id/conversation', () => {
  it('opens the conversation of a batch once, titled after its mail', async () => {
    const { db, claim, inject } = await app();
    db.mailAlerts.markImportant(important('m1', 'Dîner samedi ?'));
    const id = (await claim()).batch?.id ?? '';

    const opened = await inject('POST', `/mail/alerts/batches/${id}/conversation`, {});
    const body = mailBatchConversationResponseSchema.parse(opened.json());

    expect(body.written).toBe(false);
    expect(db.conversations.get(body.conversationId)?.title).toBe('Dîner samedi ?');
    expect((await inject('POST', `/mail/alerts/batches/${id}/conversation`, {})).json()).toEqual(
      body,
    );
  });

  it('titles a batch of several mails by their count', async () => {
    const { db, claim, inject } = await app();
    for (const id of ['m1', 'm2', 'm3']) db.mailAlerts.markImportant(important(id));
    const id = (await claim()).batch?.id ?? '';

    const { conversationId } = mailBatchConversationResponseSchema.parse(
      (await inject('POST', `/mail/alerts/batches/${id}/conversation`, {})).json(),
    );
    expect(db.conversations.get(conversationId)?.title).toBe('3 mails importants');
  });

  it('knows no batch it never gave, and refuses an id that is not one', async () => {
    const { inject } = await app();
    const unknown = await inject(
      'POST',
      '/mail/alerts/batches/0f1e2d3c-4b5a-4968-8776-655443322110/conversation',
      {},
    );
    expect(unknown.statusCode).toBe(404);
    expectError(unknown.json(), 'not_found', 'Ces mails importants ne sont plus connus.');
    expect((await inject('POST', '/mail/alerts/batches/abc/conversation', {})).statusCode).toBe(
      400,
    );
  });
});
