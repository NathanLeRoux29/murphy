import type { ApiErrorCode } from '@murphy/shared';
import type { FastifyError, FastifyInstance } from 'fastify';

export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

const RATE_LIMITED_MESSAGE = 'Trop de requêtes. Réessaie dans un instant.';
const INVALID_REQUEST_MESSAGE = 'Requête invalide.';
const NOT_FOUND_MESSAGE = 'Route introuvable.';
const INTERNAL_MESSAGE = 'Erreur interne du serveur.';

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

/** Turns every error into `{ error: { code, message } }` (see `apiErrorSchema`). */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler<FastifyError>((error, request, reply) => {
    if (error instanceof AppError) {
      return reply
        .code(error.statusCode)
        .send({ error: { code: error.code, message: error.message } });
    }
    const status = error.statusCode;
    if (status === 429) {
      return reply
        .code(429)
        .send({ error: { code: 'rate_limited', message: RATE_LIMITED_MESSAGE } });
    }
    if (status !== undefined && status >= 400 && status < 500) {
      return reply
        .code(status)
        .send({ error: { code: 'invalid_request', message: INVALID_REQUEST_MESSAGE } });
    }
    request.log.error(error);
    return reply.code(500).send({ error: { code: 'internal', message: INTERNAL_MESSAGE } });
  });
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: { code: 'not_found', message: NOT_FOUND_MESSAGE } }),
  );
}
