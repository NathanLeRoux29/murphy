import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import { rateLimited } from './errors.js';

/**
 * Limits requests per IP address, per minute. Must be awaited before any route
 * is declared, and routes must live in plugins registered afterwards.
 */
export async function registerRateLimit(
  app: FastifyInstance,
  options: { max: number },
): Promise<void> {
  await app.register(rateLimit, {
    max: options.max,
    timeWindow: '1 minute',
    errorResponseBuilder: () => rateLimited(),
  });
  // Unknown routes are served by Fastify's not-found handler, which the plugin's
  // onRoute hook does not cover. Limit them here, in onRequest, so they count
  // before the access code check (preParsing).
  const limitUnknownRoute = app.rateLimit();
  app.addHook('onRequest', async (request, reply) => {
    if (request.is404) await limitUnknownRoute.call(app, request, reply);
  });
}
