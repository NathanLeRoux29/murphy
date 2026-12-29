import {
  activityStateSchema,
  conversationListResponseSchema,
  conversationSchema,
  displayTextSchema,
  DOCUMENT_NAME_HEADER,
  documentSchema,
  healthResponseSchema,
  listToolResultSchema,
  mailCardResultSchema,
  MAX_TOOL_CALLS_PER_REPLY,
  messageSchema,
  personalityResponseSchema,
  photoSchema,
  reminderToolResultSchema,
  timerToolResultSchema,
  toolNameSchema,
  type Conversation,
  type DocumentFile,
  type HealthResponse,
  type PersonalityResponse,
  type Photo,
} from '@murphy/shared';
import { z } from 'zod';

import { ApiError, failureFromResponse, parseJsonBody } from './errors';
import { systemTimers } from './timers';

export interface Settings {
  serverUrl: string;
  accessToken: string;
}

export interface Timers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/**
 * A tool step of a message, read more loosely than the shared schema (`activityEntrySchema`): a
 * server newer than the app may send a state it does not know, read as `done`, and a tool name
 * the app cannot read is left out, the step kept. The card of an action on the lists (`list`,
 * #277) is kept, so a conversation read again shows it as the live reply did; one the app cannot
 * read is left out, the bubble kept. The cards of a reminder and of a timer (`reminder`, `timer`,
 * #283) are read the same way, and the card of the mails Murphy shows (`mail`, #441).
 */
const activityStepSchema = z
  .object({
    tool: z.unknown().optional(),
    label: displayTextSchema,
    state: activityStateSchema.catch('done'),
    list: listToolResultSchema.optional().catch(undefined),
    reminder: reminderToolResultSchema.optional().catch(undefined),
    timer: timerToolResultSchema.optional().catch(undefined),
    mail: mailCardResultSchema.optional().catch(undefined),
  })
  .transform(({ tool, label, state, list, reminder, timer, mail }) => {
    const name = toolNameSchema.safeParse(tool);
    return {
      ...(name.success && { tool: name.data }),
      label,
      state,
      ...(list !== undefined && { list }),
      ...(reminder !== undefined && { reminder }),
      ...(timer !== undefined && { timer }),
      ...(mail !== undefined && { mail }),
    };
  });

/**
 * The tool steps of a message: a list it cannot read is dropped with its message kept, so the
 * conversation stays readable. A longer one than the server's cap (`MAX_TOOL_CALLS_PER_REPLY`, also
 * the most steps the app keeps for one reply, streamed or read) keeps its first steps, as the live
 * reply did: a faulty server cannot make a cell grow without end. Cut before it is read, as the
 * server does: a step beyond the cap never makes the list unreadable.
 */
const activitySchema = z
  .preprocess(
    (value) => (Array.isArray(value) ? value.slice(0, MAX_TOOL_CALLS_PER_REPLY) : value),
    z.array(activityStepSchema),
  )
  .optional()
  .catch(undefined);

/**
 * The photos of a message, read like its tool steps: a list the app cannot read is dropped with
 * its message kept, so the conversation stays readable.
 */
const photosSchema = messageSchema.shape.photos.catch(undefined);

/** The documents of a message, read like its photos. */
const documentsSchema = messageSchema.shape.documents.catch(undefined);

const serverMessageSchema = messageSchema.extend({
  activity: activitySchema,
  photos: photosSchema,
  documents: documentsSchema,
});
const serverMessageListSchema = z.object({ messages: z.array(serverMessageSchema) });

/** A message as the app reads it from the server. */
export type ServerMessage = z.infer<typeof serverMessageSchema>;

export interface ApiClient {
  health(): Promise<HealthResponse>;
  listConversations(): Promise<Conversation[]>;
  createConversation(): Promise<Conversation>;
  renameConversation(id: string, title: string): Promise<Conversation>;
  deleteConversation(id: string): Promise<void>;
  listMessages(id: string): Promise<ServerMessage[]>;
  /**
   * Stops the reply in progress of the conversation (#526): leaving it, or losing the network, no
   * longer does. Without a reply in progress, nothing changes.
   */
  stopReply(id: string): Promise<void>;
  getPersonality(): Promise<PersonalityResponse>;
  putPersonality(text: string): Promise<PersonalityResponse>;
  /**
   * Sends a photo, a JPEG prepared on the phone (`POST /photos`): the server keeps it an hour,
   * until a message carries it. `signal` aborts it, as a failure `offline`.
   */
  uploadPhoto(jpeg: Uint8Array<ArrayBuffer>, signal?: AbortSignal): Promise<Photo>;
  /**
   * Sends a document as is, with its name (`POST /documents`): the server recognizes its type,
   * reads it, and keeps it an hour, until a message carries it. `signal` aborts it, as a failure
   * `offline`.
   */
  uploadDocument(
    bytes: Uint8Array<ArrayBuffer>,
    name: string,
    signal?: AbortSignal,
  ): Promise<DocumentFile>;
}

