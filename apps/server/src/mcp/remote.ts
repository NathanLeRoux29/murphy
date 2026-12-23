import {
  type CallToolResult,
  Client,
  type FetchLike,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
// `fetch` and `Agent` from the same undici package: Node's global fetch would not take its Agent.
import { Agent, fetch as undiciFetch } from 'undici';

import type { Timers } from '../timers.js';
import { classifyHost } from '../web/address.js';
import { AddressRefusedError, guardedConnector, type Network } from '../web/network.js';
import { MAX_LISTED_TOOLS, type ListedTool } from './catalog.js';

/** The largest HTTP answer Murphy reads from an MCP server, an SSE stream included, in bytes. */
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** The shortest wait before a stream of the server is opened again, whatever the server asks. */
const MIN_REOPEN_DELAY_MS = 5_000;

/**
 * How many times, at most, the streams of one connection are opened again, all together: the SDK
 * counts only the failures in a row, and starts again at each stream that ends well.
 */
const MAX_REOPENINGS = 20;

/** The most pages of `tools/list` read: past them, the rest is ignored. */
const MAX_TOOL_PAGES = 10;

/**
 * The header that tells which call of a tool a request carries: read and removed by the `fetch` of
 * the connection, never sent to the server.
 */
const CALL_HEADER = 'x-murphy-call';

/** How Murphy introduces itself at `initialize`. */
const CLIENT_INFO = { name: 'Murphy', version: '1.0.0' };

/**
 * Why a connection failed, a fixed reason: the text of the server, or of the SDK, is never kept.
 * - `private_address`: the address, or one its name resolves to, is not public;
 * - `refused_key`: 401 without `resource_metadata`, or 403;
 * - `oauth_required`: 401 with `WWW-Authenticate: Bearer resource_metadata=…` (RFC 9728);
 * - `unreachable`: no such name, connection refused, TLS refused, delay over;
 * - `not_mcp`: not an MCP answer, a redirect, an answer past 2 MB, or `initialize` failed.
 */
export type RemoteFailure =
  'private_address' | 'refused_key' | 'oauth_required' | 'unreachable' | 'not_mcp';

/** The answer to a call of a tool passed 2 MB: the call fails, the connection stays. */
export class McpAnswerTooLargeError extends Error {
  constructor() {
    super('MCP answer too large');
    this.name = 'McpAnswerTooLargeError';
  }
}

export class McpConnectError extends Error {
  constructor(
    readonly reason: RemoteFailure,
    /** The HTTP status of a key refused (401 or 403). */
    readonly status?: number,
  ) {
    super(`MCP connection failed: ${reason}`);
    this.name = 'McpConnectError';
  }
}

/** An online server: its `https://` address, its key, and the header the key goes in. */
export interface RemoteTarget {
  url: URL;
  key: string | null;
  /** `null`: `Authorization: Bearer <key>`. */
  header: string | null;
}

/** An open connection to an online server. */
export interface McpConnection {
  /** The tools the server lists now, 100 at most, its pages followed. */
  listTools(signal: AbortSignal): Promise<ListedTool[]>;
  /**
   * Calls a tool; `signal` cancels the call (`notifications/cancelled`). An answer past 2 MB fails
   * the call alone (`McpAnswerTooLargeError`).
   */
  callTool(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<CallToolResult>;
  /** The server answered 404 to a request of the session: it forgot it. */
  readonly sessionLost: boolean;
  /** Why the last request failed, as `connectRemote` tells it. */
  failure(): RemoteFailure;
  close(): Promise<void>;
}

/**
 * A local server, through the relay of the runner: the address of its relay, from the
 * configuration alone, and the token of the runner.
 */
export interface LocalTarget {
  url: URL;
  token: string;
}

export interface ConnectOptions {
  timers: Timers;
  /** How long `initialize` and the reading of the tools may take, together. */
  timeoutMs: number;
  /** The server said its tools changed (`notifications/tools/list_changed`). */
  onToolsChanged(): void;
}

export interface ConnectRemoteOptions extends ConnectOptions {
  /** Where names resolve and sockets open: the system's in production, a fake in the tests. */
  network: Network;
}

/**
 * Where the requests of a connection go: its address, the only origin they may reach, the
 * headers they carry (a key, a token), and the dispatcher of their sockets.
 */
interface Endpoint {
  url: URL;
  authorize(headers: Headers): void;
  dispatcher(closed: AbortSignal): Agent;
}

/** What the requests of one connection met: the reasons of its failures, never a text. */
interface Seen {
  refused: boolean;
  unreachable: boolean;
  status: number | undefined;
  oauth: boolean;
  invalid: boolean;
  sessionLost: boolean;
  /** The answer to this call of a tool (`CALL_HEADER`) passed 2 MB. */
  callTooLarge(call: string): void;
}

/** Whether the error, or one of its causes, is the connector's refusal (fetch wraps it). */
function isRefusal(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof AddressRefusedError) return true;
  }
  return false;
}

