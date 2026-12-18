import type { HealthResponse } from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';

export const healthRoutes: FastifyPluginCallback<{ model: string; version: string }> = (
  app,
  options,
  done,
) => {
  // The container healthcheck calls it every 30 s: no request lines below `warn`.
  app.get('/health', { logLevel: 'warn' }, (): HealthResponse => ({
    status: 'ok',
    model: options.model,
    version: options.version,
  }));
  done();
};
