import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';

import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';

import { createNotesServer, createNotesState, type NotesState, type Scenario } from './notes.ts';

/** The path of the MCP endpoint; anything else answers 404. */
const MCP_PATH = '/mcp';

export interface McpTestServerOptions {
  /** The key every request must carry; none by default (401 without it). */
  key?: string;
  /** Where the key goes, alone: `Authorization: Bearer <key>` when absent. */
  header?: string;
  /** Every request answers 401 with `resource_metadata` (RFC 9728), the mark of MCP's OAuth. */
  oauth?: boolean;
}

/** A request the server received, and the status it answered. */
export interface McpTestRequest {
  method: string;
  headers: IncomingMessage['headers'];
  readonly status: number;
}

export interface McpTestServer {
  /** `http://127.0.0.1:<port>/mcp`. */
  url: string;
  port: number;
  /** The notes and scenarios, shared by every session. */
  state: NotesState;
  /** Every request, in order, with its status once answered. */
  requests: McpTestRequest[];
  /** Plays a scenario on the tools, then tells every open session (`list_changed`). */
  scenario(name: Scenario): void;
  /** Forgets every session, as a restarted server would: their next request gets 404. */
  dropSessions(): void;
  close(): Promise<void>;
}

interface Session {
  transport: WebStandardStreamableHTTPServerTransport;
  notify(): void;
}

/** The value of a header the key goes in, or `undefined`. */
function headerValue(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function keyAccepted(req: IncomingMessage, options: McpTestServerOptions): boolean {
  if (options.key === undefined) return true;
  if (options.header === undefined) {
    return headerValue(req, 'authorization') === `Bearer ${options.key}`;
  }
  return headerValue(req, options.header) === options.key;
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

/** Writes a web `Response` to the Node response, streamed (an SSE stream stays open). */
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
 * The MCP test server « Notes de test » over Streamable HTTP, in memory, on 127.0.0.1 and a free
 * port: a session per `initialize`, its own `Server` each, the same notes for all.
 */
export async function startMcpTestServer(
  options: McpTestServerOptions = {},
): Promise<McpTestServer> {
  const state = createNotesState();
  const sessions = new Map<string, Session>();
  const requests: McpTestRequest[] = [];

  const openSession = async (): Promise<WebStandardStreamableHTTPServerTransport> => {
    const server = createNotesServer(state);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      keepAliveMs: 0,
      onsessioninitialized: (id) => {
        sessions.set(id, {
          transport,
          notify: () => {
            server.sendToolListChanged();
          },
        });
      },
      onsessionclosed: (id) => {
        sessions.delete(id);
      },
    });
    await server.connect(transport);
    return transport;
  };

  const handle = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    if (options.oauth === true) {
      const metadata = new URL('/.well-known/oauth-protected-resource', url).href;
      res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${metadata}"` }).end();
      return;
    }
    if (!keyAccepted(req, options)) {
      res.writeHead(401, { 'www-authenticate': 'Bearer' }).end();
      return;
    }
    const sessionId = headerValue(req, 'mcp-session-id');
    let transport: WebStandardStreamableHTTPServerTransport;
    if (sessionId === undefined) {
      transport = await openSession();
    } else {
      const session = sessions.get(sessionId);
      if (session === undefined) {
        res.writeHead(404).end();
        return;
      }
      transport = session.transport;
    }
    const abort = new AbortController();
    res.on('close', () => {
      abort.abort();
    });
    await send(await transport.handleRequest(webRequest(req, url, abort.signal)), res);
  };

  const http = createServer((req, res) => {
    requests.push({
      method: req.method ?? '',
      headers: req.headers,
      // The status the response has now: the one `writeHead` gave, once written.
      get status() {
        return res.statusCode;
      },
    });
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    if (url.pathname !== MCP_PATH) {
      res.writeHead(404).end();
      return;
    }
    handle(req, res, url).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const { port } = http.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${String(port)}${MCP_PATH}`,
    port,
    state,
    requests,
    scenario(name) {
      state.scenarios.add(name);
      for (const session of sessions.values()) session.notify();
    },
    dropSessions() {
      const dropped = [...sessions.values()];
      sessions.clear();
      for (const session of dropped) void session.transport.close();
    },
    async close() {
      const open = [...sessions.values()];
      sessions.clear();
      await Promise.all(open.map((session) => session.transport.close()));
      http.closeAllConnections();
      await new Promise<void>((resolve) => {
        http.close(() => {
          resolve();
        });
      });
    },
  };
}
