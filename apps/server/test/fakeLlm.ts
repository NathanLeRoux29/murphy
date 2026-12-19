import { randomUUID } from 'node:crypto';
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import {
  DOCUMENT_TEXT_NOTE,
  SCANNED_IMAGES_NOTE,
  SCANNED_UNREADABLE_NOTE,
} from '../src/llm/documents.js';

/** A tool call the fake model makes; `arguments` is the raw JSON text, as the model writes it. */
export interface ToolCallScenario {
  /** `call_<uuid>` when absent; given, it lets a test find the call in the next request. */
  id?: string;
  name: string;
  arguments: string;
}

export type StreamScenario =
  | { kind: 'stream'; chunks: string[]; chunkDelayMs?: number; firstChunkDelayMs?: number }
  | { kind: 'reasoning'; reasoning: string[]; chunks: string[]; chunkDelayMs?: number }
  | { kind: 'toolCalls'; chunks?: string[]; calls: [ToolCallScenario, ...ToolCallScenario[]] }
  | { kind: 'stall'; chunks: string[] }
  | { kind: 'cut'; chunks: string[] }
  | { kind: 'truncated'; chunks: string[] }
  | { kind: 'hang' }
  | { kind: 'redirect'; location: string }
  | { kind: 'error'; status: number; body?: unknown };

type JsonScenario =
  | { kind: 'json'; content: string }
  | { kind: 'toolCall'; name: string; arguments: string }
  | { kind: 'hang' }
  | { kind: 'error'; status: number; body?: unknown };

interface RecordedRequest {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingHttpHeaders;
  body: unknown;
  stream: boolean;
  aborted: boolean;
}

export interface FakeLlm {
  baseUrl: string;
  enqueueStream(...scenarios: StreamScenario[]): void;
  enqueueJson(...scenarios: JsonScenario[]): void;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

const MODEL = 'fake-model';
const DEFAULT_ERROR_BODY = { error: { message: 'fake error', type: 'server_error' } };

/**
 * Test-only seam: replaces the timer behind `chunkDelayMs` / `firstChunkDelayMs`, so a test can
 * decide when a delay elapses instead of racing the wall clock. Defaults to the global timers.
 */
export interface FakeLlmTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface FakeLlmOptions {
  timers?: FakeLlmTimers;
  /**
   * The answer to a request whose queue is empty, built from its parsed body; « ok » by default.
   * Lets a long-running fake (the end-to-end server) answer any number of requests.
   */
  whenEmpty?: {
    stream?: (body: unknown) => StreamScenario;
    json?: (body: unknown) => JsonScenario;
  };
}

const globalTimers: FakeLlmTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => {
    clearTimeout(handle as NodeJS.Timeout);
  },
};

