import { connect } from 'node:net';
import { APICallError } from 'ai';
import { describe, expect, it } from 'vitest';
import { buildTestApp, startTestServer, TEST_TOKEN } from '../test/helpers.js';
import { LlmError } from './llm/client.js';
import { buildLoggerOptions } from './logger.js';

const { serializers } = buildLoggerOptions({ logLevel: 'info' });
// Typed by Fastify for its own errors only: the serializer receives whatever is logged as `err`.
const serializeError = serializers.err as unknown as (error: unknown) => Record<string, unknown>;

function loggedPath(url: string): unknown {
  return serializers.req({ method: 'GET', url, id: 'req-1' }).path;
}

describe('buildLoggerOptions', () => {
  it('takes the level from the config', () => {
    expect(buildLoggerOptions({ logLevel: 'warn' }).level).toBe('warn');
  });

  it('logs only the method, the path without query string and the request id', async () => {
    const lines: string[] = [];
    const { app, authHeaders } = await buildTestApp({
      logLevel: 'info',
      loggerStream: { write: (line: string) => lines.push(line) },
    });
    await app.inject({ method: 'GET', url: '/conversations?secret=hunter2', headers: authHeaders });
    await app.inject({
      method: 'GET',
      url: '/conversations',
      headers: { authorization: 'Bearer wrong-code-value' },
    });

    const output = lines.join('');
    expect(output).toContain('"path":"/conversations"');
    expect(output).not.toContain('hunter2');
    expect(output).not.toContain('secret=');
    expect(output).not.toContain(TEST_TOKEN);
    expect(output).not.toContain('wrong-code-value');
    const request = lines
      .map((line) => JSON.parse(line) as { req?: Record<string, unknown> })
      .find((entry) => entry.req !== undefined)?.req;
    expect(Object.keys(request ?? {}).sort()).toEqual(['id', 'method', 'path']);
    expect(request).toMatchObject({ method: 'GET', path: '/conversations' });
  });

  describe('the logged path', () => {
    it.each([
      { url: '/health', path: '/health' },
      { url: '/health?x=secret', path: '/health' },
      { url: '/health#frag', path: '/health' },
      { url: '/health?x=1#frag', path: '/health' },
      { url: '/a#b?c', path: '/a' },
      { url: 'http://user:pass@host/health?x=secret#frag', path: '/health' },
      { url: 'HTTPS://host:8443/conversations/1', path: '/conversations/1' },
      { url: 'http://user:pass@host', path: '/' },
      { url: 'http://user:pass@host?x=secret', path: '/' },
      { url: '//user:pass@host/health', path: '/health' },
    ])('logs $url as $path', ({ url, path }) => {
      expect(loggedPath(url)).toBe(path);
    });

    it.each(['*', 'host:443', 'user:pass@host', 'mailto:someone'])(
      'never logs a target that is not a path: %s',
      (url) => {
        expect(loggedPath(url)).toBe('<non-path target>');
      },
    );
  });

  describe('the error serializer', () => {
    it('keeps only the type, the message and the stack of an ordinary error', () => {
      const error = Object.assign(new TypeError('boom'), {
        url: 'http://llm.test/v1',
        body: 'the request body',
        cause: new Error('the cause'),
      });
      const logged = serializeError(error);
      expect(Object.keys(logged).sort()).toEqual(['message', 'stack', 'type']);
      expect(logged).toEqual({ type: 'TypeError', message: 'boom', stack: error.stack });
    });

    it('keeps only the kind and the status of a model error', () => {
      expect(serializeError(new LlmError('http', 500))).toEqual({ kind: 'http', status: 500 });
      expect(serializeError(new LlmError('network'))).toEqual({ kind: 'network' });
    });

    it('keeps only the type of an AI SDK error: its message and stack carry the model URL', () => {
      const error = new APICallError({
        message: 'Cannot connect to http://llm.test:9999/v1',
        url: 'http://llm.test:9999/v1/chat/completions',
        requestBodyValues: { messages: [{ role: 'user', content: 'Bonjour' }] },
        statusCode: 500,
        responseBody: 'the response body',
      });
      expect(serializeError(error)).toEqual({ type: 'AI_APICallError' });
    });

    it('keeps only the type of a thrown value that is not an error', () => {
      expect(serializeError('a secret string')).toEqual({ type: 'string' });
      expect(serializeError({ url: 'http://llm.test' })).toEqual({ type: 'object' });
    });
  });

  it.each([
    { name: 'req.headers.authorization', fields: { req: { headers: { authorization: 'S' } } } },
    { name: 'req.headers.cookie', fields: { req: { headers: { cookie: 'S' } } } },
    { name: 'headers.authorization', fields: { headers: { authorization: 'S' } } },
    { name: 'headers.cookie', fields: { headers: { cookie: 'S' } } },
    { name: 'config.accessToken', fields: { config: { accessToken: 'S' } } },
    { name: 'config.llm.apiKey', fields: { config: { llm: { apiKey: 'S' } } } },
    { name: 'accessToken', fields: { accessToken: 'S' } },
    { name: 'apiKey', fields: { apiKey: 'S' } },
  ])('masks $name when it is logged by mistake', async ({ name, fields }) => {
    const lines: string[] = [];
    const { app } = await buildTestApp({
      logLevel: 'info',
      loggerStream: { write: (line: string) => lines.push(line) },
    });
    const secret = `the-secret-${name}`;
    // The leaf value 'S' becomes the secret, wherever the path puts it.
    app.log.info(JSON.parse(JSON.stringify(fields).replace('"S"', JSON.stringify(secret))));
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    const value = name.split('.').reduce<unknown>((node, key) => {
      return typeof node === 'object' && node !== null
        ? (node as Record<string, unknown>)[key]
        : undefined;
    }, entry);
    // Under `req`, the request serializer already drops every header: the mask is a second net.
    expect(value).toBe(name.startsWith('req.') ? undefined : '[masqué]');
    expect(lines[0]).not.toContain(secret);
  });

  it('never copies the message of an error into the log message', async () => {
    const lines: string[] = [];
    const { app, db, authHeaders } = await buildTestApp({
      logLevel: 'info',
      loggerStream: { write: (line: string) => lines.push(line) },
    });
    db.conversations.list = () => {
      throw new APICallError({
        message: 'Cannot connect to http://secret-model-host:1/v1',
        url: 'http://secret-model-host:1/v1/chat/completions',
        requestBodyValues: {},
      });
    };
    const response = await app.inject({
      method: 'GET',
      url: '/conversations',
      headers: authHeaders,
    });
    expect(response.statusCode).toBe(500);
    const output = lines.join('');
    expect(output).toContain('AI_APICallError');
    expect(output).not.toContain('secret-model-host');
  });
});

