import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';

import type { Launcher } from './isolation.js';
import { isServerId, parseServerRequest } from './request.js';
import { createServers, type RunnerLog } from './servers.js';

/** The largest body of `PUT /servers/:id`: 20 arguments and 20 variables fit well below. */
const MAX_PUT_BYTES = 512 * 1024;

export interface RunnerOptions {
  /** The token Murphy sends (`Authorization: Bearer …`). */
  token: string;
  host: string;
  port: number;
  launcher: Launcher;
  log: RunnerLog;
  now?: () => number;
  stopGraceMs?: number;
}

export interface RunningRunner {
  /** `http://<host>:<port>`, without a slash at its end. */
  url: string;
  /** Stops every server, then the HTTP server. */
  close(): Promise<void>;
}

const sha256 = (text: string): Buffer => createHash('sha256').update(text).digest();

/** Whether the request carries the token: compared in constant time, whatever its length. */
function authorized(request: IncomingMessage, expected: Buffer): boolean {
  const header = request.headers.authorization;
  return typeof header === 'string' && timingSafeEqual(sha256(header), expected);
}

function json(res: ServerResponse, status: number, body?: unknown): void {
  if (body === undefined) {
    res.writeHead(status, { 'cache-control': 'no-store' }).end();
    return;
  }
  res
    .writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
    .end(JSON.stringify(body));
}

/** The body of a request as JSON, `undefined` past `MAX_PUT_BYTES` or when unreadable. */
async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_PUT_BYTES) return undefined;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/** The Node request as a web `Request`, cancelled once the client goes away. */
function webRequest(req: IncomingMessage, url: URL, signal: AbortSignal): Request {
  const headers = new Headers();
  for (let index = 0; index < req.rawHeaders.length; index += 2) {
    headers.append(req.rawHeaders[index] ?? '', req.rawHeaders[index + 1] ?? '');
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  return new Request(url, {
    method: req.method ?? 'GET',
    headers,
    signal,
    ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream, duplex: 'half' } : {}),
  });
}

/** Writes a web `Response` to the Node response, streamed: a stream of events stays open. */
async function send(response: Response, res: ServerResponse): Promise<void> {
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.flushHeaders();
  if (response.body === null) {
    res.end();
    return;
  }
  try {
    await pipeline(Readable.fromWeb(response.body as NodeReadableStream), res);
  } catch {
    // The client went away: the stream was cancelled.
    res.end();
  }
}

/**
 * The runner of the local MCP servers, over HTTP on the internal network, every route behind its
 * token:
 * - `GET /health`;
 * - `GET /servers`: the identifiers it knows;
 * - `PUT /servers/:id` (`{ argv, env }`), `GET /servers/:id`, `DELETE /servers/:id`;
 * - `POST`, `GET`, `DELETE /servers/:id/mcp`: the relay, Streamable HTTP to the standard streams
 *   of the server.
 */
export async function startRunner(options: RunnerOptions): Promise<RunningRunner> {
  const { log } = options;
  const expected = sha256(`Bearer ${options.token}`);
  const servers = createServers({
    launcher: options.launcher,
    log,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.stopGraceMs === undefined ? {} : { stopGraceMs: options.stopGraceMs }),
  });

  /** The routes on one server: `PUT`, `GET`, `DELETE /servers/:id`. */
  const onServer = async (req: IncomingMessage, res: ServerResponse, id: string): Promise<void> => {
    switch (req.method) {
      case 'PUT': {
        const parsed = parseServerRequest(await readJson(req));
        if (!parsed.ok) {
          json(res, 400, { error: parsed.reason });
          return;
        }
        const started = await servers.put(id, parsed.value);
        if (started === 'no_slot') json(res, 409, { error: 'no_slot' });
        else json(res, 200, { state: started.state });
        return;
      }
      case 'GET': {
        const status = servers.status(id);
        if (status === undefined) json(res, 404, { error: 'not_found' });
        else json(res, 200, status);
        return;
      }
      case 'DELETE':
        if (await servers.remove(id)) json(res, 204);
        else json(res, 404, { error: 'not_found' });
        return;
      case undefined:
      default:
        json(res, 405, { error: 'method_not_allowed' });
    }
  };

  const route = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    if (url.pathname === '/health' || url.pathname === '/servers') {
      if (req.method !== 'GET') json(res, 405, { error: 'method_not_allowed' });
      else if (url.pathname === '/health') json(res, 200, { status: 'ok' });
      else json(res, 200, { servers: servers.ids() });
      return;
    }
    const [root, id = '', relay, ...rest] = url.pathname.split('/').slice(1);
    if (root !== 'servers' || !isServerId(id) || rest.length > 0) {
      json(res, 404, { error: 'not_found' });
    } else if (relay === 'mcp') {
      const abort = new AbortController();
      res.on('close', () => {
        abort.abort();
      });
      await send(await servers.relay(id, webRequest(req, url, abort.signal)), res);
    } else if (relay === undefined) {
      await onServer(req, res, id);
    } else {
      json(res, 404, { error: 'not_found' });
    }
  };

  const http = createServer((req, res) => {
    if (!authorized(req, expected)) {
      req.resume();
      json(res, 401, { error: 'unauthorized' });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://mcp-runner');
    route(req, res, url).catch(() => {
      log.warn({}, 'mcp runner request failed');
      if (!res.headersSent) json(res, 500, { error: 'internal' });
      else res.end();
    });
  });
  await new Promise<void>((resolve) => http.listen(options.port, options.host, resolve));
  const { port } = http.address() as AddressInfo;

  return {
    url: `http://${options.host}:${String(port)}`,
    async close() {
      await servers.close();
      http.closeAllConnections();
      await new Promise<void>((resolve) => {
        http.close(() => {
          resolve();
        });
      });
    },
  };
}