/** The body of `response`, erroring once past `MAX_RESPONSE_BYTES`. */
function bounded(
  body: ReadableStream<Uint8Array>,
  onTooLarge: () => void,
): ReadableStream<Uint8Array> {
  let size = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > MAX_RESPONSE_BYTES) {
          onTooLarge();
          controller.error(new Error('Response too large'));
        } else controller.enqueue(chunk);
      },
    }),
  );
}

/** Adds the key of an online server to the headers of a request, in its header. */
function addKey(headers: Headers, remote: RemoteTarget): void {
  if (remote.key === null) return;
  if (remote.header === null) headers.set('authorization', `Bearer ${remote.key}`);
  else headers.set(remote.header, remote.key);
}

/**
 * The `fetch` of one connection, the only way its requests go out:
 * - to the origin of the server only, its key (or the token of the runner) added, the SDK's own
 *   headers kept;
 * - on `dispatcher`: for an online server, the guarded connector, the name resolved at each new
 *   socket, every address checked public, the socket pinned to them;
 * - never following a redirect;
 * - its answers cut at 2 MB: the call of a tool that gets one fails alone, any other request
 *   tells a server that is not MCP;
 * - what it meets recorded in `seen`, never the text of an error.
 */
function guardedFetch(endpoint: Endpoint, dispatcher: Agent, seen: Seen): FetchLike {
  return async (input, init) => {
    const url = new URL(input);
    if (url.origin !== endpoint.url.origin) {
      seen.invalid = true;
      throw new Error('Request outside the server');
    }
    const headers = new Headers(init?.headers);
    endpoint.authorize(headers);
    const call = headers.get(CALL_HEADER);
    headers.delete(CALL_HEADER);
    // The SDK sends its JSON-RPC messages as text, and nothing else.
    const body = init?.body;
    let response;
    try {
      response = await undiciFetch(url, {
        method: init?.method ?? 'GET',
        headers: [...headers],
        ...(typeof body === 'string' ? { body } : {}),
        signal: init?.signal ?? null,
        redirect: 'manual',
        dispatcher,
      });
    } catch (error) {
      if (isRefusal(error)) seen.refused = true;
      else seen.unreachable = true;
      // Without its cause: a resolver or TLS error may name the host. `seen` tells the reason.
      // eslint-disable-next-line preserve-caught-error
      throw new Error('Request failed');
    }
    seen.status = response.status;
    if (response.status >= 300 && response.status < 400) {
      seen.invalid = true;
      await response.body?.cancel();
      throw new Error('Redirect refused');
    }
    if (response.status === 401) {
      seen.oauth = /resource_metadata\s*=/i.test(response.headers.get('www-authenticate') ?? '');
    }
    if (response.status === 404 && headers.has('mcp-session-id')) seen.sessionLost = true;
    const answer =
      response.body === null
        ? null
        : bounded(response.body as ReadableStream<Uint8Array>, () => {
            if (call === null) seen.invalid = true;
            else seen.callTooLarge(call);
          });
    return new Response(answer, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers as unknown as Headers,
    });
  };
}

function failureOf(seen: Seen, timedOut: boolean): RemoteFailure {
  if (seen.refused) return 'private_address';
  if (seen.status === 401) return seen.oauth ? 'oauth_required' : 'refused_key';
  if (seen.status === 403) return 'refused_key';
  if (seen.invalid) return 'not_mcp';
  if (timedOut || seen.unreachable) return 'unreachable';
  return 'not_mcp';
}

/** A signal that aborts after `ms` on `timers`, and how to stop its timer. */
function deadline(timers: Timers, ms: number): { signal: AbortSignal; clear(): void } {
  const controller = new AbortController();
  const timer = timers.setTimeout(() => {
    controller.abort();
  }, ms);
  return {
    signal: controller.signal,
    clear: () => {
      timers.clearTimeout(timer);
    },
  };
}

/** Reads the tools page by page: 100 tools, 10 pages at most. */
async function readTools(client: Client, signal: AbortSignal): Promise<ListedTool[]> {
  const tools: ListedTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
    const result = await client.request(
      { method: 'tools/list', params: cursor === undefined ? {} : { cursor } },
      { signal },
    );
    tools.push(...result.tools);
    cursor = result.nextCursor;
    // One more than kept: the catalog counts what it ignores.
    if (cursor === undefined || tools.length > MAX_LISTED_TOOLS) break;
  }
  return tools;
}

/**
 * Connects to an online server (Streamable HTTP), says `initialize`, then reads its tools, within
 * `timeoutMs` together. The client declares no capability: a request of the server for sampling,
 * elicitation or roots gets « method not found ». Its notifications are ignored, but the change of
 * the tools. Throws `McpConnectError` with a fixed reason; nothing of the server's text is kept.
 */
