import { type CallToolResult, ProtocolError } from '@modelcontextprotocol/client';
import { MAX_MCP_SERVERS, type McpFailureReason, parseMcpUrl } from '@murphy/shared';

import type { Db } from '../db/client.js';
import type { McpServerRecord } from '../db/mcp.js';
import type { Timers } from '../timers.js';
import { classifyHost } from '../web/address.js';
import type { Network } from '../web/network.js';
import { type ListedTool, reconcileTools, serverPrefix } from './catalog.js';
import {
  connectRemote,
  McpAnswerTooLargeError,
  type McpConnection,
  McpConnectError,
  type RemoteFailure,
  type RemoteTarget,
} from './remote.js';

/** How long reaching a server and reading its tools may take. */
const CONNECT_TIMEOUT_MS = 10_000;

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
  /** Replaces the key of an online server, once the server accepted it; else nothing changes. */
  replaceKey(id: string, input: { key: string; header?: string | undefined }): Promise<void>;
  /** Reaches the server again, now. */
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

  /** Connects the server: a new client, its tools read and saved. */
  const connect = async (entry: Entry): Promise<boolean> => {
    const server = db.mcp.server(entry.id);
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

  /** Reaches the server, once at a time: a second call waits for the first. */
  const reach = (entry: Entry): Promise<void> => {
    if (entry.reaching !== null) return entry.reaching;
    clearTimers(entry);
    entry.reaching = (async () => {
      await drop(entry);
      await connect(entry);
    })().finally(() => {
      entry.reaching = null;
    });
    return entry.reaching;
  };

  /**
   * The connection failed in use: a session the server forgot is opened again once, silently; else
   * the server is unreachable (or in error), and tried again later.
   */
  const lost = async (entry: Entry, connection: McpConnection): Promise<void> => {
    if (entry.connection !== connection) return;
    const { sessionLost } = connection;
    const reason = connection.failure();
    clearTimers(entry);
    await drop(entry);
    if (sessionLost) {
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

  return {
    start() {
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
      const checkRoom = (): void => {
        if (db.mcp.nameTaken(name)) throw new McpHubError('duplicate_name');
        if (db.mcp.servers().length >= MAX_MCP_SERVERS) throw new McpHubError('too_many_servers');
      };
      checkRoom();
      const target = { url, key: key ?? null, header: header ?? null };
      const pending: { entry: Entry | null } = { entry: null };
      const { connection, tools: listed } = await tryConnect(target, () => {
        if (pending.entry !== null) toolsChanged(pending.entry);
      });
      try {
        if (closed) throw new McpHubError('unreachable');
        const saved = db.transaction(() => {
          checkRoom();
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
      await reach(entryOf(id));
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