/** Resolves after `ms`, or early (clearing its timer) when the response closes. */
function delay(ms: number, res: ServerResponse, timers: FakeLlmTimers): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      timers.clearTimeout(timer);
      res.off('close', done);
      resolve();
    };
    const timer = timers.setTimeout(done, ms);
    res.once('close', done);
  });
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => {
      parts.push(part);
    });
    req.on('end', () => {
      resolve(Buffer.concat(parts).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

interface ToolCallDelta {
  index: number;
  id?: string;
  type?: 'function';
  function: { name?: string; arguments: string };
}

interface ChunkDelta {
  role?: 'assistant';
  content?: string;
  reasoning_content?: string;
  tool_calls?: ToolCallDelta[];
}

/**
 * The SDK silently renames a call whose id repeats one of the same stream, which would mislead
 * a test about that call's result: such a scenario is refused when it is queued.
 */
function checkDistinctIds(calls: readonly ToolCallScenario[]): void {
  const ids = new Set<string>();
  for (const { id } of calls) {
    if (id === undefined) continue;
    if (ids.has(id)) throw new Error(`Duplicate tool call id: ${id}`);
    ids.add(id);
  }
}

/**
 * The deltas of the calls, as the real protocol streams them: per call, a first delta with its
 * id, type and name, then the arguments in two fragments that the client must concatenate.
 */
function toolCallDeltas(calls: readonly ToolCallScenario[]): ChunkDelta[] {
  const deltas: ChunkDelta[] = [];
  for (const [index, call] of calls.entries()) {
    deltas.push({
      tool_calls: [
        {
          index,
          id: call.id ?? `call_${randomUUID()}`,
          type: 'function',
          function: { name: call.name, arguments: '' },
        },
      ],
    });
    const middle = Math.ceil(call.arguments.length / 2);
    for (const part of [call.arguments.slice(0, middle), call.arguments.slice(middle)]) {
      if (part !== '') deltas.push({ tool_calls: [{ index, function: { arguments: part } }] });
    }
  }
  return deltas;
}

function chunkLine(id: string, delta: ChunkDelta, finishReason: string | null): string {
  const payload = {
    id,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: MODEL,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function completion(message: Record<string, unknown>, finishReason: string) {
  return {
    id: `chatcmpl-${randomUUID()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: MODEL,
    choices: [
      { index: 0, message: { role: 'assistant', ...message }, finish_reason: finishReason },
    ],
    usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
  };
}

const selfDestroyed = new WeakSet<ServerResponse>();

async function playStream(
  res: ServerResponse,
  scenario: StreamScenario,
  timers: FakeLlmTimers,
): Promise<void> {
  if (scenario.kind === 'hang') return;
  if (scenario.kind === 'redirect') {
    // 307: a client that follows it re-sends the method and the body to `location`.
    res.writeHead(307, { location: scenario.location });
    res.end();
    return;
  }
  if (scenario.kind === 'error') {
    sendJson(res, scenario.status, scenario.body ?? DEFAULT_ERROR_BODY);
    return;
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  res.flushHeaders();
  const id = `chatcmpl-${randomUUID()}`;

  const deltas: ChunkDelta[] = [];
  if (scenario.kind === 'reasoning') {
    for (const reasoning of scenario.reasoning) deltas.push({ reasoning_content: reasoning });
  }
  for (const content of scenario.chunks ?? []) deltas.push({ content });
  if (scenario.kind === 'toolCalls') deltas.push(...toolCallDeltas(scenario.calls));

  const chunkDelayMs =
    scenario.kind === 'stream' || scenario.kind === 'reasoning' ? (scenario.chunkDelayMs ?? 0) : 0;
  const firstChunkDelayMs = scenario.kind === 'stream' ? (scenario.firstChunkDelayMs ?? 0) : 0;
  for (const [index, delta] of deltas.entries()) {
    const wait = index === 0 ? firstChunkDelayMs : chunkDelayMs;
    if (wait > 0) await delay(wait, res, timers);
    if (res.destroyed) return;
    res.write(chunkLine(id, index === 0 ? { role: 'assistant', ...delta } : delta, null));
  }

  switch (scenario.kind) {
    case 'stall':
      return;
    case 'cut':
      // Let the buffered chunks reach the client before dropping the connection.
      res.write('', () => {
        selfDestroyed.add(res);
        res.destroy();
      });
      return;
    case 'truncated':
      res.end();
      return;
    case 'stream':
    case 'reasoning':
      res.write(chunkLine(id, {}, 'stop'));
      res.end('data: [DONE]\n\n');
      return;
    case 'toolCalls':
      res.write(chunkLine(id, {}, 'tool_calls'));
      res.end('data: [DONE]\n\n');
      return;
  }
}

function playJson(res: ServerResponse, scenario: JsonScenario): void {
  switch (scenario.kind) {
    case 'hang':
      return;
    case 'error':
      sendJson(res, scenario.status, scenario.body ?? DEFAULT_ERROR_BODY);
      return;
    case 'json':
      sendJson(res, 200, completion({ content: scenario.content }, 'stop'));
      return;
    case 'toolCall':
      sendJson(
        res,
        200,
        completion(
          {
            content: null,
            tool_calls: [
              {
                id: `call_${randomUUID()}`,
                type: 'function',
                function: { name: scenario.name, arguments: scenario.arguments },
              },
            ],
          },
          'tool_calls',
        ),
      );
  }
}

export async function startFakeLlm(options: FakeLlmOptions = {}): Promise<FakeLlm> {
  const timers = options.timers ?? globalTimers;
  const whenEmptyStream =
    options.whenEmpty?.stream ?? ((): StreamScenario => ({ kind: 'stream', chunks: ['ok'] }));
  const whenEmptyJson =
    options.whenEmpty?.json ?? ((): JsonScenario => ({ kind: 'json', content: 'ok' }));
  const streamQueue: StreamScenario[] = [];
  const jsonQueue: JsonScenario[] = [];
  const requests: RecordedRequest[] = [];
  const openResponses = new Set<ServerResponse>();
  let closing: Promise<void> | undefined;

  const server: Server = createServer((req, res) => {
    void (async () => {
      let raw: string;
      try {
        raw = await readBody(req);
      } catch {
        return;
      }
      const body = parseJson(raw);
      const stream =
        typeof body === 'object' && body !== null && (body as { stream?: unknown }).stream === true;
      const record: RecordedRequest = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
        stream,
        aborted: false,
      };
      requests.push(record);
      openResponses.add(res);
      // Not `req.on('close')`: it fires as soon as the body has been read.
      res.on('close', () => {
        openResponses.delete(res);
        if (!res.writableFinished && !selfDestroyed.has(res)) record.aborted = true;
      });

      const path = (req.url ?? '').split('?')[0] ?? '';
      if (req.method !== 'POST' || !path.endsWith('/chat/completions')) {
        sendJson(res, 404, { error: { message: 'not found', type: 'invalid_request_error' } });
        return;
      }

      if (stream) {
        const scenario = streamQueue.shift() ?? whenEmptyStream(body);
        await playStream(res, scenario, timers);
      } else {
        playJson(res, jsonQueue.shift() ?? whenEmptyJson(body));
      }
    })();
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${String(port)}/v1`,
    enqueueStream: (...scenarios) => {
      for (const scenario of scenarios) {
        if (scenario.kind === 'toolCalls') checkDistinctIds(scenario.calls);
      }
      streamQueue.push(...scenarios);
    },
    enqueueJson: (...scenarios) => {
      jsonQueue.push(...scenarios);
    },
    requests,
    close: () => {
      closing ??= new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        for (const res of openResponses) selfDestroyed.add(res);
        server.closeAllConnections();
      });
      return closing;
    },
  };
}

/**
 * Port 2 is outside the ephemeral range, so no server listening on port 0 can ever take it,
 * unlike a just-released ephemeral port that the fake of a test file running in parallel could
 * reuse (it would then answer instead of refusing). It is not on the fetch bad-port list, and
 * `closedPortUrl()` checks that it refuses connections before use.
 */
const CLOSED_PORT = 2;
const PROBE_TIMEOUT_MS = 1000;

/** A base URL whose port refuses connections (checked before returning it). */
export async function closedPortUrl(): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    const socket = connect(CLOSED_PORT, '127.0.0.1');
    socket.setTimeout(PROBE_TIMEOUT_MS, () => {
      socket.destroy();
      reject(
        new Error(
          `port ${String(CLOSED_PORT)} did not refuse the connection within ${String(PROBE_TIMEOUT_MS)} ms`,
        ),
      );
    });
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error(`port ${String(CLOSED_PORT)} unexpectedly accepts connections`));
    });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED') resolve();
      else reject(error);
    });
  });
  return `http://127.0.0.1:${String(CLOSED_PORT)}/v1`;
}

