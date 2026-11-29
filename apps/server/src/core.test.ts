import { apiErrorSchema } from '@murphy/shared';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { AUTH, fastifyOptions, routes, TOKEN } from '../test/minimalApp.js';
import { registerCore } from './core.js';

describe('registerCore', () => {
  it('wires the error handler, the rate limit and the authentication', async () => {
    const app = Fastify(fastifyOptions({}));
    await registerCore(app, { rateLimitMax: 4, accessToken: TOKEN });
    await app.register(routes);
    await app.ready();

    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      statuses.push(
        (await app.inject({ method: 'GET', url: '/ping', headers: { authorization: 'Bearer x' } }))
          .statusCode,
      );
    }
    expect(statuses).toEqual([401, 401, 401, 401]);
    const limited = await app.inject({ method: 'GET', url: '/ping', headers: AUTH });
    expect(limited.statusCode).toBe(429);
    expect(apiErrorSchema.parse(limited.json()).error.code).toBe('rate_limited');

    const other = Fastify(fastifyOptions({}));
    await registerCore(other, { rateLimitMax: 100, accessToken: TOKEN });
    await other.register(routes);
    const boom = await other.inject({ method: 'GET', url: '/boom', headers: AUTH });
    expect(boom.statusCode).toBe(500);
    expect(apiErrorSchema.parse(boom.json()).error.code).toBe('internal');
    await app.close();
    await other.close();
  });
});
