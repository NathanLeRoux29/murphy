import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { connect, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { apiErrorSchema } from '@murphy/shared';
import type { FastifyInstance } from 'fastify';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { AUTH, buildMinimalApp, fastifyOptions, routes, TOKEN } from '../test/minimalApp.js';
import {
  AppError,
  clientErrorHandler,
  conflict,
  invalidRequest,
  notFound,
  rateLimited,
  registerErrorHandler,
  unauthorized,
} from './errors.js';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function envelope(body: string, code: string): { code: string; message: string } {
  const parsed = apiErrorSchema.parse(JSON.parse(body));
  expect(parsed.error.code).toBe(code);
  return parsed.error;
}

async function internalError(url: string, lines?: string[]) {
  app = await buildMinimalApp(lines === undefined ? {} : { logLines: lines });
  const res = await app.inject({ method: 'GET', url, headers: AUTH });
  expect(res.statusCode).toBe(500);
  expect(envelope(res.body, 'internal').message).toBe('Erreur interne du serveur.');
  return res;
}

describe('factories', () => {
  it.each([
    [invalidRequest('x'), 400, 'invalid_request', 'x'],
    [unauthorized(), 401, 'unauthorized', "Code d'accès incorrect."],
    [notFound('x'), 404, 'not_found', 'x'],
    [conflict('x'), 409, 'conflict', 'x'],
    [rateLimited(), 429, 'rate_limited', 'Trop de requêtes. Réessaie dans un instant.'],
  ])('builds %o', (error, statusCode, code, message) => {
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ statusCode, code, message });
  });
});

describe('error handler', () => {
  it('maps an AppError to its status and code', async () => {
    app = Fastify();
    registerErrorHandler(app);
    app.get('/x', () => {
      throw new AppError(409, 'conflict', 'Déjà là.');
    });
    const res = await app.inject({ method: 'GET', url: '/x' });
    expect(res.statusCode).toBe(409);
    expect(envelope(res.body, 'conflict').message).toBe('Déjà là.');
  });

  it('gives the reason of an AppError beside its code, when it has one', async () => {
    app = Fastify();
    registerErrorHandler(app);
    app.get('/x', () => {
      throw new AppError(502, 'unavailable', 'Ne répond pas.', 'unreachable');
    });
    const res = await app.inject({ method: 'GET', url: '/x' });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({
      error: { code: 'unavailable', message: 'Ne répond pas.', reason: 'unreachable' },
    });
  });

  it('gives the last line and the exit code of a local MCP server beside the reason', async () => {
    app = Fastify();
    registerErrorHandler(app);
    app.get('/x', () => {
      throw new AppError(502, 'unavailable', 'Arrêté.', 'crashed', {
        lastLine: 'DICO_CLE manquante',
        exitCode: 1,
      });
    });
    const res = await app.inject({ method: 'GET', url: '/x' });
    expect(res.json()).toEqual({
      error: {
        code: 'unavailable',
        message: 'Arrêté.',
        reason: 'crashed',
        lastLine: 'DICO_CLE manquante',
        exitCode: 1,
      },
    });
  });

  it('hides unexpected errors and logs the original', async () => {
    const lines: string[] = [];
    const res = await internalError('/boom', lines);
    expect(res.body).not.toContain('secret internal detail');
    expect(lines.join('')).toContain('secret internal detail');
  });

  it.each(['/throw-null', '/throw-undefined', '/reject-empty'])(
    'answers the 500 envelope when %s throws a non-error',
    async (url) => {
      await internalError(url);
    },
  );

  it.each(['/status-503', '/status-401', '/status-404', '/status-429'])(
    'does not trust the statusCode of a non-Fastify error (%s)',
    async (url) => {
      const lines: string[] = [];
      await internalError(url, lines);
      expect(lines.join('')).toContain('carries a status');
    },
  );

  it('logs the method and the route pattern, never the url, token or body', async () => {
    const lines: string[] = [];
    app = await buildMinimalApp({ logLines: lines });
    const res = await app.inject({
      method: 'POST',
      url: '/boom/private-id-123?q=private-query',
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify({ text: 'private body text' }),
    });
    expect(res.statusCode).toBe(500);
    const log = lines.join('');
    expect(log).toContain('POST');
    expect(log).toContain('/boom/:id');
    expect(log).not.toContain('private-id-123');
    expect(log).not.toContain('private-query');
    expect(log).not.toContain('private body text');
    expect(log).not.toContain(TOKEN);
  });

  it('answers 400 to invalid JSON', async () => {
    app = await buildMinimalApp();
    const res = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(res.statusCode).toBe(400);
    expect(envelope(res.body, 'invalid_request').message).toBe('Requête invalide.');
  });

  it('answers 400 to an empty JSON body', async () => {
    app = await buildMinimalApp();
    const res = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { ...AUTH, 'content-type': 'application/json' },
    });
    expect(res.statusCode).toBe(400);
    envelope(res.body, 'invalid_request');
  });

  it('answers 415 to an unknown content type', async () => {
    app = await buildMinimalApp();
    const res = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { ...AUTH, 'content-type': 'application/xml' },
      payload: '<a/>',
    });
    expect(res.statusCode).toBe(415);
    envelope(res.body, 'invalid_request');
  });

  it('answers 413 to an oversized body', async () => {
    app = await buildMinimalApp({ bodyLimit: 16 });
    const res = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify({ text: 'x'.repeat(100) }),
    });
    expect(res.statusCode).toBe(413);
    envelope(res.body, 'invalid_request');
  });

  it('answers 404 not_found to an unknown route', async () => {
    app = await buildMinimalApp();
    const res = await app.inject({ method: 'GET', url: '/nope', headers: AUTH });
    expect(res.statusCode).toBe(404);
    expect(envelope(res.body, 'not_found').message).toBe('Route introuvable.');
  });
});

