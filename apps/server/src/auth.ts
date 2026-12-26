import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { unauthorized } from './errors.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * The route is answered without the access code. Only `GET /google/callback`, where the
     * browser comes back from Google's consent page and has no code to give: the `state` of the
     * attempt protects it. Never on another route.
     */
    withoutAccessCode?: true;
  }
}

// Scheme in any case, exactly one space, then a printable ASCII token.
const BEARER = /^bearer ([\x21-\x7e]+)$/i;

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/**
 * Requires `Authorization: Bearer <code>` on every route, but those declared
 * `withoutAccessCode` (an unknown path never is). Runs in `preParsing`
 * so the rate limit counts the request first and the body is never read.
 * Needs `registerRateLimit` first: auth without a limiter allows brute force.
 */
export function registerAuth(app: FastifyInstance, accessToken: string): void {
  if (!app.hasDecorator('rateLimit')) {
    throw new Error(
      'registerAuth requires registerRateLimit to be awaited first (rateLimit decorator missing).',
    );
  }
  const expected = digest(accessToken);
  app.addHook('preParsing', (request, reply, _payload, done) => {
    if (!request.is404 && request.routeOptions.config.withoutAccessCode === true) {
      done();
      return;
    }
    const code = BEARER.exec(request.headers.authorization ?? '')?.[1];
    if (code !== undefined && timingSafeEqual(digest(code), expected)) {
      done();
      return;
    }
    void reply.header('WWW-Authenticate', 'Bearer');
    done(unauthorized());
  });
}
