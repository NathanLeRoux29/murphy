import type { FastifyInstance } from 'fastify';

/**
 * Accepts an empty body when the client declares a JSON content type (Fastify
 * answers 400 by default). Other bodies keep Fastify's own parser, so invalid
 * and poisoned (`__proto__`, `constructor.prototype`) JSON still give a 400.
 * Call it before declaring routes: plugins registered afterwards inherit it.
 */
export function acceptEmptyJsonBody(app: FastifyInstance): void {
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    if (body === '') {
      done(null, undefined);
      return;
    }
    void parseJson(request, body as string, done);
  });
}
