import { MAX_MCP_LAST_LINE_LENGTH } from '@murphy/shared';
import { z } from 'zod';

import { withoutControls } from '../text.js';

/** The largest answer of the API of the runner read: a state, a list of identifiers. */
const MAX_ANSWER_BYTES = 64 * 1024;

/**
 * How long a request to the runner may take. `PUT` stops a former process first (5 s at most)
 * and empties its slot: it gets more.
 */
const REQUEST_TIMEOUT_MS = 10_000;
const PUT_TIMEOUT_MS = 30_000;

/**
 * Why a request to the runner failed, a fixed reason: `unreachable` (no answer, a delay over, a
 * redirect, an answer too large or unreadable, an error of the runner), `refused` (the token or
 * the request refused).
 */
export class RunnerError extends Error {
  constructor(readonly reason: 'unreachable' | 'refused') {
    super(`MCP runner: ${reason}`);
    this.name = 'RunnerError';
  }
}

const stateSchema = z.enum(['starting', 'running', 'failed']);

/**
 * The state of a server as the runner tells it. Its last line is cleaned again here, whatever the
 * runner did: no control nor invisible character, the spaces folded, 200 characters at most; one
 * left empty is dropped.
 */
const statusSchema = z
  .object({
    state: stateSchema,
    exitCode: z.int().optional(),
    lastLine: z.string().optional(),
  })
  .transform(({ lastLine, ...status }) => {
    const line = withoutControls(lastLine ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_MCP_LAST_LINE_LENGTH)
      .trimEnd();
    return line === '' ? status : { ...status, lastLine: line };
  });

/** A local server as the runner tells it; `lastLine` never goes to the model nor to a log. */
type RunnerStatus = z.infer<typeof statusSchema>;

/** The API of the runner of the local MCP servers (`apps/mcp-runner`), behind its token. */
export interface RunnerClient {
  /** The token of the runner, for the relay of each server. Never in a reply nor a log. */
  readonly token: string;
  /** The address of the relay of a server (`/servers/:id/mcp`). */
  relayUrl(id: string): URL;
  /**
   * Starts the server, or starts it again with another command or a server `failed`; one running
   * with the same command is left as it is. `no_slot` when the runner has no slot left.
   */
  put(
    id: string,
    argv: readonly string[],
    env: Readonly<Record<string, string>>,
  ): Promise<RunnerStatus['state'] | 'no_slot'>;
  /** The state of the server, `null` when the runner does not know it. */
  status(id: string): Promise<RunnerStatus | null>;
  /** The servers the runner knows. */
  ids(): Promise<string[]>;
  /** Stops the server and empties its slot; nothing when the runner does not know it. */
  remove(id: string): Promise<void>;
}

/** The body of an answer, `null` past `MAX_ANSWER_BYTES`. */
async function boundedText(response: Response): Promise<string | null> {
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * The client of the runner. Its address comes from the configuration alone (`MCP_RUNNER_URL`),
 * never from the app: it does not go through the guard of the public addresses, and its requests
 * go to that origin only, never following a redirect. The token goes in each request, to the
 * runner alone.
 */
export function createRunnerClient(config: { url: string; token: string }): RunnerClient {
  const base = new URL(config.url);
  const authorization = `Bearer ${config.token}`;

  const request = async (
    method: string,
    path: string,
    { body, timeoutMs = REQUEST_TIMEOUT_MS }: { body?: unknown; timeoutMs?: number } = {},
  ): Promise<{ status: number; json: unknown }> => {
    const url = new URL(path, base);
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          authorization,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new RunnerError('unreachable');
    }
    const text = await boundedText(response).catch(() => null);
    if (response.status === 401 || response.status === 400) throw new RunnerError('refused');
    if (
      text === null ||
      response.status >= 500 ||
      (response.status >= 300 && response.status < 400)
    ) {
      throw new RunnerError('unreachable');
    }
    try {
      return { status: response.status, json: text === '' ? null : (JSON.parse(text) as unknown) };
    } catch {
      throw new RunnerError('unreachable');
    }
  };

  /** The answer read by its schema, or an unreadable answer. */
  const read = <T>(schema: z.ZodType<T>, value: unknown): T => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new RunnerError('unreachable');
    return parsed.data;
  };

  const serverPath = (id: string) => `/servers/${encodeURIComponent(id)}`;

  return {
    token: config.token,
    relayUrl: (id) => new URL(`${serverPath(id)}/mcp`, base),
    async put(id, argv, env) {
      const { status, json } = await request('PUT', serverPath(id), {
        body: { argv, env },
        timeoutMs: PUT_TIMEOUT_MS,
      });
      if (status === 409) return 'no_slot';
      return read(z.object({ state: stateSchema }), json).state;
    },
    async status(id) {
      const { status, json } = await request('GET', serverPath(id));
      if (status === 404) return null;
      return read(statusSchema, json);
    },
    async ids() {
      const { json } = await request('GET', '/servers');
      return read(z.object({ servers: z.array(z.string()) }), json).servers;
    },
    async remove(id) {
      await request('DELETE', serverPath(id), { timeoutMs: PUT_TIMEOUT_MS });
    },
  };
}