export interface ApiClientDeps {
  getSettings: () => Settings;
  fetch: typeof fetch;
  /** 15 000 ms by default. A request that takes longer is aborted and fails as `offline`. */
  timeoutMs?: number;
  timers?: Timers;
}

const DEFAULT_TIMEOUT_MS = 15_000;

/** A photo weighs up to 2 MiB: its upload gets more time than the other requests. */
export const PHOTO_UPLOAD_TIMEOUT_MS = 60_000;

/**
 * A document weighs up to 20 MiB, and the server reads it before it answers (60 s at most, its
 * wait included): its upload gets more time still.
 */
const DOCUMENT_UPLOAD_TIMEOUT_MS = 120_000;

/** A route of the server's contract, with what its answer must be. */
interface Endpoint extends Route {
  /** The only success status the contract allows for this route. */
  status: number;
  /** A 404 with the error envelope on this route means the conversation does not exist. */
  conversationRoute: boolean;
  /** Longer than the client's own delay, for a heavy body. */
  timeoutMs?: number;
  /** Aborts the request from outside, as a failure `offline`. */
  signal?: AbortSignal;
}

/** What a request to the server needs, for the API client and the stream client alike. */
export interface Route {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Appended to the server address as is: `new URL(path, base)` would drop the base's path. */
  path: string;
  /** Sent as JSON when present. */
  body?: unknown;
  /** Sent as is, with its media type, when present: a photo. */
  bytes?: { data: Uint8Array<ArrayBuffer>; type: string };
  /** More headers (`clientHeaders`): they never replace the access code nor the body's type. */
  headers?: Readonly<Record<string, string>>;
}

/** The headers `buildRequest` sets itself, whatever the route asks. */
const RESERVED_HEADERS = new Set(['authorization', 'content-type']);

/**
 * Builds every request sent to the server, so that its rules live in one place: the access code
 * in the `Authorization` header only, no redirect, the URL built by concatenation.
 */
export function buildRequest(
  settings: Settings,
  route: Route,
  signal: AbortSignal,
): { url: string; init: RequestInit } {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(route.headers ?? {})) {
    if (!RESERVED_HEADERS.has(name.toLowerCase())) headers[name] = value;
  }
  headers['authorization'] = `Bearer ${settings.accessToken}`;
  const init: RequestInit = {
    method: route.method,
    headers,
    signal,
    // A redirect could send the access code or the data to another server: it fails as `offline`.
    redirect: 'error',
  };
  if (route.bytes !== undefined) {
    headers['content-type'] = route.bytes.type;
    init.body = route.bytes.data;
  } else if (route.body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(route.body);
  }
  return { url: settings.serverUrl + route.path, init };
}

interface Schema<T> {
  safeParse(data: unknown): { success: true; data: T } | { success: false };
}

/** `/conversations/:id`, with the id encoded: it is appended to the server address as is. */
export function conversationPath(id: string): string {
  return `/conversations/${encodeURIComponent(id)}`;
}

/** The data, read by `schema`; anything it cannot read fails as `invalid-response`. */
export function validate<T>(schema: Schema<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) throw new ApiError({ kind: 'invalid-response' });
  return result.data;
}

/**
 * Sends a request to an endpoint and gives the parsed JSON body of a success (`undefined` for a
 * 204); throws an `ApiError` otherwise. Shared by the API client and the memory client.
 */
export type Requester = (endpoint: Endpoint) => Promise<unknown>;

/** A route whose answer is not JSON: several statuses may succeed (a `304`, say). */
interface RawEndpoint extends Omit<Endpoint, 'status'> {
  statuses: readonly number[];
  /** The body of a success read as bytes (a photo), not as text: `text` is then empty. */
  binary?: boolean;
}

