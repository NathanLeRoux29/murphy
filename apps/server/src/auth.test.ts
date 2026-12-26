import { apiErrorSchema } from '@murphy/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildMinimalApp, TOKEN } from '../test/minimalApp.js';
import { registerAuth } from './auth.js';
import { registerRateLimit } from './rateLimit.js';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function statusWith(headers: Record<string, string>, token?: string, method = 'GET') {
  app = await buildMinimalApp(token === undefined ? {} : { token });
  return app.inject({ method: method as 'GET', url: '/ping', headers });
}

describe('authentication', () => {
  it('rejects a request without header, with the envelope and WWW-Authenticate', async () => {
    const res = await statusWith({});
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer');
    const body = apiErrorSchema.parse(res.json());
    expect(body.error).toEqual({ code: 'unauthorized', message: "Code d'accès incorrect." });
  });

  it('rejects the Basic scheme', async () => {
    expect((await statusWith({ authorization: `Basic ${TOKEN}` })).statusCode).toBe(401);
  });

  it.each([
    ['same length', 'b'.repeat(TOKEN.length)],
    ['shorter', TOKEN.slice(0, -1)],
    ['longer', `${TOKEN}x`],
  ])('rejects a Bearer code that is %s', async (_name, code) => {
    expect((await statusWith({ authorization: `Bearer ${code}` })).statusCode).toBe(401);
  });

  it('accepts the right code', async () => {
    const res = await statusWith({ authorization: `Bearer ${TOKEN}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });

  it('accepts the scheme in any case', async () => {
    expect((await statusWith({ authorization: `bearer ${TOKEN}` })).statusCode).toBe(200);
    await app?.close();
    expect((await statusWith({ authorization: `BEARER ${TOKEN}` })).statusCode).toBe(200);
  });

  it.each([
    `xBearer ${TOKEN}`,
    `Bearer  ${TOKEN}`,
    `Bearer ${TOKEN} `,
    `Bearer${TOKEN}`,
    'Bearer ',
  ])('rejects the malformed header %j', async (header) => {
    expect((await statusWith({ authorization: header })).statusCode).toBe(401);
  });

  it('never authenticates with an empty configured token', async () => {
    for (const headers of [{}, { authorization: 'Bearer ' }, { authorization: 'Bearer' }]) {
      const res = await statusWith(headers, '');
      expect(res.statusCode).toBe(401);
      await app?.close();
    }
  });

  it('rejects 300 wrong codes of the right length', async () => {
    app = await buildMinimalApp({ max: 100000 });
    for (let i = 0; i < 300; i += 1) {
      const code = `${String(i).padStart(3, '0')}${'z'.repeat(TOKEN.length - 3)}`;
      const res = await app.inject({
        method: 'GET',
        url: '/ping',
        headers: { authorization: `Bearer ${code}` },
      });
      expect(res.statusCode).toBe(401);
    }
  });

  it.each(['HEAD', 'OPTIONS'])('rejects %s without a code', async (method) => {
    expect((await statusWith({}, undefined, method)).statusCode).toBe(401);
  });

  it('never parses the body of an unauthorized request', async () => {
    app = await buildMinimalApp();
    const res = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { authorization: 'Bearer wrong', 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(res.statusCode).toBe(401);
  });

  describe('a route declared without the access code', () => {
    /** The app of the tests, with `GET /open` declared without the access code. */
    async function withOpenRoute(): Promise<FastifyInstance> {
      const built = Fastify();
      await registerRateLimit(built, { max: 1000 });
      registerAuth(built, TOKEN);
      await built.register((scope, _opts, done) => {
        scope.get('/open', { config: { withoutAccessCode: true } }, () => ({ open: true }));
        scope.get('/closed', () => ({ open: false }));
        done();
      });
      await built.ready();
      return built;
    }

    it('answers that route without a code, and with any code', async () => {
      app = await withOpenRoute();
      expect((await app.inject({ method: 'GET', url: '/open' })).json()).toEqual({ open: true });
      const wrong = await app.inject({
        method: 'GET',
        url: '/open?x=1',
        headers: { authorization: 'Bearer faux' },
      });
      expect(wrong.statusCode).toBe(200);
    });

    it('still asks for the code everywhere else: the other routes, other methods, unknown paths', async () => {
      app = await withOpenRoute();
      for (const [method, url] of [
        ['GET', '/closed'],
        ['POST', '/open'],
        ['GET', '/open/plus'],
        ['GET', '/inconnue'],
      ] as const) {
        expect((await app.inject({ method, url })).statusCode, `${method} ${url}`).toBe(401);
      }
    });
  });

  it('throws when the rate limiter is missing', () => {
    const bare = Fastify();
    expect(() => {
      registerAuth(bare, TOKEN);
    }).toThrow(/rateLimit/);
  });
});
