import { apiErrorSchema } from '@murphy/shared';
import { connect, type AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { buildTestApp } from '../test/helpers.js';
import { manualTimers } from '../test/timers.js';
import { utcDate } from './greetings/dates.js';
import { LlmError, type LlmClient } from './llm/client.js';

describe('buildApp wiring', () => {
  it('answers 429 on the 4th bad-code request with rateLimitMax 3', async () => {
    const { app } = await buildTestApp({ options: { rateLimitMax: 3 } });
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const response = await app.inject({
        method: 'GET',
        url: '/health',
        headers: { authorization: 'Bearer wrong-code-value' },
      });
      statuses.push(response.statusCode);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
  });

  it('does not trust x-forwarded-for: one client, one rate limit bucket', async () => {
    const { app } = await buildTestApp({ options: { rateLimitMax: 3 } });
    const statuses: number[] = [];
    for (let i = 1; i <= 4; i += 1) {
      const response = await app.inject({
        method: 'GET',
        url: '/health',
        headers: {
          authorization: 'Bearer wrong-code-value',
          'x-forwarded-for': `10.0.0.${String(i)}`,
        },
      });
      statuses.push(response.statusCode);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
  });

  it('defaults to 300 requests per minute', async () => {
    const { app, authHeaders } = await buildTestApp();
    const response = await app.inject({ method: 'GET', url: '/health', headers: authHeaders });
    expect(response.headers['x-ratelimit-limit']).toBe('300');
  });

  it('closes keep-alive connections on shutdown', async () => {
    const { app } = await buildTestApp();
    expect(app.initialConfig.forceCloseConnections).toBe(true);
  });

  it('accepts an empty JSON body on a route declared in another plugin', async () => {
    const { app, authHeaders } = await buildTestApp();
    await app.register((instance, _options, done) => {
      instance.post('/other', () => ({ ok: true }));
      done();
    });
    const response = await app.inject({
      method: 'POST',
      url: '/other',
      headers: { ...authHeaders, 'content-type': 'application/json' },
    });
    expect(response.statusCode).toBe(200);
  });

  it('answers 401 with the envelope on a wrong letter case', async () => {
    const { app, authHeaders } = await buildTestApp();
    const response = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { authorization: authHeaders.authorization.toUpperCase() },
    });
    expect(response.statusCode).toBe(401);
    expect(apiErrorSchema.parse(response.json()).error.code).toBe('unauthorized');
  });

  it('answers the 500 envelope when a route throws, without leaking the message', async () => {
    const { app, db, authHeaders } = await buildTestApp();
    db.conversations.list = () => {
      throw new Error('secret internal detail');
    };
    const response = await app.inject({
      method: 'GET',
      url: '/conversations',
      headers: authHeaders,
    });
    expect(response.statusCode).toBe(500);
    expect(apiErrorSchema.parse(response.json()).error.code).toBe('internal');
    expect(response.body).not.toContain('secret internal detail');
  });

  it('answers the 400 envelope on a malformed URL', async () => {
    const { app, authHeaders } = await buildTestApp();
    const response = await app.inject({ method: 'GET', url: '/%zz', headers: authHeaders });
    expect(response.statusCode).toBe(400);
    expect(apiErrorSchema.parse(response.json()).error.message).toBe('Requête invalide.');
  });

  it('answers « Requête invalide. » to garbage sent on a real socket', async () => {
    const { app } = await buildTestApp();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    const raw = await new Promise<string>((resolve, reject) => {
      const client = connect(port, '127.0.0.1', () => {
        client.write('this is not http\r\n\r\n');
      });
      let data = '';
      client.on('data', (chunk) => (data += String(chunk)));
      client.on('close', () => {
        resolve(data);
      });
      client.on('error', reject);
    });
    expect(raw).toContain('400 Bad Request');
    expect(raw).toContain('"message":"Requête invalide."');
  });

  it('aborts the replies in progress when it closes, before the connections drop', async () => {
    let modelSignal: AbortSignal | undefined;
    const llm: LlmClient = {
      // eslint-disable-next-line require-yield
      async *streamChat({ signal }) {
        modelSignal = signal;
        await new Promise<void>((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              resolve();
            },
            { once: true },
          );
        });
        throw new LlmError('aborted');
      },
      complete: () => Promise.resolve(''),
    };
    const { app, db, authHeaders } = await buildTestApp({ llm });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    const { id } = db.conversations.create();
    const response = await fetch(`http://127.0.0.1:${String(port)}/conversations/${id}/messages`, {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'Bonjour' }),
    });
    expect(response.status).toBe(200);
    await vi.waitFor(() => {
      expect(modelSignal).toBeDefined();
    });

    await app.close();
    // Already aborted: the closed connections are only noticed later.
    expect(modelSignal?.aborted).toBe(true);
  });

  it('accepts the largest timer delay', async () => {
    const { app } = await buildTestApp({
      options: { pingIntervalMs: 2_147_483_647, titleTimeoutMs: 2_147_483_647 },
    });
    expect(app).toBeDefined();
  });

  it.each([
    { name: 'rateLimitMax', value: 0 },
    { name: 'rateLimitMax', value: Number.NaN },
    { name: 'rateLimitMax', value: -1 },
    { name: 'rateLimitMax', value: 1.5 },
    { name: 'pingIntervalMs', value: 0 },
    { name: 'titleTimeoutMs', value: -5 },
    { name: 'pingIntervalMs', value: 2_147_483_648 },
    { name: 'titleTimeoutMs', value: 2_147_483_648 },
    { name: 'shutdownTimeoutMs', value: 0 },
    { name: 'shutdownTimeoutMs', value: 2_147_483_648 },
    { name: 'actionGraceMs', value: 0 },
  ])('rejects $name = $value', async ({ name, value }) => {
    await expect(buildTestApp({ options: { [name]: value } })).rejects.toThrow(name);
  });
});

