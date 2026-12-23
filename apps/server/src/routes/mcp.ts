import {
  formatMcpCommand,
  MAX_ACTIVE_MCP_TOOLS,
  mcpAddServerRequestSchema,
  type McpFailureReason,
  mcpHeaderNameSchema,
  mcpKeyRequestSchema,
  mcpLocalUpdateRequestSchema,
  type McpServer,
  type McpServerDetailResponse,
  type McpServersResponse,
  type McpTool,
  mcpToolUpdateRequestSchema,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import type { McpServerRecord } from '../db/mcp.js';
import { AppError, conflict, invalidRequest, notFound } from '../errors.js';
import type { CatalogTool } from '../mcp/catalog.js';
import { type McpHub, McpHubError } from '../mcp/hub.js';
import { parseId } from './params.js';

interface McpRoutesOptions {
  db: Db;
  hub: McpHub;
  /** The local servers are installed: the runner is configured (`MCP_RUNNER_URL`). */
  localAvailable: boolean;
}

const INVALID_SERVER_ID = 'Identifiant de serveur invalide.';
const SERVER_NOT_FOUND = 'Serveur introuvable.';
const TOOL_NOT_FOUND = 'Outil introuvable.';
const INVALID_SERVER = 'Serveur invalide : vérifie le nom, l’adresse et la clé.';
const INVALID_SWITCHES = 'Réglage d’outil invalide.';
const INVALID_KEY = 'Clé invalide.';
const INVALID_LOCAL = 'Commande ou variables invalides.';
const TOO_MANY_ACTIVE = '20 outils actifs au plus : coupe-en un autre pour allumer celui-ci.';
const TOOL_REFUSED = 'Murphy ne peut pas utiliser cet outil.';
const TOOL_GONE = 'Le serveur ne propose plus cet outil.';
const READ_FIRST = 'Lis d’abord ce qui a changé : touche « J’ai lu ».';

/**
 * The adding, the replacing of a key, the change of a local server and a retry make a request go
 * out, or a process start: 10 tries a minute at most each, whoever asks.
 */
const CONNECT_RATE_LIMIT = {
  rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: () => 'mcp-connect' },
};

/**
 * The routes on a tool carry its name in their path: they log nothing at the info level, where
 * Fastify writes the path of every request. A name of a tool never goes to the log.
 */
const QUIET = 'warn';

const toolNameSchema = z.string().min(1).max(200);

/** What a refusal says of the server: the name the owner gave it, the status of a key refused. */
interface FailureContext {
  name: string;
  status?: number | undefined;
  /** Whether a key was sent: without one, the server asks for it rather than refusing it. */
  withKey?: boolean;
  /** The last line of a local server that stopped: for the app alone. */
  lastLine?: string | undefined;
  /** Its exit code, when it exited by itself. */
  exitCode?: number | undefined;
}

/** The French text of a refusal, the name the owner gave the server in it when it helps. */
function failureMessage(
  reason: McpFailureReason,
  { name, status, withKey }: FailureContext,
): string {
  switch (reason) {
    case 'invalid_url':
      return 'L’adresse doit commencer par https://.';
    case 'private_address':
      return 'Cette adresse mène au réseau local : ajoute ce serveur en local, par une commande.';
    case 'invalid_header':
      return 'Cet en-tête ne peut pas porter la clé.';
    case 'invalid_command':
      return 'La commande doit commencer par npx ou uvx.';
    case 'invalid_env':
      return 'Variable d’environnement invalide.';
    case 'duplicate_name':
      return 'Un serveur porte déjà ce nom.';
    case 'too_many_servers':
      return '10 serveurs au plus : retire-en un pour en ajouter un autre.';
    case 'local_unavailable':
      return 'Les serveurs locaux ne sont pas installés sur le serveur de Murphy : voir le guide d’installation, sur le PC.';
    case 'no_local_slot':
      return '3 serveurs locaux au plus : retire-en un pour en ajouter un autre.';
    case 'refused_key': {
      const error = status === undefined ? '' : ` (erreur ${String(status)})`;
      return withKey === false
        ? `${name} demande une clé${error}.`
        : `${name} a refusé la clé${error}. Rien n’est enregistré : vérifie la clé et réessaie.`;
    }
    case 'oauth_required':
      return 'Ce serveur demande une connexion par compte (OAuth), que Murphy ne sait pas encore faire.';
    case 'unreachable':
      return `${name} ne répond pas.`;
    case 'not_mcp':
      return 'Ce n’est pas un serveur MCP.';
    case 'crashed':
      return 'Le serveur s’est arrêté au démarrage.';
  }
}

