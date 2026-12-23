import { randomUUID } from 'node:crypto';

import { type CallToolResult, ProtocolError } from '@modelcontextprotocol/client';
import {
  isMcpArgvAllowed,
  isMcpEnvAllowed,
  isMcpEnvNameAllowed,
  MAX_LOCAL_MCP_SERVERS,
  MAX_MCP_SERVERS,
  type McpFailureReason,
  type McpLocalUpdateRequest,
  parseMcpUrl,
  splitMcpCommand,
} from '@murphy/shared';

import type { Db } from '../db/client.js';
import type { McpServerRecord } from '../db/mcp.js';
import type { Timers } from '../timers.js';
import { classifyHost } from '../web/address.js';
import type { Network } from '../web/network.js';
import { type ListedTool, reconcileTools, serverPrefix } from './catalog.js';
import {
  connectLocal,
  connectRemote,
  McpAnswerTooLargeError,
  type McpConnection,
  McpConnectError,
  type RemoteFailure,
  type RemoteTarget,
} from './remote.js';
import { type RunnerClient, RunnerError } from './runnerClient.js';

/** How long reaching a server and reading its tools may take. */
const CONNECT_TIMEOUT_MS = 10_000;

/**
 * How long starting a local server and reading its tools may take: its package is downloaded at
 * each start. The relay starts the process again for each new client: every connection waits it.
 */
const LOCAL_CONNECT_TIMEOUT_MS = 2 * 60_000;

/** How long Murphy waits before asking a local server still starting again. */
const LOCAL_POLL_MS = 1_000;

/** How long Murphy waits before trying an unreachable server again. */
export const RETRY_MS = 5 * 60_000;

/** How often the tools of a connected server are read again, besides `list_changed`. */
export const REFRESH_MS = 60 * 60_000;

/** How long after `list_changed` the tools are read again: the changes told meanwhile together. */
export const CHANGE_DELAY_MS = 5_000;

/** The shortest time between two readings asked by `list_changed`. */
const CHANGE_INTERVAL_MS = 60_000;

/** How long one call of a tool may take during a reply. */
export const CALL_TIMEOUT_MS = 30_000;

/**
 * How long the call of a card confirmed may take: under the 30 s the app waits for
 * `POST /actions/:id/decision`.
 */
export const CONFIRM_CALL_TIMEOUT_MS = 25_000;

/** The most calls running at once on one server; the next ones wait. */
const MAX_CALLS_PER_SERVER = 4;

/** Why the hub refused: the reason of the error the app gets, or a server that does not exist. */
export class McpHubError extends Error {
  constructor(
    readonly reason: McpFailureReason | 'not_found',
    /** The HTTP status of a key refused (401 or 403). */
    readonly status?: number,
    /**
     * The last line of a local server that stopped (`crashed`), its variables hidden: for the app
     * only, never for the model nor a log.
     */
    readonly lastLine?: string,
    /** The exit code of that server, when it exited by itself: for the app only. */
    readonly exitCode?: number,
  ) {
    super(`MCP hub: ${reason}`);
    this.name = 'McpHubError';
  }
}

/**
 * Why a call failed: `outage` (no answer, delay over, answer too big or unreadable),
 * `disconnected` (key refused, OAuth asked), `gone` (server removed, or not connected),
 * `refused` (the server answered an error of the protocol).
 */
export class McpCallError extends Error {
  /**
   * `untrustedMessage`: for `refused`, the words of the error of the protocol the service
   * answered, as it wrote them; never in the log.
   */
  constructor(
    readonly reason: 'outage' | 'disconnected' | 'gone' | 'refused',
    readonly untrustedMessage?: string,
  ) {
    super(`MCP call failed: ${reason}`);
    this.name = 'McpCallError';
  }
}

