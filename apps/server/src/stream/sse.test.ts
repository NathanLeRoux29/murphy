import { once } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { encodeStreamEvent, type StreamEvent } from '@murphy/shared';
import Fastify, { type FastifyReply } from 'fastify';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { openSseStream, type SseStream } from './sse.js';

const START: StreamEvent = {
  type: 'start',
  userMessageId: '00000000-0000-4000-8000-000000000001',
  assistantMessageId: '00000000-0000-4000-8000-000000000002',
};
const DELTA: StreamEvent = { type: 'delta', text: 'Bonjour' };

interface Opened {
  stream: SseStream;
  reply: FastifyReply;
  request: IncomingMessage;
  response: ServerResponse;
}

/**
 * A real server whose only route opens an SSE stream and hands it to the test.
 * `onClientClose` is registered in the handler itself, as a route does.
 * `beforeOpen` delays the opening, to let something happen first.
 */
async function serve(
  onClientClose: () => void = () => undefined,
  beforeOpen: (response: ServerResponse) => Promise<unknown> = () => Promise.resolve(),
): Promise<{ url: string; port: number; opened: Promise<Opened>; failed: Promise<unknown> }> {
  const app = Fastify({ forceCloseConnections: true, logger: false });
  let resolveOpened: (opened: Opened) => void;
  const opened = new Promise<Opened>((resolve) => {
    resolveOpened = resolve;
  });
  let resolveFailed: (error: unknown) => void;
  const failed = new Promise<unknown>((resolve) => {
    resolveFailed = resolve;
  });
  app.post('/sse', async (request, reply) => {
    await beforeOpen(reply.raw);
    let stream: SseStream;
    try {
      stream = openSseStream(reply);
    } catch (error) {
      resolveFailed(error);
      throw error;
    }
    stream.onClientClose(onClientClose);
    resolveOpened({ stream, reply, request: request.raw, response: reply.raw });
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  onTestFinished(() => app.close());
  const { port } = app.server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${String(port)}/sse`, port, opened, failed };
}

/** Sends a raw HTTP request; resolves with the socket and a promise of everything received. */
function rawRequest(port: number, request: string) {
  const socket = connect(port, '127.0.0.1', () => {
    socket.write(request);
  });
  onTestFinished(() => {
    socket.destroy();
  });
  let data = '';
  const listeners: (() => void)[] = [];
  socket.on('data', (chunk) => {
    data += String(chunk);
    for (const listener of listeners) listener();
  });
  const closed = once(socket, 'close').then(() => data);
  /** Resolves once the response headers have arrived. */
  const headers = new Promise<string>((resolve) => {
    const check = () => {
      const end = data.indexOf('\r\n\r\n');
      if (end !== -1) resolve(data.slice(0, end));
    };
    listeners.push(check);
  });
  return { headers, closed };
}

describe('openSseStream', () => {
  it('sends the SSE headers at once, before any event', async () => {
    const { url, opened } = await serve();
    // Resolves only if the headers were flushed: the route writes nothing else.
    const response = await fetch(url, { method: 'POST' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(response.headers.get('connection')).toBe('keep-alive');
    expect(response.headers.get('x-accel-buffering')).toBe('no');

    const { stream, reply } = await opened;
    // Fastify no longer answers for this request.
    expect(reply.sent).toBe(true);
    expect(stream.closed).toBe(false);
    stream.close();
    expect(await response.text()).toBe('');
  });

  it('lets Node close the connection when the client asks for it', async () => {
    const { port, opened } = await serve();
    const client = rawRequest(
      port,
      'POST /sse HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
    );
    const headers = (await client.headers).toLowerCase();
    expect(headers).toContain('connection: close');
    expect(headers).not.toContain('keep-alive');

    const { stream } = await opened;
    stream.close();
    // Resolves only if the server closes the socket once the stream ends.
    expect(await client.closed).toMatch(/0\r\n\r\n$/);
  });

  it('destroys the connection and rethrows when the headers cannot be sent', async () => {
    const failure = new Error('flush failed');
    let response: ServerResponse | undefined;
    const { url, failed } = await serve(undefined, (raw) => {
      response = raw;
      vi.spyOn(raw, 'flushHeaders').mockImplementation(() => {
        throw failure;
      });
      return Promise.resolve();
    });
    await expect(fetch(url, { method: 'POST' })).rejects.toThrow();
    expect(await failed).toBe(failure);
    expect(response?.destroyed).toBe(true);
  });

  it('writes events as SSE blocks and pings as comments', async () => {
    const { url, opened } = await serve();
    const response = await fetch(url, { method: 'POST' });
    const { stream } = await opened;
    stream.send(START);
    stream.ping();
    stream.send(DELTA);
    stream.close();
    expect(await response.text()).toBe(
      `${encodeStreamEvent(START)}: ping\n\n${encodeStreamEvent(DELTA)}`,
    );
  });

  it('ignores send, ping and a second close once closed', async () => {
    const { url, opened } = await serve();
    const response = await fetch(url, { method: 'POST' });
    const { stream } = await opened;
    stream.send(START);
    stream.close();
    expect(stream.closed).toBe(true);
    stream.send(DELTA);
    stream.ping();
    stream.close();
    expect(await response.text()).toBe(encodeStreamEvent(START));
  });

  it('does not report a client close when the server ends the stream', async () => {
    const onClientClose = vi.fn();
    const { url, opened } = await serve(onClientClose);
    const response = await fetch(url, { method: 'POST' });
    const { stream, response: raw } = await opened;
    const rawClosed = once(raw, 'close');
    stream.close();
    await response.text();
    await rawClosed;
    expect(onClientClose).not.toHaveBeenCalled();
  });

  it('does not report a client close once the request body has been read', async () => {
    const onClientClose = vi.fn();
    const { url, opened } = await serve(onClientClose);
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'Bonjour' }),
    });
    const { stream, request } = await opened;
    // The request emits `close` as soon as its body is consumed, on every POST.
    await vi.waitFor(() => {
      expect(request.closed).toBe(true);
    });
    stream.send(DELTA);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe(encodeStreamEvent(DELTA));
    expect(onClientClose).not.toHaveBeenCalled();
    expect(stream.closed).toBe(false);
    stream.close();
  });

  it('reports a client that leaves before the end, and then writes nothing', async () => {
    const onClientClose = vi.fn();
    const { url, opened } = await serve(onClientClose);
    const client = new AbortController();
    await fetch(url, { method: 'POST', signal: client.signal });
    const { stream, response: raw } = await opened;
    const write = vi.spyOn(raw, 'write');

    client.abort();
    await vi.waitFor(() => {
      expect(onClientClose).toHaveBeenCalledOnce();
    });
    expect(stream.closed).toBe(true);
    stream.send(DELTA);
    stream.ping();
    stream.close();
    expect(write).not.toHaveBeenCalled();
    expect(raw.writableEnded).toBe(false);
  });

  it('reports at once a client that left an open stream before the callback was registered', async () => {
    const { url, opened } = await serve();
    const client = new AbortController();
    await fetch(url, { method: 'POST', signal: client.signal });
    const { stream } = await opened;

    client.abort();
    await vi.waitFor(() => {
      expect(stream.closed).toBe(true);
    });
    const late = vi.fn();
    stream.onClientClose(late);
    expect(late).toHaveBeenCalledOnce();
  });

  it('reports at once a client that left before the stream opened', async () => {
    const onClientClose = vi.fn();
    const client = new AbortController();
    let leave: () => void = () => undefined;
    const { url, opened } = await serve(onClientClose, (raw) => {
      const left = once(raw, 'close');
      leave();
      return left;
    });
    const requestReceived = new Promise<void>((resolve) => {
      leave = resolve;
    });
    const response = fetch(url, { method: 'POST', signal: client.signal });
    await requestReceived;
    client.abort();
    await expect(response).rejects.toThrow();

    const { stream } = await opened;
    expect(onClientClose).toHaveBeenCalledOnce();
    expect(stream.closed).toBe(true);
    stream.send(DELTA);
    stream.close();
  });
});
