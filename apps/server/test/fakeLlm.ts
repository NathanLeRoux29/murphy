import { randomUUID } from 'node:crypto';
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

type StreamScenario =
  | { kind: 'stream'; chunks: string[]; chunkDelayMs?: number; firstChunkDelayMs?: number }
  | { kind: 'reasoning'; reasoning: string[]; chunks: string[] }
  | { kind: 'stall'; chunks: string[] }
  | { kind: 'cut'; chunks: string[] }
  | { kind: 'truncated'; chunks: string[] }
  | { kind: 'hang' }
  | { kind: 'error'; status: number; body?: unknown };

type JsonScenario =
  | { kind: 'json'; content: string }
  | { kind: 'toolCall'; name: string; arguments: string }
  | { kind: 'hang' }
  | { kind: 'error'; status: number; body?: unknown };

interface RecordedRequest {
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

interface ChunkDelta {
  role?: 'assistant';
  content?: string;
  reasoning_content?: string;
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

async function playStream(res: ServerResponse, scenario: StreamScenario): Promise<void> {
  if (scenario.kind === 'hang') return;
  if (scenario.kind === 'error') {
    sendJson(res, scenario.status, scenario.body ?? DEFAULT_ERROR_BODY);
    return;
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  const id = `chatcmpl-${randomUUID()}`;
  let first = true;
  const write = (delta: ChunkDelta): void => {
    res.write(chunkLine(id, first ? { role: 'assistant', ...delta } : delta, null));
    first = false;
  };

  if (scenario.kind === 'reasoning') {
    for (const reasoning of scenario.reasoning) write({ reasoning_content: reasoning });
  }

  const chunkDelayMs = scenario.kind === 'stream' ? (scenario.chunkDelayMs ?? 0) : 0;
  const firstChunkDelayMs = scenario.kind === 'stream' ? (scenario.firstChunkDelayMs ?? 0) : 0;
  for (const [index, content] of scenario.chunks.entries()) {
    const wait = index === 0 ? firstChunkDelayMs : chunkDelayMs;
    if (wait > 0) await delay(wait);
    if (res.destroyed) return;
    write({ content });
  }

  switch (scenario.kind) {
    case 'stall':
      return;
    case 'cut':
      // Let the buffered chunks reach the client before dropping the connection.
      res.write('', () => res.destroy());
      return;
    case 'truncated':
      res.end();
      return;
    case 'stream':
    case 'reasoning':
      res.write(chunkLine(id, {}, 'stop'));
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

export async function startFakeLlm(): Promise<FakeLlm> {
  const streamQueue: StreamScenario[] = [];
  const jsonQueue: JsonScenario[] = [];
  const requests: RecordedRequest[] = [];
  const sockets = new Set<Socket>();
  let closing: Promise<void> | undefined;

  const server: Server = createServer((req, res) => {
    void (async () => {
      const body = parseJson(await readBody(req));
      const stream =
        typeof body === 'object' && body !== null && (body as { stream?: unknown }).stream === true;
      const record: RecordedRequest = { headers: req.headers, body, stream, aborted: false };
      requests.push(record);
      // Not `req.on('close')`: it fires as soon as the body has been read.
      res.on('close', () => {
        if (!res.writableFinished) record.aborted = true;
      });

      if (stream) {
        await playStream(res, streamQueue.shift() ?? { kind: 'stream', chunks: ['ok'] });
      } else {
        playJson(res, jsonQueue.shift() ?? { kind: 'json', content: 'ok' });
      }
    })();
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${String(port)}/v1`,
    enqueueStream: (...scenarios) => {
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
        for (const socket of sockets) socket.destroy();
      });
      return closing;
    },
  };
}

/** A base URL whose port was just released: connecting to it fails. */
export async function closedPortUrl(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
  return `http://127.0.0.1:${String(port)}/v1`;
}