describe('closing while the greetings are being prepared', () => {
  /** 2026-12-07T09:30:00.000Z: the clock of the database, and so of the greetings. */
  const NOW = Date.UTC(2026, 11, 7, 9, 30);

  interface LogEntry {
    level: number;
    msg?: string;
    [field: string]: unknown;
  }

  /**
   * An app on manual timers whose model ignores every abort: its replies and its greetings only end
   * once `release` is called. `close` closes the app, `closed()` says whether it has.
   */
  async function hangingApp() {
    const lines: string[] = [];
    const entries = () => lines.map((line) => JSON.parse(line) as LogEntry);
    const timers = manualTimers();
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let replyStarted = false;
    let greetingsAsked = false;
    const llm: LlmClient = {
      async *streamChat() {
        replyStarted = true;
        yield { type: 'text', text: 'Il est ' };
        await released;
      },
      complete: async () => {
        greetingsAsked = true;
        await released;
        return '';
      },
    };
    const onShutdownDeadline = vi.fn();
    const test = await buildTestApp({
      llm,
      timers,
      logLevel: 'info',
      loggerStream: { write: (line: string) => void lines.push(line) },
      dbOptions: { now: () => NOW },
      onShutdownDeadline,
    });
    return {
      test,
      timers,
      onShutdownDeadline,
      warnings: () => entries().filter((entry) => entry.level === 40),
      entries,
      release,
      async askGreetings() {
        const response = await test.app.inject({
          method: 'GET',
          url: `/greetings?date=${utcDate(NOW)}`,
          headers: test.authHeaders,
        });
        expect(response.statusCode).toBe(200);
        await vi.waitFor(() => {
          expect(greetingsAsked).toBe(true);
        });
      },
      async startReply() {
        await test.app.listen({ port: 0, host: '127.0.0.1' });
        const { port } = test.app.server.address() as AddressInfo;
        const { id } = test.db.conversations.create();
        test.db.conversations.rename(id, 'Titre');
        void fetch(`http://127.0.0.1:${String(port)}/conversations/${id}/messages`, {
          method: 'POST',
          headers: { ...test.authHeaders, 'content-type': 'application/json' },
          body: JSON.stringify({ content: 'Quelle heure est-il ?' }),
        })
          .then((answer) => answer.body?.cancel())
          .catch(() => undefined);
        await vi.waitFor(() => {
          expect(replyStarted).toBe(true);
        });
      },
    };
  }

  /** Lets every pending promise callback run. */
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it('stops waiting for greetings that ignore their abort at the deadline, and reports it', async () => {
    const app = await hangingApp();
    await app.askGreetings();

    let closed = false;
    const closing = app.test.app.close().then(() => {
      closed = true;
    });
    await settle();
    app.timers.advance(4_999);
    await settle();
    expect(closed).toBe(false);
    expect(app.warnings()).toEqual([]);

    app.timers.advance(1);
    await closing;
    expect(app.warnings()).toMatchObject([
      { pending: 0, greetingsPending: true, msg: 'shutdown deadline reached' },
    ]);
    expect(app.onShutdownDeadline).toHaveBeenCalledTimes(1);

    // Released before the database closes, so that the generation ends cleanly.
    app.release();
    await vi.waitFor(() => {
      expect(app.entries().some((entry) => entry.msg === 'greetings not prepared')).toBe(true);
    });
  });

  it('waits for the replies and the greetings within one and the same deadline', async () => {
    const app = await hangingApp();
    await app.askGreetings();
    await app.startReply();

    let closed = false;
    const closing = app.test.app.close().then(() => {
      closed = true;
    });
    await settle();
    app.timers.advance(4_999);
    await settle();
    expect(closed).toBe(false);

    app.timers.advance(1);
    await settle();
    expect(closed).toBe(true);
    await closing;
    expect(app.warnings()).toMatchObject([
      { pending: 1, greetingsPending: true, msg: 'shutdown deadline reached' },
    ]);
    expect(app.onShutdownDeadline).toHaveBeenCalledTimes(1);

    app.release();
    await vi.waitFor(() => {
      expect(app.entries().some((entry) => entry.msg === 'greetings not prepared')).toBe(true);
    });
  });
});
