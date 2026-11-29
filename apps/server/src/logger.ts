import { AISDKError } from 'ai';
import type { FastifyLoggerOptions } from 'fastify';
import type { Config } from './config.js';
import { LlmError } from './llm/client.js';

/** A Fastify request, or anything else logged by mistake under `req`. */
interface LoggedRequest {
  method?: unknown;
  url?: unknown;
  id?: unknown;
}

const NON_PATH_TARGET = '<non-path target>';
// An absolute-form target ("http://user:pass@host/path") or a network-path one ("//host/path").
const SCHEME_AND_AUTHORITY = /^(?:[a-z][a-z\d+.-]*:)?\/\/[^/]*/i;

/**
 * The path of a request target, without its query string and fragment, nor the
 * scheme and authority of an absolute-form target, which may carry credentials.
 * Anything else than a path is never logged.
 */
function loggedPath(url: string): string {
  const end = url.search(/[?#]/);
  const target = end === -1 ? url : url.slice(0, end);
  const authority = SCHEME_AND_AUTHORITY.exec(target)?.[0];
  const path = authority === undefined ? target : target.slice(authority.length) || '/';
  return path.startsWith('/') ? path : NON_PATH_TARGET;
}

type LoggedError =
  | { type: string; message: string; stack: string | undefined }
  | { kind: LlmError['kind']; status?: number }
  | { type: string };

/**
 * Fastify's type demands `type`, `message` and `stack` from the error
 * serializer; pino logs whatever object it returns.
 */
type FastifyErrorSerializer = NonNullable<NonNullable<FastifyLoggerOptions['serializers']>['err']>;

/**
 * Never copies the enumerable properties of an error, unlike pino's default:
 * the errors of the AI SDK carry the model URL, the request and the response.
 */
function serializeError(error: unknown): LoggedError {
  if (error instanceof LlmError) {
    return error.status === undefined
      ? { kind: error.kind }
      : { kind: error.kind, status: error.status };
  }
  // Even their message and stack can hold the model's host and port.
  if (AISDKError.isInstance(error)) return { type: error.name };
  if (!(error instanceof Error)) return { type: typeof error };
  return { type: error.name, message: error.message, stack: error.stack };
}

/** Fallback only: the rule is never to pass these objects to the logger. */
const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'headers.authorization',
  'headers.cookie',
  'config.accessToken',
  'config.llm.apiKey',
  'accessToken',
  'apiKey',
];

/**
 * The logger options: the level, a request serializer that keeps only the
 * method, the path and the request id (never a header nor a body), an error
 * serializer that never copies an error's properties, and a fallback mask on
 * the secrets.
 */
export function buildLoggerOptions(config: Pick<Config, 'logLevel'>) {
  return {
    level: config.logLevel,
    serializers: {
      req: (request: LoggedRequest) => ({
        ...(typeof request.method === 'string' ? { method: request.method } : {}),
        path: typeof request.url === 'string' ? loggedPath(request.url) : NON_PATH_TARGET,
        ...(typeof request.id === 'string' ? { id: request.id } : {}),
      }),
      err: serializeError as unknown as FastifyErrorSerializer,
    },
    redact: { paths: REDACTED_PATHS, censor: '[masqué]' },
  };
}