async function listen(instance: FastifyInstance): Promise<number> {
  await instance.listen({ port: 0, host: '127.0.0.1' });
  return (instance.server.address() as AddressInfo).port;
}

function rawGet(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ port, host: '127.0.0.1', path, headers: AUTH }, (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => (body += chunk.toString()));
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function rawExchange(port: number, payload: string): Promise<string> {
  const socket = connect(port, '127.0.0.1');
  await once(socket, 'connect');
  socket.write(payload);
  let data = '';
  socket.on('data', (chunk: Buffer) => (data += chunk.toString()));
  await once(socket, 'close');
  return data;
}

describe('framework errors (real server)', () => {
  it('answers 400 invalid_request to a malformed URL, without echoing the path', async () => {
    app = await buildMinimalApp();
    const port = await listen(app);
    const res = await rawGet(port, '/item/%zz-private-path');
    expect(res.status).toBe(400);
    expect(envelope(res.body, 'invalid_request').message).toBe('Requête invalide.');
    expect(res.body).not.toContain('private-path');
  });

  it('answers 400 invalid_request to an over-long parameter', async () => {
    app = Fastify(fastifyOptions({ maxParamLength: 8 }));
    registerErrorHandler(app);
    await app.register(routes);
    const port = await listen(app);
    const res = await rawGet(port, `/item/${'a'.repeat(50)}`);
    expect(res.status).toBe(400);
    expect(envelope(res.body, 'invalid_request').message).toBe('Requête invalide.');
    expect(res.body).not.toContain('aaaaaaaa');
  });
});

describe('client errors (real server)', () => {
  it('answers a minimal envelope to a garbage request', async () => {
    app = await buildMinimalApp();
    const port = await listen(app);
    const raw = await rawExchange(port, 'this is not http\r\n\r\n');
    expect(raw.startsWith('HTTP/1.1 400 ')).toBe(true);
    expect(raw).toContain('content-type: application/json');
    envelope(raw.slice(raw.indexOf('\r\n\r\n') + 4), 'invalid_request');
  });

  it('answers 431 to oversized headers', async () => {
    app = await buildMinimalApp();
    const port = await listen(app);
    const raw = await rawExchange(
      port,
      `GET /ping HTTP/1.1\r\nhost: x\r\nx-big: ${'a'.repeat(40000)}\r\n\r\n`,
    );
    expect(raw.startsWith('HTTP/1.1 431 ')).toBe(true);
    envelope(raw.slice(raw.indexOf('\r\n\r\n') + 4), 'invalid_request');
  });
});

describe('clientErrorHandler (unit)', () => {
  function fakeSocket(writable: boolean): {
    socket: Socket;
    written: string[];
    destroyed: boolean[];
  } {
    const written: string[] = [];
    const destroyed: boolean[] = [];
    const socket = {
      writable,
      write: (data: string) => written.push(data),
      destroy: () => destroyed.push(true),
    } as unknown as Socket;
    return { socket, written, destroyed };
  }

  it('only destroys the socket on a connection reset', () => {
    const { socket, written, destroyed } = fakeSocket(true);
    clientErrorHandler(Object.assign(new Error('reset'), { code: 'ECONNRESET' }), socket);
    expect(written).toEqual([]);
    expect(destroyed).toEqual([true]);
  });

  it('does not write on a socket that is no longer writable', () => {
    const { socket, written, destroyed } = fakeSocket(false);
    clientErrorHandler(Object.assign(new Error('x'), { code: 'HPE_INVALID_METHOD' }), socket);
    expect(written).toEqual([]);
    expect(destroyed).toEqual([true]);
  });

  it('answers 408 to a request timeout', () => {
    const { socket, written } = fakeSocket(true);
    clientErrorHandler(
      Object.assign(new Error('timeout'), { code: 'ERR_HTTP_REQUEST_TIMEOUT' }),
      socket,
    );
    expect(written.join('')).toMatch(/^HTTP\/1\.1 408 /);
  });
});
