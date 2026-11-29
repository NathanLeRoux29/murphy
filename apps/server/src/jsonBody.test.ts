import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { acceptEmptyJsonBody } from './jsonBody.js';

async function build() {
  const app = Fastify();
  acceptEmptyJsonBody(app);
  app.post('/echo', (request) => ({ body: request.body ?? null }));
  await app.ready();
  return app;
}

const JSON_TYPE = { 'content-type': 'application/json' };

describe('acceptEmptyJsonBody', () => {
  it('accepts an empty body with a JSON content type', async () => {
    const app = await build();
    const response = await app.inject({ method: 'POST', url: '/echo', headers: JSON_TYPE });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ body: null });
    await app.close();
  });

  it('still parses a JSON body', async () => {
    const app = await build();
    const response = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: JSON_TYPE,
      payload: '{"a":1}',
    });
    expect(response.json()).toEqual({ body: { a: 1 } });
    await app.close();
  });

  it('refuses invalid JSON with a 400', async () => {
    const app = await build();
    const response = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: JSON_TYPE,
      payload: '{nope',
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it.each(['{"__proto__":{"x":1}}', '{"constructor":{"prototype":{"x":1}}}'])(
    'refuses poisoned JSON %s with a 400',
    async (payload) => {
      const app = await build();
      const response = await app.inject({
        method: 'POST',
        url: '/echo',
        headers: JSON_TYPE,
        payload,
      });
      expect(response.statusCode).toBe(400);
      await app.close();
    },
  );
});
