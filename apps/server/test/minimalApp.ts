import Fastify, { type FastifyInstance, type FastifyPluginCallback } from 'fastify';
import { registerAuth } from '../src/auth.js';
import { clientErrorHandler, frameworkErrorHandler, registerErrorHandler } from '../src/errors.js';
import { registerRateLimit } from '../src/rateLimit.js';

export const TOKEN = 'a-very-long-access-token';
export const AUTH = { authorization: `Bearer ${TOKEN}` };

export interface AppOptions {
  max?: number;
  bodyLimit?: number;
  maxParamLength?: number;
  token?: string;
  logLines?: string[];
}

export function fastifyOptions(options: AppOptions) {
  const lines = options.logLines;
  return {
    logger:
      lines === undefined
        ? false
        : { level: 'error', stream: { write: (line: string) => lines.push(line) } },
    frameworkErrors: frameworkErrorHandler,
    clientErrorHandler,
    ...(options.bodyLimit === undefined ? {} : { bodyLimit: options.bodyLimit }),
    ...(options.maxParamLength === undefined
      ? {}
      : { routerOptions: { maxParamLength: options.maxParamLength } }),
  } as const;
}

/** Routes used by the tests; declared in a plugin, as the app must do. */
export const routes: FastifyPluginCallback = (app, _opts, done) => {
  app.get('/ping', () => ({ ok: true }));
  app.get('/item/:id', () => ({ ok: true }));
  app.post('/echo', (request) => ({ body: request.body }));
  app.get('/boom', () => {
    throw new Error('secret internal detail');
  });
  app.post('/boom/:id', () => {
    throw new Error('post failure');
  });
  app.get('/throw-null', () => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error
    throw null;
  });
  app.get('/throw-undefined', () => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error
    throw undefined;
  });
  app.get('/reject-empty', () => Promise.reject(undefined as unknown as Error));
  for (const status of [401, 404, 429, 503]) {
    app.get(`/status-${String(status)}`, () => {
      throw Object.assign(new Error('carries a status'), { statusCode: status });
    });
  }
  done();
};

/** Minimal app wired by hand, in the mandatory order. */
export async function buildMinimalApp(options: AppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify(fastifyOptions(options));
  registerErrorHandler(app);
  await registerRateLimit(app, { max: options.max ?? 1000 });
  registerAuth(app, options.token ?? TOKEN);
  await app.register(routes);
  await app.ready();
  return app;
}
