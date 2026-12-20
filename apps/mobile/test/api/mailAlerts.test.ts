import { ApiError, type ApiFailure } from '../../src/api/errors';
import { createMailAlertsClient, type MailAlertsClient } from '../../src/api/mailAlerts';
import { manualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';
const CLAIM_ID = '7b0c5d3e-2f1a-4c8b-9d6e-1a2b3c4d5e6f';
const BATCH_ID = '8c1d6e4f-3a2b-4d9c-8e7f-2b3c4d5e6f70';
const CONVERSATION_ID = '0b6c1a3e-5f2d-4c8a-9e7b-1d2f3a4b5c6d';
const GONE = 'Ces mails importants ne sont plus connus.';

const ALERT = {
  sender: 'Banque Exemple',
  subject: 'Prélèvement rejeté',
  summary: 'Le loyer de décembre n’est pas passé.',
  receivedAt: '2026-12-20T09:07:00.000Z',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

interface Call {
  url: string;
  init: RequestInit;
}

function setup(respond: (call: Call) => Response): { client: MailAlertsClient; calls: Call[] } {
  const calls: Call[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createMailAlertsClient({
    getSettings: () => ({ serverUrl: BASE, accessToken: TOKEN }),
    fetch: fakeFetch,
    timers: manualTimers(),
  });
  return { client, calls };
}

async function expectFailure(promise: Promise<unknown>, failure: ApiFailure): Promise<void> {
  const error: unknown = await promise.then(
    () => {
      throw new Error('la promesse aurait dû échouer');
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).failure).toEqual(failure);
  expect(String(error)).not.toContain(TOKEN);
}

describe('mailAlertsApi.claim', () => {
  it('envoie POST /mail/alerts/claim avec le claimId, et rend le lot', async () => {
    const answer = { batch: { id: BATCH_ID, alerts: [ALERT] }, accessExpired: false };
    const { client, calls } = setup(() => json(answer));

    await expect(client.claim({ claimId: CLAIM_ID })).resolves.toEqual(answer);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}/mail/alerts/claim`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.redirect).toBe('error');
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ claimId: CLAIM_ID });
  });

  it('rend un lot vide et l’expiration de l’accès', async () => {
    const { client } = setup(() => json({ batch: null, accessExpired: true }));

    await expect(client.claim({ claimId: CLAIM_ID })).resolves.toEqual({
      batch: null,
      accessExpired: true,
    });
  });

  it('donne invalid-response pour un lot sans alerte', async () => {
    const { client } = setup(() =>
      json({ batch: { id: BATCH_ID, alerts: [] }, accessExpired: false }),
    );

    await expectFailure(client.claim({ claimId: CLAIM_ID }), { kind: 'invalid-response' });
  });

  it('donne offline pour une erreur réseau', async () => {
    const { client } = setup(() => {
      throw new TypeError('Network request failed');
    });

    await expectFailure(client.claim({ claimId: CLAIM_ID }), { kind: 'offline' });
  });
});

describe('mailAlertsApi.batchConversation', () => {
  it('envoie POST /mail/alerts/batches/:id/conversation, et rend la discussion du lot', async () => {
    const { client, calls } = setup(() =>
      json({ conversationId: CONVERSATION_ID, written: false }),
    );

    await expect(client.batchConversation(BATCH_ID)).resolves.toEqual({
      conversationId: CONVERSATION_ID,
      written: false,
    });

    expect(calls[0]?.url).toBe(`${BASE}/mail/alerts/batches/${BATCH_ID}/conversation`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it('garde le message du serveur pour un lot qui n’est plus connu (404)', async () => {
    const { client } = setup(() => json({ error: { code: 'not_found', message: GONE } }, 404));

    await expectFailure(client.batchConversation(BATCH_ID), {
      kind: 'server',
      status: 404,
      code: 'not_found',
      message: GONE,
    });
  });
});
