import { apiErrorSchema } from '@murphy/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AppError,
  conflict,
  invalidRequest,
  notFound,
  registerErrorHandler,
  unauthorized,
} from './errors.js';
import { registerAuth } from './auth.js';
import { registerRateLimit } from './rateLimit.js';

const TOKEN = 'a-very-long-access-token';
const AUTH = { authorization: `Bearer ${TOKEN}` };

interface Options {
  max?: number;
  bodyLimit?: number;
  logStream?: { write: (line: string) => void };
}

async function buildApp({
  max = 1000,
  bodyLimit,
  logStream,
}: Options = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: logStream === undefined ? false : { level: 'error', stream: logStream },
    ...(bodyLimit === undefined ? {} : { bodyLimit }),
  });
  registerErrorHandler(app);
  await registerRateLimit(app, { max });
  registerAuth(app, TOKEN);
  await app.register((instance, _opts, done) => {
    instance.get('/ping', () => ({ ok: true }));
    instance.post('/echo', (request) => ({ body: request.body }));
    instance.get('/app-error', () => {
      throw new AppError(409, 'conflict', 'Déjà là.');
    });
    instance.get('/invalid', () => {
      throw invalidRequest('Champ manquant.');
    });
    instance.get('/missing', () => {
      throw notFound('Introuvable.');
    });
    instance.get('/conflict', () => {
      throw conflict('Conflit.');
    });
    instance.get('/unauthorized', () => {
      throw unauthorized();
    });
    instance.get('/boom', () => {
      throw new Error('secret internal detail');
    });
    done();
  });
  await app.ready();
  return app;
}

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function expectEnvelope(body: string, code: string): { code: string; message: string } {
  const parsed = apiErrorSchema.parse(JSON.parse(body));
  expect(parsed.error.code).toBe(code);
  return parsed.error;
}

describe('authentication', () => {
  it('rejects a request without header', async () => {
    app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/ping' });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer');
    expect(expectEnvelope(res.body, 'unauthorized').message).toBe("Code d'accès incorrect.");
  });

  it('rejects the Basic scheme', async () => {
    app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: '/ping',
      headers: { authorization: `Basic ${TOKEN}` },
    });
    expect(res.statusCode).toBe(401);
    expectEnvelope(res.body, 'unauthorized');
  });

  it.each([
    ['same length', 'b'.repeat(TOKEN.length)],
    ['shorter', TOKEN.slice(0, -1)],
    ['longer', `${TOKEN}x`],
  ])('rejects a Bearer code that is %s', async (_name, code) => {
    app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: '/ping',
      headers: { authorization: `Bearer ${code}` },
    });
    expect(res.statusCode).toBe(401);
    expectEnvelope(res.body, 'unauthorized');
  });

  it('accepts the right code', async () => {
    app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/ping', headers: AUTH });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });

  it('never parses the body of an unauthorized request', async () => {
    app = await buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { authorization: 'Bearer wrong', 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(res.statusCode).toBe(401);
    expectEnvelope(res.body, 'unauthorized');
  });
});

describe('rate limiting', () => {
  it('counts requests with a bad code: the 4th gets 429', async () => {
    app = await buildApp({ max: 3 });
    const bad = { authorization: 'Bearer wrong' };
    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({ method: 'GET', url: '/ping', headers: bad });
      expect(res.statusCode).toBe(401);
    }
    const res = await app.inject({ method: 'GET', url: '/ping', headers: bad });
    expect(res.statusCode).toBe(429);
    expect(expectEnvelope(res.body, 'rate_limited').message).toBe(
      'Trop de requêtes. Réessaie dans un instant.',
    );
  });

  it('limits valid requests too', async () => {
    app = await buildApp({ max: 3 });
    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({ method: 'GET', url: '/ping', headers: AUTH });
      expect(res.statusCode).toBe(200);
    }
    const res = await app.inject({ method: 'GET', url: '/ping', headers: AUTH });
    expect(res.statusCode).toBe(429);
    expectEnvelope(res.body, 'rate_limited');
  });

  it('limits the not-found handler', async () => {
    app = await buildApp({ max: 3 });
    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({ method: 'GET', url: '/nope', headers: AUTH });
      expect(res.statusCode).toBe(404);
    }
    const res = await app.inject({ method: 'GET', url: '/nope', headers: AUTH });
    expect(res.statusCode).toBe(429);
    expectEnvelope(res.body, 'rate_limited');
  });

  it('limits unknown routes called with a bad code', async () => {
    app = await buildApp({ max: 3 });
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const res = await app.inject({ method: 'GET', url: '/nope' });
      statuses.push(res.statusCode);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
  });
});

describe('error handler', () => {
  it('maps an AppError to its status and code', async () => {
    app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/app-error', headers: AUTH });
    expect(res.statusCode).toBe(409);
    expect(expectEnvelope(res.body, 'conflict').message).toBe('Déjà là.');
  });

  it.each([
    ['/invalid', 400, 'invalid_request'],
    ['/missing', 404, 'not_found'],
    ['/conflict', 409, 'conflict'],
    ['/unauthorized', 401, 'unauthorized'],
  ])('factory behind %s', async (url, status, code) => {
    app = await buildApp();
    const res = await app.inject({ method: 'GET', url, headers: AUTH });
    expect(res.statusCode).toBe(status);
    expectEnvelope(res.body, code);
  });

  it('hides unexpected errors and logs the original', async () => {
    const lines: string[] = [];
    app = await buildApp({ logStream: { write: (line) => lines.push(line) } });
    const res = await app.inject({ method: 'GET', url: '/boom', headers: AUTH });
    expect(res.statusCode).toBe(500);
    expect(expectEnvelope(res.body, 'internal').message).toBe('Erreur interne du serveur.');
    expect(res.body).not.toContain('secret internal detail');
    expect(lines.join('')).toContain('secret internal detail');
  });

  it('answers 400 to invalid JSON', async () => {
    app = await buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(res.statusCode).toBe(400);
    expect(expectEnvelope(res.body, 'invalid_request').message).toBe('Requête invalide.');
  });

  it('answers 400 to an empty JSON body', async () => {
    app = await buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { ...AUTH, 'content-type': 'application/json' },
    });
    expect(res.statusCode).toBe(400);
    expectEnvelope(res.body, 'invalid_request');
  });

  it('answers 415 to an unknown content type', async () => {
    app = await buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { ...AUTH, 'content-type': 'application/xml' },
      payload: '<a/>',
    });
    expect(res.statusCode).toBe(415);
    expectEnvelope(res.body, 'invalid_request');
  });

  it('answers 413 to an oversized body', async () => {
    app = await buildApp({ bodyLimit: 16 });
    const res = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify({ text: 'x'.repeat(100) }),
    });
    expect(res.statusCode).toBe(413);
    expectEnvelope(res.body, 'invalid_request');
  });

  it('answers 404 not_found to an unknown route', async () => {
    app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/nope', headers: AUTH });
    expect(res.statusCode).toBe(404);
    expect(expectEnvelope(res.body, 'not_found').message).toBe('Route introuvable.');
  });
});
