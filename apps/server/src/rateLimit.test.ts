import { apiErrorSchema } from '@murphy/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { AUTH, buildMinimalApp } from '../test/minimalApp.js';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const BAD = { authorization: 'Bearer wrong' };

describe('rate limiting', () => {
  it('counts requests with a bad code: the 4th gets 429', async () => {
    app = await buildMinimalApp({ max: 3 });
    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({ method: 'GET', url: '/ping', headers: BAD });
      expect(res.statusCode).toBe(401);
    }
    const res = await app.inject({ method: 'GET', url: '/ping', headers: BAD });
    expect(res.statusCode).toBe(429);
  });

  it('limits valid requests too', async () => {
    app = await buildMinimalApp({ max: 3 });
    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({ method: 'GET', url: '/ping', headers: AUTH });
      expect(res.statusCode).toBe(200);
    }
    const res = await app.inject({ method: 'GET', url: '/ping', headers: AUTH });
    expect(res.statusCode).toBe(429);
  });

  it('answers 429 with the error envelope and a retry-after of one minute', async () => {
    app = await buildMinimalApp({ max: 1 });
    await app.inject({ method: 'GET', url: '/ping', headers: AUTH });
    const res = await app.inject({ method: 'GET', url: '/ping', headers: AUTH });
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe('60');
    const body = apiErrorSchema.parse(res.json());
    expect(body.error).toEqual({
      code: 'rate_limited',
      message: 'Trop de requêtes. Réessaie dans un instant.',
    });
  });

  it('limits the not-found handler', async () => {
    app = await buildMinimalApp({ max: 3 });
    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({ method: 'GET', url: '/nope', headers: AUTH });
      expect(res.statusCode).toBe(404);
    }
    const res = await app.inject({ method: 'GET', url: '/nope', headers: AUTH });
    expect(res.statusCode).toBe(429);
  });

  it('limits unknown routes called with a bad code', async () => {
    app = await buildMinimalApp({ max: 3 });
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      statuses.push((await app.inject({ method: 'GET', url: '/nope' })).statusCode);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
  });

  it('ignores X-Forwarded-For: rotating values give no new budget', async () => {
    app = await buildMinimalApp({ max: 3 });
    const statuses: number[] = [];
    for (let i = 1; i <= 4; i += 1) {
      const res = await app.inject({
        method: 'GET',
        url: '/ping',
        headers: { ...BAD, 'x-forwarded-for': `10.0.0.${String(i)}` },
      });
      statuses.push(res.statusCode);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
  });

  it('shares one budget across routes and query strings', async () => {
    app = await buildMinimalApp({ max: 3 });
    const urls = ['/ping', '/ping?x=1', '/nope', '/ping'];
    const statuses: number[] = [];
    for (const url of urls) {
      statuses.push((await app.inject({ method: 'GET', url, headers: AUTH })).statusCode);
    }
    expect(statuses).toEqual([200, 200, 404, 429]);
  });
});
