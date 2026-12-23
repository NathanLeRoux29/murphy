import type { Socket } from 'node:net';
import type { ApiErrorCode } from '@murphy/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/** How a local MCP server stopped: its last line, its exit code; either may be missing. */
interface ServerStop {
  lastLine?: string | undefined;
  exitCode?: number | undefined;
}

export class AppError extends Error {
  /**
   * `reason`: why, more precisely than `code`, for the app to choose its text (a fixed word,
   * `mcpFailureReasonSchema` say); absent from most errors. `stop`: the last line and the exit
   * code of a local MCP server that stopped as it started (`crashed`), for the app alone.
   */
  constructor(
    readonly statusCode: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly reason?: string,
    readonly stop?: ServerStop,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

const INVALID_REQUEST_MESSAGE = 'Requête invalide.';
const NOT_FOUND_MESSAGE = 'Route introuvable.';
export const INTERNAL_MESSAGE = 'Erreur interne du serveur.';
const FASTIFY_ERROR_PREFIX = 'FST_ERR_';

export function invalidRequest(message: string): AppError {
  return new AppError(400, 'invalid_request', message);
}

export function unauthorized(): AppError {
  return new AppError(401, 'unauthorized', "Code d'accès incorrect.");
}

export function notFound(message: string): AppError {
  return new AppError(404, 'not_found', message);
}

export function conflict(message: string): AppError {
  return new AppError(409, 'conflict', message);
}

export function rateLimited(): AppError {
  return new AppError(429, 'rate_limited', 'Trop de requêtes. Réessaie dans un instant.');
}

/** A service the server had to read, and that did not answer: the app may retry at once. */
export function unavailable(message: string): AppError {
  return new AppError(503, 'unavailable', message);
}

/** The status of an error raised by Fastify itself (invalid JSON, 413, 415...), if 4xx. */
function fastifyClientErrorStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { code, statusCode } = error as { code?: unknown; statusCode?: unknown };
  if (typeof code !== 'string' || !code.startsWith(FASTIFY_ERROR_PREFIX)) return undefined;
  return typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500
    ? statusCode
    : undefined;
}

function envelope(
  code: ApiErrorCode,
  message: string,
  reason?: string,
  stop: ServerStop = {},
): {
  error: {
    code: ApiErrorCode;
    message: string;
    reason?: string;
    lastLine?: string;
    exitCode?: number;
  };
} {
  return {
    error: {
      code,
      message,
      ...(reason === undefined ? {} : { reason }),
      ...(stop.lastLine === undefined ? {} : { lastLine: stop.lastLine }),
      ...(stop.exitCode === undefined ? {} : { exitCode: stop.exitCode }),
    },
  };
}

/**
 * Turns every error, whatever was thrown, into `{ error: { code, message } }`
 * (see `apiErrorSchema`). Only `AppError` and Fastify's own 4xx errors keep
 * their status; the rest is a logged 500.
 */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error: unknown, request, reply) => {
    if (error instanceof AppError) {
      return reply
        .code(error.statusCode)
        .send(envelope(error.code, error.message, error.reason, error.stop));
    }
    const status = fastifyClientErrorStatus(error);
    if (status !== undefined) {
      return reply.code(status).send(envelope('invalid_request', INVALID_REQUEST_MESSAGE));
    }
    // Always with a fixed message: without one, pino copies `err.message` into `msg`,
    // past the error serializer.
    request.log.error(
      { err: error, method: request.method, route: request.routeOptions.url },
      'request failed',
    );
    return reply.code(500).send(envelope('internal', INTERNAL_MESSAGE));
  });
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send(envelope('not_found', NOT_FOUND_MESSAGE)),
  );
}

/**
 * For `Fastify({ frameworkErrors })`: malformed URLs and over-long parameters.
 * Never echoes the path.
 */
export function frameworkErrorHandler(
  _error: unknown,
  _request: FastifyRequest,
  reply: FastifyReply,
): void {
  void reply.code(400).send(envelope('invalid_request', INVALID_REQUEST_MESSAGE));
}

const CLIENT_ERROR_STATUS: Record<string, [number, string]> = {
  HPE_HEADER_OVERFLOW: [431, 'Request Header Fields Too Large'],
  ERR_HTTP_REQUEST_TIMEOUT: [408, 'Request Timeout'],
};

/**
 * For `Fastify({ clientErrorHandler })`: Node-level errors (garbage request,
 * oversized headers) get the minimal envelope instead of Node's default body.
 */
export function clientErrorHandler(error: Error, socket: Socket): void {
  const code = (error as { code?: unknown }).code;
  if (code === 'ECONNRESET' || !socket.writable) {
    socket.destroy();
    return;
  }
  const [status, reason] = (typeof code === 'string' ? CLIENT_ERROR_STATUS[code] : undefined) ?? [
    400,
    'Bad Request',
  ];
  const body = JSON.stringify(envelope('invalid_request', INVALID_REQUEST_MESSAGE));
  socket.write(
    `HTTP/1.1 ${String(status)} ${reason}\r\ncontent-type: application/json\r\ncontent-length: ${String(Buffer.byteLength(body))}\r\nconnection: close\r\n\r\n${body}`,
  );
  socket.destroy();
}