/** Where the hub reports: identifiers, numbers and fixed reasons only. */
interface HubLog {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

export interface McpHubDeps {
  db: Db;
  /** Where the names of online servers resolve and their sockets open: only tests replace it. */
  network: Network;
  timers: Timers;
  log: HubLog;
  /** The runner of the local servers; `null` when they are not installed (profile `mcp`). */
  runner: RunnerClient | null;
}

/** A local server as the app gives it: its command typed in one line, its variables. */
interface LocalInput {
  name: string;
  command: string;
  env: readonly { name: string; value: string }[];
}

/**
 * The MCP servers, kept connected: one client each. The servers saved are reached at `start`, an
 * unreachable one tried again every 5 minutes, the tools read again on `list_changed` (5 s later,
 * once a minute at most) and every hour. Every write goes to the catalog (`db.mcp`).
 */
export interface McpHub {
  start(): void;
  close(): Promise<void>;
  /**
   * Adds an online server: reaches it and reads its tools within 10 s, then saves it, connected.
   * Nothing is saved when it fails (`McpHubError`).
   */
  addRemote(input: { name: string; url: string; key?: string; header?: string }): Promise<string>;
  /**
   * Adds a local server: starts it in the runner, reaches it and reads its tools within 2 min,
   * then saves it, connected. When it fails nothing is saved, and the server is stopped.
   */
  addLocal(input: LocalInput): Promise<string>;
  /**
   * Starts a local server again with a new command or new variables (a variable without value
   * keeps its value, one left out is taken away), saved once it is reached; when it fails, the
   * former configuration comes back.
   */
  setLocal(id: string, input: McpLocalUpdateRequest): Promise<void>;
  /** Replaces the key of an online server, once the server accepted it; else nothing changes. */
  replaceKey(id: string, input: { key: string; header?: string | undefined }): Promise<void>;
  /** Reaches the server again, now; a local one is started again, even one that stopped twice. */
  retry(id: string): Promise<void>;
  /**
   * Removes a server: its connection closed, its key and tools gone, the cards of its tools still
   * to answer (`pending`, `failed`) cancelled.
   */
  remove(id: string): Promise<boolean>;
  /** Calls a tool, `timeoutMs` at most (30 s by default), 4 calls at once per server. */
  callTool(
    id: string,
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    timeoutMs?: number,
  ): Promise<CallToolResult>;
}

/** What the hub holds of one server. */
interface Entry {
  id: string;
  connection: McpConnection | null;
  /** The reaching in progress, if any. */
  reaching: Promise<void> | null;
  retryTimer: unknown;
  refreshTimer: unknown;
  refreshing: boolean;
  refreshAgain: boolean;
  /** The reading asked by `list_changed`, waiting; or the minute after one, running. */
  changeTimer: unknown;
  /** A change was told, and is not read yet. */
  changePending: boolean;
  running: number;
  waiting: (() => void)[];
  removed: boolean;
}

/** What a failure of reaching makes of the server: `error` for good, or tried again later. */
function stateOf(reason: RemoteFailure): 'error' | 'unreachable' {
  return reason === 'refused_key' || reason === 'oauth_required' ? 'error' : 'unreachable';
}

function targetOf(server: McpServerRecord): RemoteTarget | null {
  const url = server.url === null ? null : parseMcpUrl(server.url);
  return url === null ? null : { url, key: server.secret, header: server.authHeader };
}

/** The command of a local server, split as typed and allowed, or `invalid_command`. */
function commandOf(line: string): string[] {
  const argv = splitMcpCommand(line);
  if (!isMcpArgvAllowed(argv)) throw new McpHubError('invalid_command');
  return argv;
}

/**
 * The variables of a local server, each name once, allowed, or `invalid_env`. A variable without
 * value takes its value in `current`; one it never had is refused.
 */
function envOf(
  vars: readonly { name: string; value?: string | undefined }[],
  current: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const { name, value } of vars) {
    // The name checked first: `__proto__` would change the object rather than add a variable.
    if (!isMcpEnvNameAllowed(name)) throw new McpHubError('invalid_env');
    const kept = value ?? (Object.hasOwn(current, name) ? current[name] : undefined);
    // A variable named without a value is refused: one it already has keeps its value when none
    // is given, never an empty one.
    if (Object.hasOwn(env, name) || kept === undefined || kept === '') {
      throw new McpHubError('invalid_env');
    }
    env[name] = kept;
  }
  if (!isMcpEnvAllowed(env)) throw new McpHubError('invalid_env');
  return env;
}

/** A local server reached: its connection and its tools. */
type Reached = Awaited<ReturnType<typeof connectLocal>>;