/** The HTTP status of a refusal: the request (400), the server of Murphy (409), the MCP server (502). */
function failureStatus(reason: McpFailureReason): number {
  switch (reason) {
    case 'local_unavailable':
    case 'no_local_slot':
      return 409;
    case 'refused_key':
    case 'oauth_required':
    case 'unreachable':
    case 'not_mcp':
    case 'crashed':
      return 502;
    case 'invalid_url':
    case 'private_address':
    case 'invalid_header':
    case 'invalid_command':
    case 'invalid_env':
    case 'duplicate_name':
    case 'too_many_servers':
      return 400;
  }
}

function failure(reason: McpFailureReason, context: FailureContext): AppError {
  const status = failureStatus(reason);
  const code = status === 502 ? 'unavailable' : status === 409 ? 'conflict' : 'invalid_request';
  return new AppError(status, code, failureMessage(reason, context), reason, {
    lastLine: context.lastLine,
    exitCode: context.exitCode,
  });
}

/** Runs a work of the hub, its refusal turned into the HTTP error. */
async function viaHub<T>(context: FailureContext, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof McpHubError)) throw error;
    if (error.reason === 'not_found') throw notFound(SERVER_NOT_FOUND);
    throw failure(error.reason, {
      ...context,
      status: error.status,
      lastLine: error.lastLine,
      exitCode: error.exitCode,
    });
  }
}

function toolView(tool: CatalogTool): McpTool {
  return {
    name: tool.name,
    description: tool.description,
    readOnly: tool.readOnly,
    enabled: tool.enabled,
    confirm: tool.confirm,
    confirmRestored: tool.confirmRestored,
    review: tool.review,
    changes: tool.changes,
    ...(tool.previousDescription === null ? {} : { previousDescription: tool.previousDescription }),
    ...(tool.refused === null ? {} : { refused: tool.refused }),
    present: tool.present,
  };
}

/** Active: on, present and not refused, paused or not. */
const isActive = (tool: CatalogTool): boolean =>
  tool.enabled && tool.present && tool.refused === null;

/**
 * A server as the Settings show it: never its key nor the values of its variables, the names of
 * these only; the last line of a local one that stopped.
 */
function serverView(server: McpServerRecord, tools: readonly CatalogTool[]): McpServer {
  const url = server.url === null ? null : URL.parse(server.url);
  const present = tools.filter((tool) => tool.present);
  return {
    id: server.id,
    name: server.name,
    kind: server.kind,
    state: server.state,
    stateSince: new Date(server.stateSince).toISOString(),
    ...(server.error === null ? {} : { error: server.error }),
    ...(url === null ? {} : { address: `${url.host}${url.pathname}` }),
    ...(server.argv === null ? {} : { command: formatMcpCommand(server.argv) }),
    ...(server.errorLine === null ? {} : { lastLine: server.errorLine }),
    ...(server.errorExitCode === null ? {} : { exitCode: server.errorExitCode }),
    hasKey: server.secret !== null,
    ...(server.authHeader === null ? {} : { header: server.authHeader }),
    env: Object.keys(server.env ?? {}),
    toolsActive: present.filter(isActive).length,
    toolsTotal: present.length,
    toReview: present.filter((tool) => tool.review !== null).length,
  };
}

function detail(db: Db, id: string): McpServerDetailResponse {
  const server = db.mcp.server(id);
  if (server === undefined) throw notFound(SERVER_NOT_FOUND);
  const tools = db.mcp.tools(id);
  return { server: serverView(server, tools), tools: tools.map(toolView) };
}

/** The server and the tool of a route on a tool. */
function toolParams(db: Db, params: unknown): { id: string; tool: CatalogTool } {
  const id = parseId(params, INVALID_SERVER_ID);
  const name = toolNameSchema.safeParse((params as { name?: unknown }).name);
  if (db.mcp.server(id) === undefined) throw notFound(SERVER_NOT_FOUND);
  const tool = name.success ? db.mcp.tool(id, name.data) : undefined;
  if (tool === undefined) throw notFound(TOOL_NOT_FOUND);
  return { id, tool };
}

/** A body whose header is refused: told apart from any other invalid body. */
function headerRefused(body: unknown): boolean {
  if (typeof body !== 'object' || body === null || !('header' in body)) return false;
  return body.header !== undefined && !mcpHeaderNameSchema.safeParse(body.header).success;
}