/**
 * What a request answered with one of the statuses it allows: the response, its body as text, or
 * as bytes for a route read as such.
 */
interface RawAnswer {
  response: Response;
  text: string;
  bytes?: Uint8Array;
}

/**
 * Sends a request and gives the response and its body as text when its status is one the route
 * allows; throws an `ApiError` otherwise, as `createRequester` does. For the answers that are not
 * JSON: the drawings of the catalog.
 */
export type RawRequester = (endpoint: RawEndpoint) => Promise<RawAnswer>;

export function createRequester(deps: ApiClientDeps): Requester {
  const send = createRawRequester(deps);

  return async function request({ status, ...route }) {
    const { response, text } = await send({ ...route, statuses: [status] });
    if (response.status === 204) return undefined;
    const data = parseJsonBody(response, text);
    if (data === undefined) throw new ApiError({ kind: 'invalid-response' });
    return data;
  };
}

export function createRawRequester(deps: ApiClientDeps): RawRequester {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timers = deps.timers ?? systemTimers;

  return async function send(endpoint) {
    let settings: Settings;
    try {
      settings = deps.getSettings();
    } catch {
      // Unreadable settings: the server cannot be reached. The original error is dropped too.
      throw new ApiError({ kind: 'offline' });
    }
    const { signal } = endpoint;
    if (signal?.aborted === true) throw new ApiError({ kind: 'offline' });
    const controller = new AbortController();
    const { url, init } = buildRequest(settings, endpoint, controller.signal);
    const abort = () => {
      controller.abort();
    };
    signal?.addEventListener('abort', abort);

    const timer = timers.setTimeout(abort, endpoint.timeoutMs ?? timeoutMs);
    let response: Response;
    let text = '';
    let bytes: Uint8Array | undefined;
    try {
      // The timeout covers the body too: an abort during `text()` rejects it.
      response = await deps.fetch(url, init);
      // A failure keeps its text: the server's envelope says why.
      if (endpoint.binary === true && endpoint.statuses.includes(response.status)) {
        bytes = new Uint8Array(await response.arrayBuffer());
      } else text = await response.text();
    } catch {
      // Network failure, refused redirect or timeout. The original error is dropped: no detail leaks.
      throw new ApiError({ kind: 'offline' });
    } finally {
      timers.clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }

    if (!endpoint.statuses.includes(response.status)) {
      throw new ApiError(
        failureFromResponse(response, text, {
          conversationRoute: endpoint.conversationRoute,
          secret: settings.accessToken,
        }),
      );
    }
    return bytes === undefined ? { response, text } : { response, text, bytes };
  };
}

export function createApiClient(deps: ApiClientDeps): ApiClient {
  const request = createRequester(deps);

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
      return validate(serverMessageListSchema, data).messages;
    },
    async stopReply(id) {
      await request({
        method: 'POST',
        path: `${conversationPath(id)}/stop`,
        status: 204,
        conversationRoute: true,
      });
    },
    async getPersonality() {
      const data = await request({
        method: 'GET',
        path: '/personality',
        status: 200,
        conversationRoute: false,
      });
      return validate(personalityResponseSchema, data);
    },
    async putPersonality(text) {
      const data = await request({
        method: 'PUT',
        path: '/personality',
        body: { text },
        status: 200,
        conversationRoute: false,
      });
      return validate(personalityResponseSchema, data);
    },
    async uploadPhoto(jpeg, signal) {
      const data = await request({
        method: 'POST',
        path: '/photos',
        bytes: { data: jpeg, type: 'image/jpeg' },
        status: 201,
        conversationRoute: false,
        timeoutMs: PHOTO_UPLOAD_TIMEOUT_MS,
        ...(signal !== undefined && { signal }),
      });
      return validate(photoSchema, data);
    },
    async uploadDocument(bytes, name, signal) {
      const data = await request({
        method: 'POST',
        path: '/documents',
        bytes: { data: bytes, type: 'application/octet-stream' },
        headers: { [DOCUMENT_NAME_HEADER]: encodeURIComponent(name) },
        status: 201,
        conversationRoute: false,
        timeoutMs: DOCUMENT_UPLOAD_TIMEOUT_MS,
        ...(signal !== undefined && { signal }),
      });
      return validate(documentSchema, data);
    },
  };
}
