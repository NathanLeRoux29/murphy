import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import {
  isJSONRPCErrorResponse,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  type JSONRPCMessage,
  ReadBuffer,
  type RequestId,
  serializeMessage,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';

import { serverEnvironment } from './environment.js';
import { type Launcher, SLOT_COUNT } from './isolation.js';
import type { ServerRequest } from './request.js';
import { createStderrTail, type StderrTail } from './stderrTail.js';

/** A server stopped a second time within this delay after the first is `failed`. */
const CRASH_WINDOW_MS = 10 * 60_000;

/** The longest line of the output of a server: past it, the server is stopped. */
const MAX_LINE_BYTES = 4 * 1024 * 1024;

/** The largest request relayed to a server. */
const MAX_REQUEST_BYTES = 1024 * 1024;

/** How long a server stopped by the runner gets after `SIGTERM`, before `SIGKILL`. */
const STOP_GRACE_MS = 5_000;

/** How long the output of a process that ended is still read, before it is given up. */
const DRAIN_MS = 1_000;

/** The error given to the requests a server left waiting when it stopped. */
const STOPPED = { code: -32000, message: 'Le serveur local s’est arrêté.' };

/** `starting` until the server first writes a message, then `running`; `failed` once given up. */
type ServerState = 'starting' | 'running' | 'failed';

interface ServerStatus {
  state: ServerState;
  exitCode?: number;
  /** The last line of its error output, without the values of its variables. */
  lastLine?: string;
}

/** Where the runner reports: identifiers, numbers and fixed reasons, never what a server says. */
export interface RunnerLog {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

export interface ServersOptions {
  launcher: Launcher;
  log: RunnerLog;
  /** The clock of the window of 10 minutes; `Date.now` by default. */
  now?: () => number;
  /** 5 s by default. */
  stopGraceMs?: number;
}

/** A process of a server, and the relay before it. */
interface Instance {
  child: ChildProcess;
  transport: WebStandardStreamableHTTPServerTransport;
  /** The requests sent to the process and not answered yet. */
  pending: Set<RequestId>;
  /** Stopped by the runner: its end is not a crash. */
  stopping: boolean;
  /** Settles once the process ended and its relay is closed. */
  ended: Promise<void>;
}

interface Server {
  id: string;
  slot: number;
  argv: string[];
  env: Record<string, string>;
  state: ServerState;
  exitCode: number | null;
  tail: StderrTail;
  instance: Instance | null;
  /** When the stop that was followed by a new start happened. */
  firstStop: number | null;
  removed: boolean;
  /** The work on the server, one at a time. */
  queue: Promise<unknown>;
}

/** The local servers the runner keeps, each in its slot, and the relay to each. */
export interface Servers {
  /**
   * Starts the server, or starts it again with another command; a server running with the same
   * command and variables is left as it is. `no_slot` when the 3 slots are taken.
   */
  put(id: string, request: ServerRequest): Promise<ServerStatus | 'no_slot'>;
  status(id: string): ServerStatus | undefined;
  /** The servers the runner knows, to see after a restart that it knows none. */
  ids(): string[];
  /** Stops the server, its slot emptied and freed; `false` when there was none. */
  remove(id: string): Promise<boolean>;
  /**
   * Relays an MCP request (Streamable HTTP) to the server's process. A new client (`POST` without
   * session) gets a process started again, the former session forgotten.
   */
  relay(id: string, request: Request): Promise<Response>;
  /** Stops every server. */
  close(): Promise<void>;
}

/** A JSON-RPC error out of the transport: the server is not there. */
function unavailable(status: number): Response {
  return Response.json(
    { jsonrpc: '2.0', id: null, error: STOPPED },
    { status, headers: { 'cache-control': 'no-store' } },
  );
}

/** Sends `signal` to the whole group of the process, its children included. */
function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // The group already ended.
  }
}

function sameRequest(server: Server, request: ServerRequest): boolean {
  return JSON.stringify([server.argv, server.env]) === JSON.stringify([request.argv, request.env]);
}