export const mcpRoutes: FastifyPluginCallback<McpRoutesOptions> = (
  app,
  { db, hub, localAvailable },
  done,
) => {
  app.get('/mcp/servers', (): McpServersResponse => {
    const servers = db.mcp.servers().map((server) => serverView(server, db.mcp.tools(server.id)));
    return {
      servers,
      localAvailable,
      activeTools: db.mcp.activeToolCount(),
      maxActiveTools: MAX_ACTIVE_MCP_TOOLS,
    };
  });

  app.post('/mcp/servers', { config: CONNECT_RATE_LIMIT }, async (request, reply) => {
    if (headerRefused(request.body)) throw failure('invalid_header', { name: '' });
    const parsed = mcpAddServerRequestSchema.safeParse(request.body);
    if (!parsed.success) throw invalidRequest(INVALID_SERVER);
    const body = parsed.data;
    if (body.kind === 'local') {
      const local = await viaHub({ name: body.name }, () =>
        hub.addLocal({ name: body.name, command: body.command, env: body.env }),
      );
      void reply.code(201);
      return detail(db, local);
    }
    const id = await viaHub({ name: body.name, withKey: body.key !== undefined }, () =>
      hub.addRemote({
        name: body.name,
        url: body.url,
        ...(body.key === undefined ? {} : { key: body.key }),
        ...(body.header === undefined ? {} : { header: body.header }),
      }),
    );
    void reply.code(201);
    return detail(db, id);
  });

  app.get('/mcp/servers/:id', (request): McpServerDetailResponse => {
    return detail(db, parseId(request.params, INVALID_SERVER_ID));
  });

  app.delete('/mcp/servers/:id', async (request, reply) => {
    const id = parseId(request.params, INVALID_SERVER_ID);
    if (!(await hub.remove(id))) throw notFound(SERVER_NOT_FOUND);
    return reply.code(204).send();
  });

  app.patch('/mcp/servers/:id/tools/:name', { logLevel: QUIET }, (request): McpTool => {
    const { id, tool } = toolParams(db, request.params);
    const parsed = mcpToolUpdateRequestSchema.safeParse(request.body);
    if (!parsed.success) throw invalidRequest(INVALID_SWITCHES);
    const { enabled, confirm } = parsed.data;
    return db.transaction(() => {
      if (enabled === true && !tool.enabled) {
        if (tool.refused !== null) throw conflict(TOOL_REFUSED);
        if (!tool.present) throw conflict(TOOL_GONE);
        if (db.mcp.activeToolCount() >= MAX_ACTIVE_MCP_TOOLS) throw conflict(TOO_MANY_ACTIVE);
      }
      if (confirm === false && tool.review === 'changed') throw conflict(READ_FIRST);
      db.mcp.updateTool(id, tool.name, {
        ...(enabled === undefined ? {} : { enabled }),
        ...(confirm === undefined ? {} : { confirm, confirmRestored: false }),
        // Switching a new tool, on or off, is having seen it.
        ...(enabled !== undefined && tool.review === 'new' ? { review: null } : {}),
      });
      return toolView(db.mcp.tool(id, tool.name) ?? tool);
    });
  });

  app.post('/mcp/servers/:id/tools/:name/ack', { logLevel: QUIET }, (request): McpTool => {
    const { id, tool } = toolParams(db, request.params);
    db.mcp.updateTool(id, tool.name, {
      review: null,
      changes: [],
      previousDescription: null,
      confirmRestored: false,
    });
    return toolView(db.mcp.tool(id, tool.name) ?? tool);
  });

  app.put('/mcp/servers/:id/key', { config: CONNECT_RATE_LIMIT }, async (request) => {
    const id = parseId(request.params, INVALID_SERVER_ID);
    const server = db.mcp.server(id);
    if (server === undefined) throw notFound(SERVER_NOT_FOUND);
    if (headerRefused(request.body)) throw failure('invalid_header', { name: server.name });
    const parsed = mcpKeyRequestSchema.safeParse(request.body);
    if (!parsed.success) throw invalidRequest(INVALID_KEY);
    await viaHub({ name: server.name }, () => hub.replaceKey(id, parsed.data));
    return detail(db, id);
  });

  app.patch('/mcp/servers/:id/local', { config: CONNECT_RATE_LIMIT }, async (request) => {
    const id = parseId(request.params, INVALID_SERVER_ID);
    const server = db.mcp.server(id);
    if (server === undefined) throw notFound(SERVER_NOT_FOUND);
    const parsed = mcpLocalUpdateRequestSchema.safeParse(request.body);
    if (!parsed.success) throw invalidRequest(INVALID_LOCAL);
    await viaHub({ name: server.name }, () => hub.setLocal(id, parsed.data));
    return detail(db, id);
  });

  app.post(
    '/mcp/servers/:id/retry',
    { config: CONNECT_RATE_LIMIT },
    async (request): Promise<McpServer> => {
      const id = parseId(request.params, INVALID_SERVER_ID);
      await viaHub({ name: '' }, () => hub.retry(id));
      return detail(db, id).server;
    },
  );

  done();
};
