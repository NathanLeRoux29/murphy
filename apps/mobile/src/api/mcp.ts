import {
  type McpAddServerRequest,
  type McpKeyRequest,
  type McpLocalUpdateRequest,
  type McpServer,
  type McpServerDetailResponse,
  mcpServerDetailResponseSchema,
  type McpServerKind,
  mcpServerSchema,
  type McpServersResponse,
  mcpServersResponseSchema,
  type McpTool,
  mcpToolSchema,
  type McpToolUpdateRequest,
} from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';

/**
 * How long an online server may take to answer an adding, a new key or a retry: the server gives
 * it 10 s to connect and read its tools, then answers.
 */
export const MCP_CONNECT_TIMEOUT_MS = 30_000;

/**
 * How long a local server may take: its first start downloads its package (2 min on the server),
 * then Murphy reads its tools (« jusqu'à 2 min 30 »).
 */
export const MCP_LOCAL_TIMEOUT_MS = 150_000;

/**
 * The client of the MCP servers' routes (`/mcp/servers…`, #479): Réglages › Services and its
 * screens. Same rules as the API client (access code, no redirect, timeout); an error keeps the
 * server's message and its `reason`. A key and the values of variables go to the server and are
 * never read back: the server answers `hasKey` and the names of the variables only.
 */
export interface McpClient {
  /** The servers, whether local servers are installed, and the count of active tools. */
  list(): Promise<McpServersResponse>;
  /** A server and its tools, in the order of the server. */
  server(id: string): Promise<McpServerDetailResponse>;
  /** Tries the server, reads its tools, and saves it: nothing is saved when it fails. */
  add(body: McpAddServerRequest): Promise<McpServerDetailResponse>;
  /** Writes a switch of a tool: gives back the tool as stored. 409 past the cap of active tools. */
  updateTool(id: string, name: string, update: McpToolUpdateRequest): Promise<McpTool>;
  /** « J'ai lu »: the change of a tool is read, its pause lifted. */
  ack(id: string, name: string): Promise<McpTool>;
  /** Replaces the key of an online server, tried before it is kept. */
  replaceKey(id: string, body: McpKeyRequest): Promise<McpServerDetailResponse>;
  /** Changes the command or the variables of a local server: the screen reads it again after. */
  updateLocal(id: string, body: McpLocalUpdateRequest): Promise<void>;
  /**
   * Connects again at once, or starts a local server again: gives back its state. 30 s for an
   * online server, 2 min 30 for a local one, started again.
   */
  retry(id: string, kind: McpServerKind): Promise<McpServer>;
  /** Removes a server: its pending cards are cancelled, its key and variables erased. */
  remove(id: string): Promise<void>;
}

function serverPath(id: string): string {
  return `/mcp/servers/${encodeURIComponent(id)}`;
}

function toolPath(id: string, name: string): string {
  return `${serverPath(id)}/tools/${encodeURIComponent(name)}`;
}

export function createMcpClient(deps: ApiClientDeps): McpClient {
  const request = createRequester(deps);

  return {
    async list() {
      const data = await request({
        method: 'GET',
        path: '/mcp/servers',
        status: 200,
        conversationRoute: false,
      });
      return validate(mcpServersResponseSchema, data);
    },
    async server(id) {
      const data = await request({
        method: 'GET',
        path: serverPath(id),
        status: 200,
        conversationRoute: false,
      });
      return validate(mcpServerDetailResponseSchema, data);
    },
    async add(body) {
      const data = await request({
        method: 'POST',
        path: '/mcp/servers',
        body,
        status: 201,
        conversationRoute: false,
        timeoutMs: body.kind === 'local' ? MCP_LOCAL_TIMEOUT_MS : MCP_CONNECT_TIMEOUT_MS,
      });
      return validate(mcpServerDetailResponseSchema, data);
    },
    async updateTool(id, name, update) {
      const data = await request({
        method: 'PATCH',
        path: toolPath(id, name),
        body: update,
        status: 200,
        conversationRoute: false,
      });
      return validate(mcpToolSchema, data);
    },
    async ack(id, name) {
      const data = await request({
        method: 'POST',
        path: `${toolPath(id, name)}/ack`,
        status: 200,
        conversationRoute: false,
      });
      return validate(mcpToolSchema, data);
    },
    async replaceKey(id, body) {
      const data = await request({
        method: 'PUT',
        path: `${serverPath(id)}/key`,
        body,
        status: 200,
        conversationRoute: false,
        timeoutMs: MCP_CONNECT_TIMEOUT_MS,
      });
      return validate(mcpServerDetailResponseSchema, data);
    },
    async updateLocal(id, body) {
      await request({
        method: 'PATCH',
        path: `${serverPath(id)}/local`,
        body,
        status: 200,
        conversationRoute: false,
        timeoutMs: MCP_LOCAL_TIMEOUT_MS,
      });
    },
    async retry(id, kind) {
      const data = await request({
        method: 'POST',
        path: `${serverPath(id)}/retry`,
        status: 200,
        conversationRoute: false,
        timeoutMs: kind === 'local' ? MCP_LOCAL_TIMEOUT_MS : MCP_CONNECT_TIMEOUT_MS,
      });
      return validate(mcpServerSchema, data);
    },
    async remove(id) {
      await request({
        method: 'DELETE',
        path: serverPath(id),
        status: 204,
        conversationRoute: false,
      });
    },
  };
}
