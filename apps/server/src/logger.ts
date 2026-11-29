import type { Config } from './config.js';

interface LoggedRequest {
  method: string;
  url: string;
  id: string;
}

/**
 * Minimal logger options: the level, and a request serializer that keeps only
 * the method, the path (never the query string) and the request id.
 * Headers and bodies are never logged.
 */
export function buildLoggerOptions(config: Pick<Config, 'logLevel'>) {
  return {
    level: config.logLevel,
    serializers: {
      req: (request: LoggedRequest) => ({
        method: request.method,
        path: request.url.split('?', 1)[0],
        id: request.id,
      }),
    },
  };
}