export function createMcpHub(deps: McpHubDeps): McpHub {
  const { db, timers, log } = deps;
  const entries = new Map<string, Entry>();
  let closed = false;

  const entryOf = (id: string): Entry => {
    let entry = entries.get(id);
    if (entry === undefined) {
      entry = {
        id,
        connection: null,
        reaching: null,
        retryTimer: undefined,
        refreshTimer: undefined,
        refreshing: false,
        refreshAgain: false,
        changeTimer: undefined,
        changePending: false,
        running: 0,
        waiting: [],
        removed: false,
      };
      entries.set(id, entry);
    }
    return entry;
  };

  /** The hub closed, or the server removed: nothing more is done for it. */
  const stopped = (entry: Entry): boolean => closed || entry.removed;

  /** The connection of the server now: it may change while a call or a reading waits. */
  const connectionOf = (entry: Entry): McpConnection | null => entry.connection;

  const clearTimers = (entry: Entry): void => {
    if (entry.retryTimer !== undefined) timers.clearTimeout(entry.retryTimer);
    if (entry.refreshTimer !== undefined) timers.clearTimeout(entry.refreshTimer);
    if (entry.changeTimer !== undefined) timers.clearTimeout(entry.changeTimer);
    entry.retryTimer = undefined;
    entry.refreshTimer = undefined;
    entry.changeTimer = undefined;
    entry.changePending = false;
  };

  const drop = async (entry: Entry): Promise<void> => {
    const { connection } = entry;
    entry.connection = null;
    await connection?.close();
  };

  /** Saves what the server lists now, reconciled with what Murphy knew. */
  const saveReading = (id: string, listed: readonly ListedTool[]): void => {
    const server = db.mcp.server(id);
    if (server === undefined) return;
    const { tools, counts } = reconcileTools({
      prefix: server.prefix,
      known: db.mcp.tools(id),
      listed,
      adding: false,
      activeElsewhere: 0,
    });
    db.mcp.saveTools(id, tools);
    log.info({ serverId: id, ...counts }, 'mcp tools read');
  };

  const scheduleRetry = (entry: Entry): void => {
    if (stopped(entry)) return;
    entry.retryTimer = timers.setTimeout(() => {
      entry.retryTimer = undefined;
      void reach(entry);
    }, RETRY_MS);
  };

  const scheduleRefresh = (entry: Entry): void => {
    if (stopped(entry)) return;
    entry.refreshTimer = timers.setTimeout(() => {
      entry.refreshTimer = undefined;
      void refresh(entry);
    }, REFRESH_MS);
  };

  /**
   * The server told its tools changed (`list_changed`): they are read 5 s later, every change told
   * meanwhile together, and once a minute at most; a change told within the minute waits for its end.
   */
  const toolsChanged = (entry: Entry): void => {
    if (stopped(entry)) return;
    entry.changePending = true;
    if (entry.changeTimer === undefined) {
      entry.changeTimer = timers.setTimeout(() => {
        changeDue(entry);
      }, CHANGE_DELAY_MS);
    }
  };

  const changeDue = (entry: Entry): void => {
    entry.changeTimer = undefined;
    if (!entry.changePending || stopped(entry)) return;
    entry.changePending = false;
    void refresh(entry);
    entry.changeTimer = timers.setTimeout(() => {
      changeDue(entry);
    }, CHANGE_INTERVAL_MS);
  };

  /** The server could not be reached: `error` for good, or `unreachable` and tried again. */
  const failed = (entry: Entry, reason: RemoteFailure): void => {
    if (entry.removed) return;
    const state = stateOf(reason);
    db.mcp.setState(entry.id, state, state === 'error' ? (reason as 'refused_key') : null);
    log.warn({ serverId: entry.id, reason }, `mcp server ${state}`);
    if (state === 'unreachable') scheduleRetry(entry);
  };

  /**
   * Starts a local server in the runner (`force`: even one the runner gave up on), then reaches it
   * through its relay within 2 min, asking the runner again while it starts. Throws `McpHubError`:
   * `crashed` with the last line once the runner gave up on it.
   */
  const openLocal = async (
    id: string,
    local: { argv: readonly string[]; env: Readonly<Record<string, string>> },
    force: boolean,
    onToolsChanged: () => void,
  ): Promise<Reached> => {
    const { runner } = deps;
    if (runner === null) throw new McpHubError('local_unavailable');
    const crashed = (
      status: { lastLine?: string | undefined; exitCode?: number | undefined } | null,
    ) => new McpHubError('crashed', undefined, status?.lastLine, status?.exitCode);
    const start = Date.now();
    try {
      if (!force) {
        const status = await runner.status(id);
        if (status?.state === 'failed') throw crashed(status);
      }
      if ((await runner.put(id, local.argv, local.env)) === 'no_slot') {
        throw new McpHubError('no_local_slot');
      }
      for (;;) {
        const left = LOCAL_CONNECT_TIMEOUT_MS - (Date.now() - start);
        try {
          return await connectLocal(
            { url: runner.relayUrl(id), token: runner.token },
            { timers, timeoutMs: Math.max(left, 1), onToolsChanged },
          );
        } catch (error) {
          const status = await runner.status(id);
          if (status?.state === 'failed') throw crashed(status);
          if (closed || status === null || left <= LOCAL_POLL_MS) {
            throw new McpHubError(error instanceof McpConnectError ? error.reason : 'unreachable');
          }
          await new Promise<void>((resolve) => {
            timers.setTimeout(resolve, LOCAL_POLL_MS);
          });
        }
      }
    } catch (error) {
      if (error instanceof McpHubError) throw error;
      if (error instanceof RunnerError) {
        log.warn({ serverId: id, reason: error.reason }, 'mcp runner request failed');
      }
      throw new McpHubError('unreachable');
    }
  };

  /** A local server could not be reached: `error` for good (stopped twice), or tried again later. */
  const localFailed = (entry: Entry, error: McpHubError): void => {
    if (entry.removed) return;
    if (error.reason === 'crashed' || error.reason === 'local_unavailable') {
      db.mcp.setState(entry.id, 'error', error.reason, {
        line: error.lastLine,
        exitCode: error.exitCode,
      });
      log.warn({ serverId: entry.id, reason: error.reason }, 'mcp server error');
      return;
    }
    db.mcp.setState(entry.id, 'unreachable', null);
    log.warn({ serverId: entry.id, reason: error.reason }, 'mcp server unreachable');
    scheduleRetry(entry);
  };

  /** Takes a connection just opened for the server: its tools saved, connected. */
  const take = (entry: Entry, { connection, tools }: Reached): void => {
    entry.connection = connection;
    saveReading(entry.id, tools);
    db.mcp.setState(entry.id, 'connected', null);
    scheduleRefresh(entry);
  };

  /** Starts a local server and connects it: a new client, its tools read and saved. */
  const connectLocalEntry = async (
    entry: Entry,
    server: McpServerRecord,
    force: boolean,
  ): Promise<boolean> => {
    if (server.argv === null || server.env === null) return false;
    try {
      const reached = await openLocal(
        entry.id,
        { argv: server.argv, env: server.env },
        force,
        () => {
          toolsChanged(entry);
        },
      );
      if (stopped(entry)) {
        await reached.connection.close();
        return false;
      }
      take(entry, reached);
      log.info({ serverId: entry.id }, 'mcp server connected');
      return true;
    } catch (error) {
      localFailed(entry, error instanceof McpHubError ? error : new McpHubError('unreachable'));
      return false;
    }
  };

  /** Connects the server: a new client, its tools read and saved. */
  const connect = async (entry: Entry, force: boolean): Promise<boolean> => {
    const server = db.mcp.server(entry.id);
    if (server?.kind === 'local') {
      return stopped(entry) ? false : connectLocalEntry(entry, server, force);
    }
    const target = server === undefined ? null : targetOf(server);
    if (target === null || stopped(entry)) return false;
    try {
      const { connection, tools } = await connectRemote(target, {
        network: deps.network,
        timers,
        timeoutMs: CONNECT_TIMEOUT_MS,
        onToolsChanged: () => {
          toolsChanged(entry);
        },
      });
      if (stopped(entry)) {
        await connection.close();
        return false;
      }
      entry.connection = connection;
      saveReading(entry.id, tools);
      db.mcp.setState(entry.id, 'connected', null);
      log.info({ serverId: entry.id }, 'mcp server connected');
      scheduleRefresh(entry);
      return true;
    } catch (error) {
      failed(entry, error instanceof McpConnectError ? error.reason : 'unreachable');
      return false;
    }
  };

  /**
   * Reaches the server, once at a time: a second call waits for the first. `force`: a local
   * server the runner gave up on is started again.
   */
  const reach = (entry: Entry, force = false): Promise<void> => {
    if (entry.reaching !== null) return entry.reaching;
    clearTimers(entry);
    entry.reaching = (async () => {
      await drop(entry);
      await connect(entry, force);
    })().finally(() => {
      entry.reaching = null;
    });
    return entry.reaching;
  };

  /**
   * The connection failed in use: a session the server forgot is opened again once, silently; else
   * the server is unreachable (or in error), and tried again later. A local one is reached again
   * at once: the runner tells whether it started again, gave up on it, or forgot it (restarted).
   */
  const lost = async (entry: Entry, connection: McpConnection): Promise<void> => {
    if (entry.connection !== connection) return;
    const { sessionLost } = connection;
    const reason = connection.failure();
    clearTimers(entry);
    await drop(entry);
    if (sessionLost || db.mcp.server(entry.id)?.kind === 'local') {
      log.info({ serverId: entry.id }, 'mcp session reopened');
      await reach(entry);
      return;
    }
    failed(entry, reason);
  };

  /** Reads the tools again; one reading at a time, a request meanwhile makes one more. */
  const refresh = async (entry: Entry): Promise<void> => {
    const { connection } = entry;
    if (connection === null || stopped(entry)) return;
    if (entry.refreshing) {
      entry.refreshAgain = true;
      return;
    }
    entry.refreshing = true;
    if (entry.refreshTimer !== undefined) timers.clearTimeout(entry.refreshTimer);
    entry.refreshTimer = undefined;
    const limit = new AbortController();
    const timer = timers.setTimeout(() => {
      limit.abort();
    }, CONNECT_TIMEOUT_MS);
    try {
      const tools = await connection.listTools(limit.signal);
      if (connectionOf(entry) === connection) {
        saveReading(entry.id, tools);
        scheduleRefresh(entry);
      }
    } catch {
      await lost(entry, connection);
    } finally {
      timers.clearTimeout(timer);
      entry.refreshing = false;
    }
    if (entry.refreshAgain) {
      entry.refreshAgain = false;
      await refresh(entry);
    }
  };

  /** Waits for one of the 4 places of the server. */
  /**
   * A place among the calls of the server, once free; the wait given up (an outage) once `signal`
   * is cut, its turn then left to the next one.
   */
  const acquire = (entry: Entry, signal: AbortSignal): Promise<void> => {
    if (signal.aborted) return Promise.reject(new McpCallError('outage'));
    if (entry.running < MAX_CALLS_PER_SERVER) {
      entry.running += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const giveUp = () => {
        const at = entry.waiting.indexOf(turn);
        if (at !== -1) entry.waiting.splice(at, 1);
        reject(new McpCallError('outage'));
      };
      const turn = () => {
        signal.removeEventListener('abort', giveUp);
        entry.running += 1;
        resolve();
      };
      entry.waiting.push(turn);
      signal.addEventListener('abort', giveUp, { once: true });
    });
  };

  const release = (entry: Entry): void => {
    entry.running -= 1;
    entry.waiting.shift()?.();
  };

  const requireServer = (id: string): McpServerRecord => {
    const server = db.mcp.server(id);
    if (server === undefined) throw new McpHubError('not_found');
    return server;
  };

  /** A new connection to `target`, or the refusal as the app gets it. */
  const tryConnect = async (target: RemoteTarget, onToolsChanged: () => void) => {
    try {
      return await connectRemote(target, {
        network: deps.network,
        timers,
        timeoutMs: CONNECT_TIMEOUT_MS,
        onToolsChanged,
      });
    } catch (error) {
      if (error instanceof McpConnectError) throw new McpHubError(error.reason, error.status);
      throw new McpHubError('unreachable');
    }
  };

  /** Stops in the runner the servers Murphy no longer has: removed while it was unreachable. */
  const stopOrphans = async (runner: RunnerClient): Promise<void> => {
    try {
      const known = new Set(db.mcp.servers().map(({ id }) => id));
      for (const id of await runner.ids()) {
        if (!known.has(id)) await runner.remove(id);
      }
    } catch (error) {
      const reason = error instanceof RunnerError ? error.reason : 'unreachable';
      log.warn({ reason }, 'mcp runner request failed');
    }
  };

  /** Stops a local server in the runner; a runner unreachable is told in the log only. */
  const stopLocal = async (id: string): Promise<void> => {
    try {
      await deps.runner?.remove(id);
    } catch (error) {
      const reason = error instanceof RunnerError ? error.reason : 'unreachable';
      log.warn({ serverId: id, reason }, 'mcp runner request failed');
    }
  };

  /** The name taken, or no room left: the servers together, the local ones. */
  const checkRoom = (name: string, local: boolean): void => {
    if (db.mcp.nameTaken(name)) throw new McpHubError('duplicate_name');
    if (db.mcp.servers().length >= MAX_MCP_SERVERS) throw new McpHubError('too_many_servers');
    if (local && db.mcp.localCount() >= MAX_LOCAL_MCP_SERVERS) {
      throw new McpHubError('no_local_slot');
    }
  };

  return {
    start() {
      if (deps.runner !== null) void stopOrphans(deps.runner);
      for (const server of db.mcp.servers()) void reach(entryOf(server.id));
    },

    async close() {
      closed = true;
      const all = [...entries.values()];
      for (const entry of all) clearTimers(entry);
      await Promise.all(all.map((entry) => entry.reaching ?? Promise.resolve()));
      await Promise.all(all.map((entry) => drop(entry)));
      for (const entry of all) clearTimers(entry);
    },

    async addRemote({ name, url: input, key, header }) {
      const url = parseMcpUrl(input);
      if (url === null) throw new McpHubError('invalid_url');
      if (classifyHost(url.hostname).kind === 'refused') throw new McpHubError('private_address');
      checkRoom(name, false);
      const target = { url, key: key ?? null, header: header ?? null };
      const pending: { entry: Entry | null } = { entry: null };
      const { connection, tools: listed } = await tryConnect(target, () => {
        if (pending.entry !== null) toolsChanged(pending.entry);
      });
      try {
        if (closed) throw new McpHubError('unreachable');
        const saved = db.transaction(() => {
          checkRoom(name, false);
          const prefix = serverPrefix(name, db.mcp.prefixes());
          const { tools } = reconcileTools({
            prefix,
            known: [],
            listed,
            adding: true,
            activeElsewhere: db.mcp.activeToolCount(),
          });
          return db.mcp.addRemote({
            name,
            prefix,
            url: url.href,
            authHeader: target.header,
            secret: target.key,
            tools,
          });
        });
        const entry = entryOf(saved.id);
        entry.connection = connection;
        pending.entry = entry;
        scheduleRefresh(entry);
        log.info({ serverId: saved.id, tools: db.mcp.tools(saved.id).length }, 'mcp server added');
        return saved.id;
      } catch (error) {
        await connection.close();
        throw error;
      }
    },

    async addLocal({ name, command, env: vars }) {
      if (deps.runner === null) throw new McpHubError('local_unavailable');
      const argv = commandOf(command);
      const env = envOf(vars);
      checkRoom(name, true);
      const id = randomUUID();
      const pending: { entry: Entry | null } = { entry: null };
      let reached: Reached;
      try {
        reached = await openLocal(id, { argv, env }, true, () => {
          if (pending.entry !== null) toolsChanged(pending.entry);
        });
      } catch (error) {
        await stopLocal(id);
        throw error;
      }
      try {
        if (closed) throw new McpHubError('unreachable');
        db.transaction(() => {
          checkRoom(name, true);
          const prefix = serverPrefix(name, db.mcp.prefixes());
          const { tools } = reconcileTools({
            prefix,
            known: [],
            listed: reached.tools,
            adding: true,
            activeElsewhere: db.mcp.activeToolCount(),
          });
          db.mcp.addLocal({ id, name, prefix, argv, env, tools });
        });
      } catch (error) {
        await reached.connection.close();
        await stopLocal(id);
        throw error;
      }
      const entry = entryOf(id);
      entry.connection = reached.connection;
      pending.entry = entry;
      scheduleRefresh(entry);
      log.info({ serverId: id, tools: db.mcp.tools(id).length }, 'mcp server added');
      return id;
    },

    async setLocal(id, { command, env: vars }) {
      const server = db.mcp.server(id);
      if (server?.kind !== 'local' || server.argv === null || server.env === null) {
        throw new McpHubError('not_found');
      }
      const argv = command === undefined ? server.argv : commandOf(command);
      const env = vars === undefined ? server.env : envOf(vars, server.env);
      const entry = entryOf(id);
      if (entry.reaching !== null) await entry.reaching;
      if (stopped(entry)) throw new McpHubError('not_found');
      clearTimers(entry);
      await drop(entry);
      let reached: Reached;
      try {
        reached = await openLocal(id, { argv, env }, true, () => {
          toolsChanged(entry);
        });
      } catch (error) {
        // Removed meanwhile: its start may have come after its stop, stopped again. Else the
        // former configuration comes back, in the background: the app gets the failure now.
        if (entry.removed) await stopLocal(id);
        else void reach(entry, true);
        throw error;
      }
      if (stopped(entry)) {
        await reached.connection.close();
        if (entry.removed) await stopLocal(id);
        throw new McpHubError('not_found');
      }
      db.mcp.setLocal(id, { argv, env });
      take(entry, reached);
      log.info({ serverId: id }, 'mcp local server changed');
    },

    async replaceKey(id, { key, header }) {
      const server = requireServer(id);
      const current = targetOf(server);
      if (current === null) throw new McpHubError('not_found');
      const entry = entryOf(id);
      const { connection, tools } = await tryConnect(
        { url: current.url, key, header: header ?? null },
        () => {
          toolsChanged(entry);
        },
      );
      // A reaching still in progress, with the former key, ends first: its connection is replaced.
      if (entry.reaching !== null) await entry.reaching;
      if (stopped(entry)) {
        await connection.close();
        throw new McpHubError('not_found');
      }
      clearTimers(entry);
      await drop(entry);
      db.mcp.setKey(id, { secret: key, authHeader: header ?? null });
      entry.connection = connection;
      saveReading(id, tools);
      db.mcp.setState(id, 'connected', null);
      log.info({ serverId: id }, 'mcp key replaced');
      scheduleRefresh(entry);
    },

    async retry(id) {
      requireServer(id);
      await reach(entryOf(id), true);
    },

    async remove(id) {
      const entry = entries.get(id);
      if (entry !== undefined) {
        entry.removed = true;
        clearTimers(entry);
        await drop(entry);
        entries.delete(id);
      }
      const server = db.mcp.server(id);
      if (server?.kind === 'local') await stopLocal(id);
      const removed = db.transaction(() => {
        if (server !== undefined) db.actions.cancelOfService(server.prefix);
        return db.mcp.remove(id);
      });
      if (removed) log.info({ serverId: id }, 'mcp server removed');
      return removed;
    },

    async callTool(id, name, args, signal, timeoutMs = CALL_TIMEOUT_MS) {
      const entry = entries.get(id);
      if (entry === undefined || entry.connection === null) throw new McpCallError('gone');
      // The delay runs from the call: the wait for a place among the others counts in it.
      const limit = new AbortController();
      const timer = timers.setTimeout(() => {
        limit.abort();
      }, timeoutMs);
      const cut = AbortSignal.any([signal, limit.signal]);
      try {
        await acquire(entry, cut);
      } catch (error) {
        timers.clearTimeout(timer);
        throw error;
      }
      try {
        const connection = connectionOf(entry);
        if (connection === null) throw new McpCallError('gone');
        try {
          return await connection.callTool(name, args, cut);
        } catch (error) {
          // An answer past 2 MB: the call fails, the connection stays.
          if (error instanceof McpAnswerTooLargeError) throw new McpCallError('outage');
          if (error instanceof ProtocolError) throw new McpCallError('refused', error.message);
          if (signal.aborted || limit.signal.aborted) throw new McpCallError('outage');
          const reason = connection.failure();
          void lost(entry, connection);
          throw new McpCallError(stateOf(reason) === 'error' ? 'disconnected' : 'outage');
        }
      } finally {
        timers.clearTimeout(timer);
        release(entry);
      }
    },
  };
}
