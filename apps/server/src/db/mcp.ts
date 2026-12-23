import { type McpServerError, type McpServerState, mcpToolChangeSchema } from '@murphy/shared';
import { and, asc, count, eq, isNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import type { CatalogTool } from '../mcp/catalog.js';
import type { DrizzleDb } from './client';
import { readJson } from './json';
import { mcpServers, mcpTools } from './schema';

/**
 * An MCP server as stored. An online one has its `url`, its key in `secret` and the header it goes
 * in (`authHeader`, `null` for `Authorization: Bearer`); a local one its command (`argv`) and its
 * variables (`env`). Neither the key nor the values of the variables ever leave the server, but
 * in the requests to the server and to the runner.
 */
export interface McpServerRecord {
  id: string;
  name: string;
  prefix: string;
  kind: 'remote' | 'local';
  url: string | null;
  authHeader: string | null;
  secret: string | null;
  argv: string[] | null;
  env: Record<string, string> | null;
  state: McpServerState;
  /** When the server came into its state, in milliseconds since the epoch. */
  stateSince: number;
  error: McpServerError | null;
  /** The last line of a local server that stopped, its variables hidden: for the app only. */
  errorLine: string | null;
  /** The exit code of a local server that stopped, when it exited by itself: for the app only. */
  errorExitCode: number | null;
  createdAt: number;
}

export interface McpStore {
  /** Every server, the oldest first. */
  servers(): McpServerRecord[];
  server(id: string): McpServerRecord | undefined;
  /** Whether a server already has this name, without its case. */
  nameTaken(name: string): boolean;
  /** The prefixes of the tools' names already given. */
  prefixes(): Set<string>;
  /**
   * Saves an online server just reached, `connected` from now on, with its tools. Throws on a name
   * or a prefix taken (the unique indexes): the caller checked them before.
   */
  addRemote(input: {
    name: string;
    prefix: string;
    url: string;
    authHeader: string | null;
    secret: string | null;
    tools: readonly CatalogTool[];
  }): McpServerRecord;
  /**
   * Saves a local server just started and reached, `connected` from now on, with its tools, under
   * the identifier the runner knows it by. Throws on a name or a prefix taken.
   */
  addLocal(input: {
    id: string;
    name: string;
    prefix: string;
    argv: readonly string[];
    env: Readonly<Record<string, string>>;
    tools: readonly CatalogTool[];
  }): McpServerRecord;
  /** How many local servers are saved. */
  localCount(): number;
  /** Replaces the command and the variables of a local server; the former go through `afterErase`. */
  setLocal(
    id: string,
    local: { argv: readonly string[]; env: Readonly<Record<string, string>> },
  ): void;
  /**
   * Puts the server in `state` (with its reason in `error`, and the last line and the exit code of
   * a local one that stopped), dated now if the state or the reason changes.
   */
  setState(
    id: string,
    state: McpServerState,
    error: McpServerError | null,
    stop?: { line?: string | undefined; exitCode?: number | undefined },
  ): void;
  /** Replaces the key and its header. The former key goes through `afterErase`. */
  setKey(id: string, key: { secret: string | null; authHeader: string | null }): void;
  /** Removes the server, its tools and its key; `false` when there was none. */
  remove(id: string): boolean;
  /** The tools of a server, in the order of the server. */
  tools(serverId: string): CatalogTool[];
  tool(serverId: string, name: string): CatalogTool | undefined;
  /** Saves a reading of the tools of a server (`reconcileTools`): every tool it gives. */
  saveTools(serverId: string, tools: readonly CatalogTool[]): void;
  /** Changes some fields of a tool. */
  updateTool(
    serverId: string,
    name: string,
    fields: Partial<
      Pick<
        CatalogTool,
        'enabled' | 'confirm' | 'confirmRestored' | 'review' | 'changes' | 'previousDescription'
      >
    >,
  ): void;
  /**
   * How many tools are active, every server together but `exceptServerId`: on, present and not
   * refused, paused ones included.
   */
  activeToolCount(exceptServerId?: string): number;
}

const changesSchema = z.array(mcpToolChangeSchema).catch([]);
const argvSchema = z.array(z.string()).nullable().catch(null);
const envSchema = z.record(z.string(), z.string()).nullable().catch(null);

/** The uniqueness of the names of the servers: lowercase. */
function nameKey(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

type ServerRow = typeof mcpServers.$inferSelect;
type ToolRow = typeof mcpTools.$inferSelect;

function serverRecord(row: ServerRow): McpServerRecord {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    kind: row.kind,
    url: row.url,
    authHeader: row.authHeader,
    secret: row.secret,
    argv: row.argv === null ? null : argvSchema.parse(readJson(row.argv)),
    env: row.env === null ? null : envSchema.parse(readJson(row.env)),
    state: row.state,
    stateSince: row.stateSince,
    error: row.error,
    errorLine: row.errorLine,
    errorExitCode: row.errorExitCode,
    createdAt: row.createdAt,
  };
}

function catalogTool(row: ToolRow): CatalogTool {
  return {
    name: row.name,
    exposedName: row.exposedName,
    description: row.description,
    inputSchema: row.inputSchema,
    readOnly: row.readOnly,
    fingerprint: row.fingerprint,
    enabled: row.enabled,
    confirm: row.confirm,
    confirmRestored: row.confirmRestored,
    review: row.review,
    changes: changesSchema.parse(readJson(row.changes)),
    previousDescription: row.previousDescription,
    refused: row.refused,
    present: row.present,
    position: row.position,
  };
}

/** The columns of a tool, as saved. */
function toolValues(serverId: string, tool: CatalogTool, now: number) {
  return { ...tool, serverId, changes: JSON.stringify(tool.changes), updatedAt: now };
}

/**
 * The store of the MCP servers and their tools. A key replaced, or removed with its server, goes
 * through `afterErase`: it stays neither in the file nor in the write-ahead log.
 */
export function createMcpStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
  afterErase: () => void,
): McpStore {
  const upsertTools = (serverId: string, tools: readonly CatalogTool[]): void => {
    const at = now();
    for (const tool of tools) {
      const values = toolValues(serverId, tool, at);
      db.insert(mcpTools)
        .values(values)
        .onConflictDoUpdate({ target: [mcpTools.serverId, mcpTools.name], set: values })
        .run();
    }
  };
  const read = (id: string) => db.select().from(mcpServers).where(eq(mcpServers.id, id)).get();

  return {
    servers: () =>
      db
        .select()
        .from(mcpServers)
        .orderBy(asc(mcpServers.createdAt), asc(mcpServers.id))
        .all()
        .map(serverRecord),
    server(id) {
      const row = read(id);
      return row === undefined ? undefined : serverRecord(row);
    },
    nameTaken: (name) =>
      db
        .select({ id: mcpServers.id })
        .from(mcpServers)
        .where(eq(mcpServers.nameKey, nameKey(name)))
        .get() !== undefined,
    prefixes: () =>
      new Set(
        db
          .select({ prefix: mcpServers.prefix })
          .from(mcpServers)
          .all()
          .map(({ prefix }) => prefix),
      ),
    addRemote({ tools, ...server }) {
      const at = now();
      const row = {
        id: newId(),
        ...server,
        nameKey: nameKey(server.name),
        kind: 'remote' as const,
        state: 'connected' as const,
        stateSince: at,
        createdAt: at,
      };
      db.transaction(() => {
        db.insert(mcpServers).values(row).run();
        upsertTools(row.id, tools);
      });
      return serverRecord({
        ...row,
        argv: null,
        env: null,
        error: null,
        errorLine: null,
        errorExitCode: null,
      });
    },
    addLocal({ tools, argv, env, ...server }) {
      const at = now();
      const row = {
        ...server,
        nameKey: nameKey(server.name),
        kind: 'local' as const,
        argv: JSON.stringify(argv),
        env: JSON.stringify(env),
        state: 'connected' as const,
        stateSince: at,
        createdAt: at,
      };
      db.transaction(() => {
        db.insert(mcpServers).values(row).run();
        upsertTools(row.id, tools);
      });
      return serverRecord({
        ...row,
        url: null,
        authHeader: null,
        secret: null,
        error: null,
        errorLine: null,
        errorExitCode: null,
      });
    },
    localCount: () =>
      db.select({ total: count() }).from(mcpServers).where(eq(mcpServers.kind, 'local')).get()
        ?.total ?? 0,
    setLocal(id, { argv, env }) {
      db.update(mcpServers)
        .set({ argv: JSON.stringify(argv), env: JSON.stringify(env) })
        .where(eq(mcpServers.id, id))
        .run();
      afterErase();
    },
    setState(id, state, error, stop = {}) {
      const current = read(id);
      if (current === undefined) return;
      const errorLine = stop.line ?? null;
      const errorExitCode = stop.exitCode ?? null;
      if (current.state === state && current.error === error) {
        if (current.errorLine !== errorLine || current.errorExitCode !== errorExitCode) {
          db.update(mcpServers)
            .set({ errorLine, errorExitCode })
            .where(eq(mcpServers.id, id))
            .run();
        }
        return;
      }
      db.update(mcpServers)
        .set({ state, error, errorLine, errorExitCode, stateSince: now() })
        .where(eq(mcpServers.id, id))
        .run();
    },
    setKey(id, { secret, authHeader }) {
      db.update(mcpServers).set({ secret, authHeader }).where(eq(mcpServers.id, id)).run();
      afterErase();
    },
    remove(id) {
      const { changes } = db.delete(mcpServers).where(eq(mcpServers.id, id)).run();
      afterErase();
      return changes > 0;
    },
    tools: (serverId) =>
      db
        .select()
        .from(mcpTools)
        .where(eq(mcpTools.serverId, serverId))
        .orderBy(asc(mcpTools.position))
        .all()
        .map(catalogTool),
    tool(serverId, name) {
      const row = db
        .select()
        .from(mcpTools)
        .where(and(eq(mcpTools.serverId, serverId), eq(mcpTools.name, name)))
        .get();
      return row === undefined ? undefined : catalogTool(row);
    },
    saveTools(serverId, tools) {
      db.transaction(() => {
        upsertTools(serverId, tools);
      });
    },
    updateTool(serverId, name, { changes, ...fields }) {
      db.update(mcpTools)
        .set({
          ...fields,
          ...(changes === undefined ? {} : { changes: JSON.stringify(changes) }),
          updatedAt: now(),
        })
        .where(and(eq(mcpTools.serverId, serverId), eq(mcpTools.name, name)))
        .run();
    },
    activeToolCount(exceptServerId) {
      const active = and(
        eq(mcpTools.enabled, true),
        eq(mcpTools.present, true),
        isNull(mcpTools.refused),
        exceptServerId === undefined ? undefined : ne(mcpTools.serverId, exceptServerId),
      );
      return db.select({ total: count() }).from(mcpTools).where(active).get()?.total ?? 0;
    },
  };
}
