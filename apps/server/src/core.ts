import { registerAuth } from './auth.js';
import { registerErrorHandler } from './errors.js';
import { registerRateLimit } from './rateLimit.js';
import type { FastifyInstance } from 'fastify';

/**
 * Registers the error handler, the rate limit, then the authentication, in the
 * only order that works. Declare routes afterwards, inside plugins.
 */
export async function registerCore(
  app: FastifyInstance,
  options: { rateLimitMax: number; accessToken: string },
): Promise<void> {
  registerErrorHandler(app);
  await registerRateLimit(app, { max: options.rateLimitMax });
  registerAuth(app, options.accessToken);
}
