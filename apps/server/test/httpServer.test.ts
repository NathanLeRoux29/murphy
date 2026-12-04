import { afterEach, describe, expect, it, vi } from 'vitest';

import { startLocalHttpServer, type LocalHttpServer } from './httpServer.js';

let server: LocalHttpServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe('startLocalHttpServer', () => {
  it('answers with the handler on a local port, and records each request', async () => {
    server = await startLocalHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('bonjour');
    });
    expect(server.url).toBe(`http://127.0.0.1:${String(server.port)}`);

    const response = await fetch(`${server.url}/page?q=1`, { headers: { 'x-essai': 'oui' } });
    expect(await response.text()).toBe('bonjour');
    await vi.waitFor(() => {
      expect(server?.requests[0]?.served).toBe(true);
    });
    const [request] = server.requests;
    expect(request).toMatchObject({
      method: 'GET',
      host: `127.0.0.1:${String(server.port)}`,
      path: '/page?q=1',
      served: true,
      closed: false,
    });
    expect(request?.url.searchParams.get('q')).toBe('1');
    expect(request?.headers['x-essai']).toBe('oui');
  });

  it('records a request the client gave up on before the end of the response', async () => {
    server = await startLocalHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('début');
    });
    const abort = new AbortController();
    const response = await fetch(server.url, { signal: abort.signal });
    abort.abort();
    await response.body?.cancel().catch(() => undefined);
    await vi.waitFor(() => {
      expect(server?.requests[0]?.closed).toBe(true);
    });
    expect(server.requests[0]?.served).toBe(false);
  });

  it('closes even with a response still open', async () => {
    server = await startLocalHttpServer((_req, res) => {
      res.writeHead(200);
      res.write('sans fin');
    });
    const response = await fetch(server.url);
    expect(response.status).toBe(200);
    await server.close();
    server = undefined;
  });
});
