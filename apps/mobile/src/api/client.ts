import {
  conversationListResponseSchema,
  conversationSchema,
  healthResponseSchema,
  messageListResponseSchema,
  type Conversation,
  type HealthResponse,
  type Message,
} from '@murphy/shared';

import { ApiError, failureFromErrorResponse } from './errors';

export interface Settings {
  serverUrl: string;
  accessToken: string;
}

export interface Timers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ApiClient {
  health(): Promise<HealthResponse>;
  listConversations(): Promise<Conversation[]>;
  createConversation(): Promise<Conversation>;
  renameConversation(id: string, title: string): Promise<Conversation>;
  deleteConversation(id: string): Promise<void>;
  listMessages(id: string): Promise<Message[]>;
}

export interface ApiClientDeps {
  getSettings: () => Settings;
  fetch: typeof fetch;
  /** 15 000 ms by default. A request that takes longer is aborted and fails as `offline`. */
  timeoutMs?: number;
  timers?: Timers;
}

const DEFAULT_TIMEOUT_MS = 15_000;

const systemTimers: Timers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

interface Endpoint {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** Appended to the server address as is: `new URL(path, base)` would drop the base's path. */
  path: string;
  body?: unknown;
  /** The only success status the contract allows for this route. */
  status: number;
  /** A 404 with the error envelope on this route means the conversation does not exist. */
  conversationRoute: boolean;
}

interface Schema<T> {
  safeParse(data: unknown): { success: true; data: T } | { success: false };
}

function conversationPath(id: string): string {
  return `/conversations/${encodeURIComponent(id)}`;
}

function isJson(response: Response): boolean {
  const mediaType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
}

/** The parsed body, or `undefined` when it is not JSON (content type or syntax). */
function parseJson(response: Response, text: string): unknown {
  if (!isJson(response)) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function validate<T>(schema: Schema<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) throw new ApiError({ kind: 'invalid-response' });
  return result.data;
}

export function createApiClient(deps: ApiClientDeps): ApiClient {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timers = deps.timers ?? systemTimers;

  /** Sends the request and returns the parsed JSON body of a success (`undefined` for a 204). */
  async function request(endpoint: Endpoint): Promise<unknown> {
    const { serverUrl, accessToken } = deps.getSettings();
    const controller = new AbortController();
    const headers: Record<string, string> = { authorization: `Bearer ${accessToken}` };
    const init: RequestInit = { method: endpoint.method, headers, signal: controller.signal };
    if (endpoint.body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(endpoint.body);
    }

    const timer = timers.setTimeout(() => {
      controller.abort();
    }, timeoutMs);
    let response: Response;
    let text: string;
    try {
      // The timeout covers the body too: an abort during `text()` rejects it.
      response = await deps.fetch(serverUrl + endpoint.path, init);
      text = await response.text();
    } catch {
      // Network failure or timeout. The original error is dropped on purpose: no detail leaks.
      throw new ApiError({ kind: 'offline' });
    } finally {
      timers.clearTimeout(timer);
    }

    if (response.status !== endpoint.status) {
      throw new ApiError(
        failureFromErrorResponse(response.status, parseJson(response, text), {
          conversationRoute: endpoint.conversationRoute,
          secret: accessToken,
        }),
      );
    }
    if (response.status === 204) return undefined;
    const data = parseJson(response, text);
    if (data === undefined) throw new ApiError({ kind: 'invalid-response' });
    return data;
  }

  return {
    async health() {
      const data = await request({
        method: 'GET',
        path: '/health',
        status: 200,
        conversationRoute: false,
      });
      return validate(healthResponseSchema, data);
    },
    async listConversations() {
      const data = await request({
        method: 'GET',
        path: '/conversations',
        status: 200,
        conversationRoute: false,
      });
      return validate(conversationListResponseSchema, data).conversations;
    },
    async createConversation() {
      const data = await request({
        method: 'POST',
        path: '/conversations',
        status: 201,
        conversationRoute: false,
      });
      return validate(conversationSchema, data);
    },
    async renameConversation(id, title) {
      const data = await request({
        method: 'PATCH',
        path: conversationPath(id),
        body: { title },
        status: 200,
        conversationRoute: true,
      });
      return validate(conversationSchema, data);
    },
    async deleteConversation(id) {
      await request({
        method: 'DELETE',
        path: conversationPath(id),
        status: 204,
        conversationRoute: true,
      });
    },
    async listMessages(id) {
      const data = await request({
        method: 'GET',
        path: `${conversationPath(id)}/messages`,
        status: 200,
        conversationRoute: true,
      });
      return validate(messageListResponseSchema, data).messages;
    },
  };
}
