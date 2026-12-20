import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { object, string } from 'zod';
import { closedPortUrl } from '../../test/fakeLlm.js';
import { startLocalHttpServer, type LocalHttpServer } from '../../test/httpServer.js';
import { manualTimers } from '../../test/timers.js';
import { createGoogleHttp, GOOGLE_TIMEOUT_MS, GoogleError, MAX_RESPONSE_BYTES } from './http.js';

const ACCESS_TOKEN = 'jeton-acces-http-test';
const SECRET = 'secret-client-http-test';
const answerSchema = object({ value: string() });

/** The text of an error, every own property included: what could ever reach a log. */
function everything(error: unknown): string {
  return JSON.stringify(error, Object.getOwnPropertyNames(error));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      resolve(Buffer.concat(parts).toString('utf8'));
    });
  });
}

describe('the requests to Google', () => {
  const signal = new AbortController().signal;
  let server: LocalHttpServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  async function serve(
    handle: (req: IncomingMessage, res: ServerResponse) => void,
  ): Promise<LocalHttpServer> {
    server = await startLocalHttpServer(handle);
    return server;
  }

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  };

  it('reads a JSON answer checked by its schema, with the access token in the header only', async () => {
    const { url, requests } = await serve((_req, res) => {
      json(res, 200, { value: 'ok', extra: 1 });
    });
    const http = createGoogleHttp();
    await expect(
      http.json({ url: `${url}/calendar`, accessToken: ACCESS_TOKEN }, answerSchema, signal),
    ).resolves.toEqual({ value: 'ok' });
    expect(requests[0]?.method).toBe('GET');
    expect(requests[0]?.path).toBe('/calendar');
    expect(requests[0]?.headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(requests[0]?.headers.accept).toBe('application/json');
  });

  it('posts a form, without any authorization header', async () => {
    let body = '';
    const { url, requests } = await serve((req, res) => {
      void readBody(req).then((text) => {
        body = text;
        json(res, 200, { value: 'ok' });
      });
    });
    const http = createGoogleHttp();
    await http.json(
      { url: `${url}/token`, form: { grant_type: 'refresh_token', client_secret: SECRET } },
      answerSchema,
      signal,
    );
    expect(requests[0]?.method).toBe('POST');
    expect(requests[0]?.headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(requests[0]?.headers.authorization).toBeUndefined();
    expect(new URLSearchParams(body).get('client_secret')).toBe(SECRET);
  });

  it('sends a request whose answer is not read', async () => {
    const { url } = await serve((_req, res) => {
      res.writeHead(200).end('ignoré');
    });
    await expect(
      createGoogleHttp().send({ url: `${url}/revoke`, form: { token: 'x' } }, signal),
    ).resolves.toBeUndefined();
  });

  it('posts a JSON body, for a write of the calendar', async () => {
    let body = '';
    const { url, requests } = await serve((req, res) => {
      void readBody(req).then((text) => {
        body = text;
        json(res, 200, { value: 'ok' });
      });
    });
    await expect(
      createGoogleHttp().json(
        {
          url: `${url}/events`,
          method: 'POST',
          json: { summary: 'Nouveau', start: { dateTime: '2026-12-08T14:30:00' } },
          accessToken: ACCESS_TOKEN,
        },
        answerSchema,
        signal,
      ),
    ).resolves.toEqual({ value: 'ok' });
    expect(requests[0]?.method).toBe('POST');
    expect(requests[0]?.headers['content-type']).toBe('application/json');
    expect(requests[0]?.headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(JSON.parse(body)).toEqual({
      summary: 'Nouveau',
      start: { dateTime: '2026-12-08T14:30:00' },
    });
  });

  it('sends the version of the event in If-Match, on a patch as on a delete', async () => {
    const { url, requests } = await serve((req, res) => {
      if (req.method === 'DELETE') {
        res.writeHead(204).end();
        return;
      }
      json(res, 200, { value: 'ok' });
    });
    const http = createGoogleHttp();
    await http.json(
      {
        url: `${url}/events/1`,
        method: 'PATCH',
        json: {},
        ifMatch: '"v1"',
        accessToken: ACCESS_TOKEN,
      },
      answerSchema,
      signal,
    );
    expect(requests[0]?.method).toBe('PATCH');
    expect(requests[0]?.headers['if-match']).toBe('"v1"');
    await http.send(
      { url: `${url}/events/1`, method: 'DELETE', ifMatch: '"v2"', accessToken: ACCESS_TOKEN },
      signal,
    );
    expect(requests[1]?.method).toBe('DELETE');
    expect(requests[1]?.headers['if-match']).toBe('"v2"');
  });

  it('turns `invalid_grant` into a lost connection', async () => {
    const { url } = await serve((_req, res) => {
      json(res, 400, { error: 'invalid_grant', error_description: 'Token has been revoked.' });
    });
    const error: unknown = await createGoogleHttp()
      .json({ url, form: { refresh_token: 'r' } }, answerSchema, signal)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GoogleError);
    expect(error).toMatchObject({ reason: 'disconnected', status: 400 });
    expect((error as Error).message).toBe('Google connection lost.');
  });

  it.each([
    [400, { error: 'invalid_client' }],
    [400, 'pas du JSON'],
    [401, { error: { code: 401 } }],
    [500, { error: 'invalid_grant_but_not_quite' }],
    [503, ''],
  ])(
    'turns any other error answer (%i) into an outage, keeping its status',
    async (status, body) => {
      const { url } = await serve((_req, res) => {
        res.writeHead(status).end(typeof body === 'string' ? body : JSON.stringify(body));
      });
      const error: unknown = await createGoogleHttp()
        .json({ url }, answerSchema, signal)
        .catch((caught: unknown) => caught);
      expect(error).toMatchObject({ reason: 'unavailable', status });
      expect((error as Error).message).toBe('Google unavailable.');
    },
  );

  it('turns a 404 into a resource not found, keeping its status', async () => {
    const { url } = await serve((_req, res) => {
      json(res, 404, { error: { code: 404, message: 'Requested entity was not found.' } });
    });
    const error: unknown = await createGoogleHttp()
      .json({ url, accessToken: ACCESS_TOKEN }, answerSchema, signal)
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ reason: 'notFound', status: 404, refusal: null });
    expect((error as Error).message).toBe('Google resource not found.');
  });

  it.each([
    [{ errors: [{ reason: 'insufficientPermissions' }] }],
    [{ status: 'PERMISSION_DENIED', details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] }],
  ])('turns a 403 for a right withdrawn into a lost connection', async (detail) => {
    const { url } = await serve((_req, res) => {
      json(res, 403, { error: { code: 403, message: 'Insufficient Permission', ...detail } });
    });
    await expect(
      createGoogleHttp().json({ url, accessToken: ACCESS_TOKEN }, answerSchema, signal),
    ).rejects.toMatchObject({ reason: 'disconnected', status: 403 });
  });

  it('keeps another 403, a quota, as an outage', async () => {
    const { url } = await serve((_req, res) => {
      json(res, 403, {
        error: { code: 403, errors: [{ reason: 'userRateLimitExceeded' }], message: 'Quota' },
      });
    });
    await expect(
      createGoogleHttp().json({ url, accessToken: ACCESS_TOKEN }, answerSchema, signal),
    ).rejects.toMatchObject({ reason: 'unavailable', status: 403 });
  });

  it.each([
    [429, 'Mail sending limit exceeded for user.', 'sending_limit'],
    [400, 'Invalid To header', 'address'],
    [400, 'Recipient address required', 'address'],
    [400, 'Invalid Cc header', 'address'],
    [400, "Précondition échouée d'une autre sorte", 'other'],
  ] as const)(
    'turns a %i of a refusable request (%s) into a refusal, its kind alone kept',
    async (status, message, refusal) => {
      const { url } = await serve((_req, res) => {
        json(res, status, { error: { code: status, message, errors: [{ message }] } });
      });
      const error: unknown = await createGoogleHttp()
        .json(
          { url, method: 'POST', json: { raw: 'x' }, accessToken: ACCESS_TOKEN, refusable: true },
          answerSchema,
          signal,
        )
        .catch((caught: unknown) => caught);
      expect(error).toMatchObject({ reason: 'refused', status, refusal });
      expect((error as Error).message).toBe('Google refused the request.');
      expect(everything(error)).not.toContain(message);
    },
  );

  it('turns any 429 of a refusable request into the limit of the day, whatever its message', async () => {
    const { url } = await serve((_req, res) => {
      json(res, 429, { error: { code: 429, message: 'User-rate limit exceeded' } });
    });
    await expect(
      createGoogleHttp().json(
        { url, accessToken: ACCESS_TOKEN, refusable: true },
        answerSchema,
        signal,
      ),
    ).rejects.toMatchObject({ reason: 'refused', status: 429, refusal: 'sending_limit' });
  });

  it('keeps a 429 or a 400 of a request that is not refusable as an outage', async () => {
    let answer: [number, string] = [429, 'Mail sending limit exceeded'];
    const { url } = await serve((_req, res) => {
      json(res, answer[0], { error: { code: answer[0], message: answer[1] } });
    });
    const http = createGoogleHttp();
    await expect(
      http.json({ url, accessToken: ACCESS_TOKEN }, answerSchema, signal),
    ).rejects.toMatchObject({ reason: 'unavailable', status: 429, refusal: null });
    answer = [400, 'Invalid To header'];
    await expect(
      http.json({ url, accessToken: ACCESS_TOKEN }, answerSchema, signal),
    ).rejects.toMatchObject({ reason: 'unavailable', status: 400 });
  });

  it('reads an answer up to the bound the request gives, past the usual one', async () => {
    const value = 'x'.repeat(MAX_RESPONSE_BYTES + 10);
    const { url } = await serve((_req, res) => {
      json(res, 200, { value });
    });
    const http = createGoogleHttp();
    await expect(http.json({ url }, answerSchema, signal)).rejects.toMatchObject({
      reason: 'unreadable',
    });
    await expect(
      http.json({ url, maxBytes: MAX_RESPONSE_BYTES + 100 }, answerSchema, signal),
    ).resolves.toEqual({ value });
  });

  it('waits as long as the request says, when it gives its own delay', async () => {
    const timers = manualTimers();
    const { url, requests } = await serve(() => undefined);
    const attempt = createGoogleHttp({ timers })
      .json({ url, timeoutMs: GOOGLE_TIMEOUT_MS * 6 }, answerSchema, signal)
      .catch((caught: unknown) => caught);
    await expect.poll(() => requests.length).toBe(1);
    timers.advance(GOOGLE_TIMEOUT_MS * 6 - 1);
    expect(timers.pending()).toBe(1);
    timers.advance(1);
    expect(await attempt).toMatchObject({ reason: 'unavailable' });
  });

  it('turns an error answer too large to read into an outage', async () => {
    const { url } = await serve((_req, res) => {
      res.writeHead(400).end(`{"error":"invalid_grant","pad":"${'x'.repeat(100_000)}"}`);
    });
    await expect(createGoogleHttp().json({ url }, answerSchema, signal)).rejects.toMatchObject({
      reason: 'unavailable',
    });
  });

  it.each([
    ['no JSON', (res: ServerResponse) => res.writeHead(200).end('<html>')],
    ['JSON of another shape', (res: ServerResponse) => res.writeHead(200).end('{"value":1}')],
    [
      'an announced size over the limit',
      (res: ServerResponse) =>
        res
          .writeHead(200, { 'content-length': String(MAX_RESPONSE_BYTES + 1) })
          .end('{"value":"x"}'),
    ],
    [
      'a body over the limit',
      (res: ServerResponse) => {
        res.writeHead(200);
        res.end(`{"value":"${'x'.repeat(MAX_RESPONSE_BYTES)}"}`);
      },
    ],
  ])('fails as unreadable on %s', async (_, answer) => {
    const { url } = await serve((_req, res) => {
      answer(res);
    });
    const error: unknown = await createGoogleHttp()
      .json({ url, accessToken: ACCESS_TOKEN }, answerSchema, signal)
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ reason: 'unreadable', status: 200 });
    expect((error as Error).message).toBe('Google answer unreadable.');
  });

  it('never follows a redirect', async () => {
    const { url, requests } = await serve((req, res) => {
      if (req.url === '/ailleurs') json(res, 200, { value: 'suivi' });
      else res.writeHead(302, { location: '/ailleurs' }).end();
    });
    await expect(createGoogleHttp().json({ url }, answerSchema, signal)).rejects.toMatchObject({
      reason: 'unavailable',
    });
    expect(requests).toHaveLength(1);
  });

  it('fails when Google cannot be reached, never with the original error nor a token', async () => {
    const url = (await closedPortUrl()).replace(/\/v1$/, '');
    const error: unknown = await createGoogleHttp()
      .json(
        { url, accessToken: ACCESS_TOKEN, form: { client_secret: SECRET } },
        answerSchema,
        signal,
      )
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ reason: 'unavailable', status: null });
    expect((error as Error).cause).toBeUndefined();
    expect(everything(error)).not.toContain(ACCESS_TOKEN);
    expect(everything(error)).not.toContain(SECRET);
  });

  it('gives up once its delay is over, waiting for the answer', async () => {
    const timers = manualTimers();
    const { url, requests } = await serve(() => undefined);
    const attempt = createGoogleHttp({ timers })
      .json({ url }, answerSchema, signal)
      .catch((caught: unknown) => caught);
    await expect.poll(() => requests.length).toBe(1);
    timers.advance(GOOGLE_TIMEOUT_MS - 1);
    timers.advance(1);
    expect(await attempt).toMatchObject({ reason: 'unavailable' });
    expect(timers.pending()).toBe(0);
    expect(GOOGLE_TIMEOUT_MS).toBe(10_000);
  });

  it('gives up once its delay is over, reading the answer included', async () => {
    const timers = manualTimers();
    const { url } = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"value":');
    });
    const http = createGoogleHttp({ timers });
    const attempt = http.json({ url }, answerSchema, signal).catch((caught: unknown) => caught);
    await new Promise((resolve) => setTimeout(resolve, 50));
    timers.advance(GOOGLE_TIMEOUT_MS);
    expect(await attempt).toMatchObject({ reason: 'unavailable' });
    expect(timers.pending()).toBe(0);
  });

  it('stops with the signal of the caller, rejecting with its reason', async () => {
    const { url, requests } = await serve(() => undefined);
    const controller = new AbortController();
    const attempt = createGoogleHttp()
      .send({ url }, controller.signal)
      .catch((caught: unknown) => caught);
    await expect.poll(() => requests.length).toBe(1);
    const reason = new Error('arrêt');
    controller.abort(reason);
    expect(await attempt).toBe(reason);
  });

  it('fails an error answer to a request whose answer is not read', async () => {
    const { url } = await serve((_req, res) => {
      json(res, 400, { error: 'invalid_token' });
    });
    await expect(createGoogleHttp().send({ url }, signal)).rejects.toMatchObject({
      reason: 'unavailable',
      status: 400,
    });
  });
});