export function createServers(options: ServersOptions): Servers {
  const { launcher, log } = options;
  const now = options.now ?? Date.now;
  const stopGraceMs = options.stopGraceMs ?? STOP_GRACE_MS;
  const servers = new Map<string, Server>();

  /** Runs `work` once the server's previous work ended. */
  const exclusive = <T>(server: Server, work: () => Promise<T>): Promise<T> => {
    const done = server.queue.then(work, work);
    server.queue = done.catch(() => undefined);
    return done;
  };

  const freeSlot = (): number | null => {
    const taken = new Set([...servers.values()].map((server) => server.slot));
    for (let slot = 1; slot <= SLOT_COUNT; slot += 1) if (!taken.has(slot)) return slot;
    return null;
  };

  /** Reads the messages of the process's output and passes them to the relay. */
  const readOutput = (server: Server, instance: Instance): void => {
    const buffer = new ReadBuffer({ maxBufferSize: MAX_LINE_BYTES });
    instance.child.stdout?.on('data', (chunk: Buffer) => {
      try {
        buffer.append(chunk);
      } catch {
        log.warn({ serverId: server.id, slot: server.slot }, 'mcp server line too large');
        signalGroup(instance.child, 'SIGKILL');
        return;
      }
      for (;;) {
        let message: JSONRPCMessage | null;
        try {
          message = buffer.readMessage();
        } catch {
          // A line that is JSON but not JSON-RPC: skipped.
          continue;
        }
        if (message === null) break;
        if (server.instance === instance && server.state === 'starting') server.state = 'running';
        if (
          (isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) &&
          message.id !== undefined
        ) {
          instance.pending.delete(message.id);
        }
        // An answer to a request the relay no longer waits for is dropped.
        instance.transport.send(message).catch(() => undefined);
      }
    });
  };

  /** Once the process ended: its leftovers ended, its output read, its waiting requests answered. */
  const ending = (instance: Instance): Promise<number | null> =>
    new Promise((resolve) => {
      let settled = false;
      const end = (code: number | null) => {
        if (settled) return;
        settled = true;
        signalGroup(instance.child, 'SIGKILL');
        const drained = new Promise<void>((done) => {
          const timer = setTimeout(done, DRAIN_MS);
          instance.child.once('close', () => {
            clearTimeout(timer);
            done();
          });
        });
        void drained.then(async () => {
          for (const id of instance.pending) {
            await instance.transport
              .send({ jsonrpc: '2.0', id, error: STOPPED })
              .catch(() => undefined);
          }
          instance.pending.clear();
          await instance.transport.close();
          resolve(code);
        });
      };
      instance.child.once('exit', (code) => {
        end(code);
      });
      instance.child.once('error', () => {
        end(null);
      });
    });

  /** The process stopped without the runner asking: started again once, else `failed`. */
  const stopped = async (server: Server, instance: Instance, code: number | null) => {
    if (instance.stopping || server.removed || server.instance !== instance) return;
    server.instance = null;
    server.exitCode = code;
    const at = now();
    if (server.firstStop !== null && at - server.firstStop < CRASH_WINDOW_MS) {
      server.state = 'failed';
      log.warn({ serverId: server.id, slot: server.slot, exitCode: code }, 'mcp server failed');
      // Given up on: what it left running (a daemon out of its group) ends now, not at its removal.
      await launcher.clear(server.slot).catch(() => {
        log.warn({ serverId: server.id, slot: server.slot }, 'mcp server slot not cleared');
      });
      return;
    }
    server.firstStop = at;
    log.warn({ serverId: server.id, slot: server.slot, exitCode: code }, 'mcp server restarted');
    await start(server);
  };

  /** Starts a process for the server, in its slot emptied first. */
  const start = async (server: Server): Promise<void> => {
    server.state = 'starting';
    server.exitCode = null;
    server.tail.clear();
    try {
      await launcher.prepare(server.slot);
    } catch {
      server.state = 'failed';
      log.warn({ serverId: server.id, slot: server.slot }, 'mcp server slot not ready');
      return;
    }
    const env = serverEnvironment(launcher.home(server.slot), server.env);
    const child = launcher.spawn(server.slot, server.argv, env);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      maxRequestBodySize: MAX_REQUEST_BYTES,
    });
    const instance: Instance = {
      child,
      transport,
      pending: new Set(),
      stopping: false,
      ended: Promise.resolve(),
    };
    child.stdin?.on('error', () => undefined);
    child.stderr?.on('data', (chunk: Buffer) => {
      server.tail.append(chunk);
    });
    transport.onmessage = (message) => {
      if (isJSONRPCRequest(message)) instance.pending.add(message.id);
      child.stdin?.write(serializeMessage(message));
    };
    readOutput(server, instance);
    instance.ended = ending(instance).then((code) => {
      void exclusive(server, () => stopped(server, instance, code));
    });
    server.instance = instance;
    log.info({ serverId: server.id, slot: server.slot }, 'mcp server started');
  };

  /** Stops the process of the server: `SIGTERM` to its group, `SIGKILL` after the grace. */
  const stop = async (server: Server): Promise<void> => {
    const { instance } = server;
    if (instance === null) return;
    instance.stopping = true;
    signalGroup(instance.child, 'SIGTERM');
    const timer = setTimeout(() => {
      signalGroup(instance.child, 'SIGKILL');
    }, stopGraceMs);
    await instance.ended;
    clearTimeout(timer);
    server.instance = null;
  };

  const status = (server: Server): ServerStatus => {
    const lastLine = server.tail.lastLine(Object.values(server.env));
    return {
      state: server.state,
      ...(server.exitCode === null ? {} : { exitCode: server.exitCode }),
      ...(lastLine === null ? {} : { lastLine }),
    };
  };

  const remove = async (server: Server): Promise<void> => {
    await exclusive(server, async () => {
      server.removed = true;
      await stop(server);
      try {
        await launcher.clear(server.slot);
      } catch {
        log.warn({ serverId: server.id, slot: server.slot }, 'mcp server slot not cleared');
      }
    });
    if (servers.get(server.id) === server) servers.delete(server.id);
    log.info({ serverId: server.id, slot: server.slot }, 'mcp server removed');
  };

  const put = async (id: string, request: ServerRequest): Promise<ServerStatus | 'no_slot'> => {
    const known = servers.get(id);
    if (known?.removed === true) {
      await known.queue;
      return put(id, request);
    }
    if (known === undefined) {
      const slot = freeSlot();
      if (slot === null) return 'no_slot';
      const server: Server = {
        id,
        slot,
        argv: request.argv,
        env: request.env,
        state: 'starting',
        exitCode: null,
        tail: createStderrTail(),
        instance: null,
        firstStop: null,
        removed: false,
        queue: Promise.resolve(),
      };
      servers.set(id, server);
      await exclusive(server, () => start(server));
      return status(server);
    }
    await exclusive(known, async () => {
      if (sameRequest(known, request) && known.state !== 'failed') return;
      await stop(known);
      known.argv = request.argv;
      known.env = request.env;
      known.firstStop = null;
      await start(known);
    });
    return status(known);
  };

  return {
    put,
    status(id) {
      const server = servers.get(id);
      return server === undefined || server.removed ? undefined : status(server);
    },
    ids: () => [...servers.values()].filter((server) => !server.removed).map(({ id }) => id),
    async remove(id) {
      const server = servers.get(id);
      if (server === undefined || server.removed) return false;
      await remove(server);
      return true;
    },
    async relay(id, request) {
      const server = servers.get(id);
      if (server === undefined || server.removed) return unavailable(404);
      if (request.method === 'POST' && !request.headers.has('mcp-session-id')) {
        await exclusive(server, async () => {
          if (server.instance?.transport.sessionId === undefined) return;
          await stop(server);
          await start(server);
        });
      }
      const { instance } = server;
      if (instance === null) return unavailable(503);
      return instance.transport.handleRequest(request);
    },
    async close() {
      await Promise.all([...servers.values()].map((server) => remove(server)));
    },
  };
}