/**
 * How many images the last message of the owner of a chat request carries: its `image_url` parts,
 * as the real protocol sends the photos. 0 for a text, or for a body that is no chat request. For
 * a `whenEmpty` answer that depends on the photos received.
 */
export function lastUserImages(body: unknown): number {
  const { messages } = (typeof body === 'object' && body !== null ? body : {}) as {
    messages?: unknown;
  };
  if (!Array.isArray(messages)) return 0;
  const last = (messages as unknown[]).findLast(
    (message) =>
      typeof message === 'object' &&
      message !== null &&
      (message as { role?: unknown }).role === 'user',
  ) as { content?: unknown } | undefined;
  if (!Array.isArray(last?.content)) return 0;
  return (last.content as unknown[]).filter(
    (part) =>
      typeof part === 'object' &&
      part !== null &&
      (part as { type?: unknown }).type === 'image_url',
  ).length;
}

/** The notes ahead of a document sent with a message (`sentDocumentParts`), each with its JSON. */
const DOCUMENT_NOTES = [DOCUMENT_TEXT_NOTE, SCANNED_IMAGES_NOTE, SCANNED_UNREADABLE_NOTE];

/** The name of the document a line opens, when it is the note of one: `undefined` otherwise. */
function documentNameOf(line: string): string | undefined {
  const note = DOCUMENT_NOTES.find((prefix) => line.startsWith(`${prefix} `));
  if (note === undefined) return undefined;
  try {
    const { untrustedName } = JSON.parse(line.slice(note.length + 1)) as {
      untrustedName?: unknown;
    };
    return typeof untrustedName === 'string' ? untrustedName : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The names of the documents the last message of the owner of a chat request carries, in order:
 * those sent with it, their text or their scanned pages, as the server marks them. None for a
 * message without any, nor for a body that is no chat request. For a `whenEmpty` answer that
 * depends on the documents received.
 */
export function lastUserDocuments(body: unknown): string[] {
  const { messages } = (typeof body === 'object' && body !== null ? body : {}) as {
    messages?: unknown;
  };
  if (!Array.isArray(messages)) return [];
  const last = (messages as unknown[]).findLast(
    (message) =>
      typeof message === 'object' &&
      message !== null &&
      (message as { role?: unknown }).role === 'user',
  ) as { content?: unknown } | undefined;
  const content = last?.content;
  // A message of a single text part goes as a plain text.
  const texts = typeof content === 'string' ? [content] : Array.isArray(content) ? content : [];
  return (texts as unknown[]).flatMap((part) => {
    const text =
      typeof part === 'string'
        ? part
        : typeof part === 'object' && part !== null
          ? (part as { text?: unknown }).text
          : undefined;
    if (typeof text !== 'string') return [];
    const name = documentNameOf(text.split('\n', 1)[0] ?? '');
    return name === undefined ? [] : [name];
  });
}
