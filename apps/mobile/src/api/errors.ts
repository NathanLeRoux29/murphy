import { apiErrorSchema, type ApiErrorCode } from '@murphy/shared';

export type ApiFailure =
  /** Network error, timeout, unreachable server, or a 5xx without the server's error envelope. */
  | { kind: 'offline' }
  /** 401: missing or wrong access code. */
  | { kind: 'unauthorized' }
  /** 404 on a conversation route. */
  | { kind: 'not_found' }
  /**
   * Any other error envelope sent by the server, with its French message, and its `reason` when it
   * gives one (`mcpFailureReasonSchema`, say): a fixed word, for the screen to choose where to say it.
   */
  | {
      kind: 'server';
      status: number;
      code: ApiErrorCode;
      message: string;
      reason?: string;
      /** The last line of a local MCP server that stopped as it started, as it wrote it. */
      lastLine?: string;
      /** That server's exit code, when it exited by itself. */
      exitCode?: number;
    }
  /** A response that does not match the contract (status, content type or schema). */
  | { kind: 'invalid-response' };

const MESSAGES = {
  offline: 'Murphy fait dodo : impossible de joindre le serveur.',
  unauthorized: "Code d'accès incorrect.",
  not_found: 'Conversation introuvable.',
  'invalid-response': 'Réponse illisible du serveur.',
} as const;

/**
 * What the access code is replaced with if a server message ever contains it. Best effort only:
 * exact matches are masked, nothing else. The server's messages are fixed strings anyway.
 */
const MASK = '••••';

/** The French message shown for a failure: the server's own message for `server`. */
export function failureMessage(failure: ApiFailure): string {
  return failure.kind === 'server' ? failure.message : MESSAGES[failure.kind];
}

/**
 * The only error the API client throws. It carries no request detail (URL, headers, cause),
 * so the access code can never leak through its message, `toString` or `inspect`.
 */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly failure: ApiFailure;

  constructor(failure: ApiFailure) {
    super(failureMessage(failure));
    this.failure = failure;
  }
}

/** The failure behind an error thrown by the API client; anything else counts as unreachable. */
export function failureOf(error: unknown): ApiFailure {
  return error instanceof ApiError ? error.failure : { kind: 'offline' };
}

/** The French message of an error thrown by the API client: the server's own, or the app's. */
export function messageOf(error: unknown): string {
  return failureMessage(failureOf(error));
}

/** The media type of the answer, without its parameters (`charset`…), in lower case. */
export function mediaTypeOf(response: Response): string | undefined {
  return response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
}

/** The parsed body, or `undefined` when it is not JSON (content type or syntax). */
export function parseJsonBody(response: Response, text: string): unknown {
  if (mediaTypeOf(response) !== 'application/json') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

interface FailureOptions {
  /** A 404 with the error envelope on this route means the conversation does not exist. */
  conversationRoute: boolean;
  /** The access code, masked if a server message contains it. */
  secret: string;
}

/** Turns an HTTP error answer, whose body was read as `text`, into an `ApiFailure`. */
export function failureFromResponse(
  response: Response,
  text: string,
  options: FailureOptions,
): ApiFailure {
  return failureFromErrorResponse(response.status, parseJsonBody(response, text), options);
}

/**
 * Turns an HTTP error answer into an `ApiFailure`.
 * `body` is the parsed JSON body, or `undefined` when the body is not JSON.
 */
export function failureFromErrorResponse(
  status: number,
  body: unknown,
  { conversationRoute, secret }: FailureOptions,
): ApiFailure {
  if (status === 401) return { kind: 'unauthorized' };
  const envelope = apiErrorSchema.safeParse(body);
  if (!envelope.success) return status >= 500 ? { kind: 'offline' } : { kind: 'invalid-response' };
  if (status === 404 && conversationRoute) return { kind: 'not_found' };
  const { code, message, reason, lastLine, exitCode } = envelope.data.error;
  const masked = (text: string) => (secret === '' ? text : text.replaceAll(secret, MASK));
  return {
    kind: 'server',
    status,
    code,
    message: masked(message),
    ...(reason === undefined ? {} : { reason }),
    ...(lastLine === undefined ? {} : { lastLine: masked(lastLine) }),
    ...(exitCode === undefined ? {} : { exitCode }),
  };
}