export async function connectRemote(
  remote: RemoteTarget,
  options: ConnectRemoteOptions,
): Promise<{ connection: McpConnection; tools: ListedTool[] }> {
  if (classifyHost(remote.url.hostname).kind === 'refused') {
    throw new McpConnectError('private_address');
  }
  return connectEndpoint(
    {
      url: remote.url,
      authorize: (headers) => {
        addKey(headers, remote);
      },
      dispatcher: (closed) => new Agent({ connect: guardedConnector(options.network, closed) }),
    },
    options,
  );
}

/**
 * Connects to a local server through the relay of the runner, as to an online one, with the same
 * bounds: the token of the runner in each request, to the address of the relay alone. That
 * address comes from the configuration, never from the app: its sockets are not guarded, the
 * runner being on the internal network of compose.
 */
export function connectLocal(
  local: LocalTarget,
  options: ConnectOptions,
): Promise<{ connection: McpConnection; tools: ListedTool[] }> {
  return connectEndpoint(
    {
      url: local.url,
      authorize: (headers) => {
        headers.set('authorization', `Bearer ${local.token}`);
      },
      dispatcher: () => new Agent(),
    },
    options,
  );
}

async function connectEndpoint(
  endpoint: Endpoint,
  options: ConnectOptions,
): Promise<{ connection: McpConnection; tools: ListedTool[] }> {
  /** The calls of tools running, by their number, and those whose answer was too large. */
  const calls = new Map<string, AbortController>();
  const tooLarge = new Set<string>();
  let lastCall = 0;
  const seen: Seen = {
    refused: false,
    unreachable: false,
    status: undefined,
    oauth: false,
    invalid: false,
    sessionLost: false,
    callTooLarge: (call) => {
      tooLarge.add(call);
      // Its answer, in a stream of events, would leave the call waiting: it ends now.
      calls.get(call)?.abort();
    },
  };
  const closed = new AbortController();
  let reopenings = 0;
  const dispatcher = endpoint.dispatcher(closed.signal);
  const client = new Client(CLIENT_INFO, {
    capabilities: {},
    // The SDK writes nothing anywhere: its diagnostics may hold what the server said.
    logger: {},
    listChanged: {
      tools: {
        autoRefresh: false,
        debounceMs: 0,
        onChanged: () => {
          options.onToolsChanged();
        },
      },
    },
  });
  const transport = new StreamableHTTPClientTransport(endpoint.url, {
    // Redirects are refused by `guardedFetch` itself.
    fetch: guardedFetch(endpoint, dispatcher, seen),
    // A stream of the server that ends is opened again on `timers`: 5 s after at least, whatever
    // delay the server asks (`retry:`), 20 times at most for the connection; then no more.
    reconnectionScheduler: (reconnect, delay) => {
      if (reopenings >= MAX_REOPENINGS) return undefined;
      reopenings += 1;
      const timer = options.timers.setTimeout(reconnect, Math.max(delay, MIN_REOPEN_DELAY_MS));
      return () => {
        options.timers.clearTimeout(timer);
      };
    },
  });
  const close = async (): Promise<void> => {
    closed.abort();
    await client.close().catch(() => undefined);
    await dispatcher.destroy().catch(() => undefined);
  };
  const limit = deadline(options.timers, options.timeoutMs);
  try {
    await client.connect(transport, { signal: limit.signal });
    const tools = await readTools(client, limit.signal);
    const connection: McpConnection = {
      listTools: (signal) => readTools(client, signal),
      callTool: async (name, args, signal) => {
        lastCall += 1;
        const call = String(lastCall);
        const own = new AbortController();
        calls.set(call, own);
        try {
          // The request itself, never the SDK's `callTool`: that one may read the tools on its
          // own (its output validators, a mismatched header of the modern protocol), past the
          // pages and the 100 tools of the catalog, mirror arguments into headers, and call a
          // second time. The result is read by its schema all the same.
          return await client.request(
            { method: 'tools/call', params: { name, arguments: args } },
            { signal: AbortSignal.any([signal, own.signal]), headers: { [CALL_HEADER]: call } },
          );
        } catch (error) {
          if (tooLarge.has(call)) throw new McpAnswerTooLargeError();
          throw error;
        } finally {
          calls.delete(call);
          tooLarge.delete(call);
        }
      },
      get sessionLost() {
        return seen.sessionLost;
      },
      failure: () => failureOf(seen, false),
      close,
    };
    return { connection, tools };
  } catch {
    const reason = failureOf(seen, limit.signal.aborted);
    await close();
    throw new McpConnectError(reason, reason === 'refused_key' ? seen.status : undefined);
  } finally {
    limit.clear();
  }
}
