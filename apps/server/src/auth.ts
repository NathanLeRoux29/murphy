import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { unauthorized } from './errors.js';

const BEARER = /^Bearer (.+)$/;

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/**
 * Requires `Authorization: Bearer <code>` on every route. Runs in `preParsing`
 * so the rate limit counts the request first and the body is never read.
 */
export function registerAuth(app: FastifyInstance, accessToken: string): void {
  const expected = digest(accessToken);
  app.addHook('preParsing', (request, reply, _payload, done) => {
    const code = BEARER.exec(request.headers.authorization ?? '')?.[1] ?? '';
    if (timingSafeEqual(digest(code), expected)) {
      done();
      return;
    }
    void reply.header('WWW-Authenticate', 'Bearer');
    done(unauthorized());
  });
}