/** Sends a raw request on a socket and resolves with the raw response once the server closes it. */
function rawRequest(port: number, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const client = connect(port, '127.0.0.1', () => {
      client.write(request);
    });
    let data = '';
    client.on('data', (chunk) => (data += String(chunk)));
    client.on('close', () => {
      resolve(data);
    });
    client.on('error', reject);
  });
}

describe('log privacy', () => {
  const API_KEY = 'test-api-key';
  const WRONG_CODE = 'wrong-code-value-123';
  const QUESTION = 'Ma question très personnelle';
  const REPLY = 'Une réponse tout aussi privée';
  const INTERNAL_DETAIL = 'boom interne';

  it('logs no secret, no message, no reply and no model address, even at trace level', async () => {
    const lines: string[] = [];
    const server = await startTestServer({
      logLevel: 'trace',
      loggerStream: { write: (line: string) => lines.push(line) },
    });
    const { url, authHeaders, fake, db } = server;
    const modelAddress = new URL(fake.baseUrl).host;
    const json = { ...authHeaders, 'content-type': 'application/json' };

    // A 200, and a 401 with a wrong code.
    expect((await fetch(`${url}/health`, { headers: authHeaders })).status).toBe(200);
    const refused = await fetch(`${url}/health`, {
      headers: { authorization: `Bearer ${WRONG_CODE}` },
    });
    expect(refused.status).toBe(401);

    // A message sent and answered.
    fake.enqueueStream({ kind: 'stream', chunks: [REPLY] });
    const answered = db.conversations.create();
    db.conversations.rename(answered.id, 'Titre');
    const sent = await fetch(`${url}/conversations/${answered.id}/messages`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ content: QUESTION }),
    });
    expect(await sent.text()).toContain(REPLY);

    // A model 500 whose body echoes the message, the key and the model URL.
    fake.enqueueStream({
      kind: 'error',
      status: 500,
      body: { error: { message: `${QUESTION} ${API_KEY} ${fake.baseUrl}` } },
    });
    const failed = db.conversations.create();
    db.conversations.rename(failed.id, 'Titre');
    const failedResponse = await fetch(`${url}/conversations/${failed.id}/messages`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ content: QUESTION }),
    });
    expect(await failedResponse.text()).toContain('llm_error');

    // An internal error: its original message is logged, the answer stays generic.
    const list = db.conversations.list.bind(db.conversations);
    db.conversations.list = () => {
      throw new Error(INTERNAL_DETAIL);
    };
    const internal = await fetch(`${url}/conversations`, { headers: authHeaders });
    expect(internal.status).toBe(500);
    expect(await internal.text()).not.toContain(INTERNAL_DETAIL);
    db.conversations.list = list;

    // A malformed URL, and an absolute-form target carrying credentials, a query and a fragment.
    expect((await fetch(`${url}/%zz`, { headers: authHeaders })).status).toBe(400);
    const absolute = await rawRequest(
      Number(new URL(url).port),
      `GET http://user:pass@host/health?x=secret#frag HTTP/1.1\r\nhost: host\r\nauthorization: Bearer ${TEST_TOKEN}\r\nconnection: close\r\n\r\n`,
    );
    expect(absolute).toMatch(/^HTTP\/1\.1 \d{3}/);

    await server.app.close();
    const output = lines.join('');
    expect(output).toContain(INTERNAL_DETAIL);
    expect(output).toContain('reply stream ended');
    for (const forbidden of [
      TEST_TOKEN,
      WRONG_CODE,
      API_KEY,
      fake.baseUrl,
      modelAddress,
      QUESTION,
      REPLY,
      'secret',
      'pass',
      'frag',
    ]) {
      expect(output, forbidden).not.toContain(forbidden);
    }
  });
});
