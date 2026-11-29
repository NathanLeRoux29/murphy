import type { HealthResponse } from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';

export const healthRoutes: FastifyPluginCallback<{ model: string }> = (app, options, done) => {
  app.get('/health', (): HealthResponse => ({ status: 'ok', model: options.model }));
  done();
};
