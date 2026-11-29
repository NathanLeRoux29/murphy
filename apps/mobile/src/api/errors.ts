import { apiErrorSchema, type ApiErrorCode } from '@murphy/shared';

export type ApiFailure =
  /** Network error, timeout, unreachable server, or a 5xx without the server's error envelope. */
  | { kind: 'offline' }
  /** 401: missing or wrong access code. */
  | { kind: 'unauthorized' }
  /** 404 on a conversation route. */
  | { kind: 'not_found' }
  /** Any other error envelope sent by the server, with its French message. */
  | { kind: 'server'; status: number; code: ApiErrorCode; message: string }
  /** A response that does not match the contract (status, content type or schema). */
  | { kind: 'invalid-response' };

const MESSAGES = {
  offline: 'Murphy fait dodo : impossible de joindre le serveur.',
  unauthorized: "Code d'accès incorrect.",
  not_found: 'Conversation introuvable.',
  'invalid-response': 'Réponse illisible du serveur.',
} as const;

/** What the access code is replaced with if a server message ever contains it. */
const MASK = '••••';

function messageFor(failure: ApiFailure): string {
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
    super(messageFor(failure));
    this.failure = failure;
  }
}

/**
 * Turns an HTTP error answer into an `ApiFailure`.
 * `body` is the parsed JSON body, or `undefined` when the body is not JSON.
 */
export function failureFromErrorResponse(
  status: number,
  body: unknown,
  { conversationRoute, secret }: { conversationRoute: boolean; secret: string },
): ApiFailure {
  if (status === 401) return { kind: 'unauthorized' };
  const envelope = apiErrorSchema.safeParse(body);
  if (!envelope.success) return status >= 500 ? { kind: 'offline' } : { kind: 'invalid-response' };
  if (status === 404 && conversationRoute) return { kind: 'not_found' };
  const { code, message } = envelope.data.error;
  return {
    kind: 'server',
    status,
    code,
    message: secret === '' ? message : message.replaceAll(secret, MASK),
  };
}
