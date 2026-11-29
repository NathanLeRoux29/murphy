import { encodeStreamEvent, type StreamEvent } from '@murphy/shared';
import type { FastifyReply } from 'fastify';

export interface SseStream {
  send(event: StreamEvent): void;
  /** A comment line that keeps the connection alive; clients ignore it. */
  ping(): void;
  close(): void;
  /** `callback` runs if the client leaves before the server ends the stream; at once if it already left. */
  onClientClose(callback: () => void): void;
  /** True once the server ended the stream or the client left. */
  readonly closed: boolean;
}

// No `connection` header: Node negotiates it, and closes the socket for a client that asks.
const HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  'x-accel-buffering': 'no',
};

/**
 * Takes over the response and starts an SSE stream. From here on Fastify no
 * longer answers for this request, errors included: the caller must close the
 * stream on every path. If the headers cannot be sent, the connection is
 * destroyed and the error rethrown.
 */
export function openSseStream(reply: FastifyReply): SseStream {
  reply.hijack();
  const raw = reply.raw;
  // The client may have left while the request was being handled.
  let clientGone = raw.destroyed;
  let closed = clientGone;
  const clientCloseCallbacks: (() => void)[] = [];
  if (!clientGone) {
    try {
      raw.writeHead(200, HEADERS);
      // Without this, the client receives nothing until the first event is written.
      raw.flushHeaders();
    } catch (error) {
      // Hijacked: nothing else would ever end this connection.
      raw.destroy();
      throw error;
    }
    // Never `request.raw`: it emits `close` as soon as the request body has been
    // read, so on every POST. The response closes without having been ended only
    // when the connection is lost.
    raw.once('close', () => {
      if (raw.writableEnded) return;
      clientGone = true;
      closed = true;
      for (const callback of clientCloseCallbacks) callback();
    });
  }

  const write = (block: string): void => {
    if (!closed) raw.write(block);
  };

  return {
    send(event) {
      write(encodeStreamEvent(event));
    },
    ping() {
      write(': ping\n\n');
    },
    close() {
      if (closed) return;
      closed = true;
      raw.end();
    },
    onClientClose(callback) {
      if (clientGone) callback();
      else clientCloseCallbacks.push(callback);
    },
    get closed() {
      return closed;
    },
  };
}
