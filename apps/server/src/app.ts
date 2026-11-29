import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from './config.js';
import { registerCore } from './core.js';
import type { Db } from './db/client.js';
import { clientErrorHandler, frameworkErrorHandler } from './errors.js';
import { buildLoggerOptions } from './logger.js';
import { conversationRoutes } from './routes/conversations.js';
import { healthRoutes } from './routes/health.js';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}
type LlmChunk = { type: 'text'; text: string } | { type: 'activity' };

/**
 * Structural type of the model client. To be replaced by the `LlmClient`
 * import from `./llm/client` once that file exists.
 */
export interface LlmClientDep {
  streamChat(input: { messages: ChatMessage[]; signal: AbortSignal }): AsyncIterable<LlmChunk>;
  complete(input: { instructions: string; prompt: string; signal: AbortSignal }): Promise<string>;
}

/** Where log lines go; satisfied by a pino destination stream. */
export interface LogStream {
  write(line: string): void;
}

export interface AppOptions {
  rateLimitMax: number;
  pingIntervalMs: number;
  titleTimeoutMs: number;
}

export interface AppDeps {
  config: Config;
  db: Db;
  llm: LlmClientDep;
  options?: Partial<AppOptions>;
  loggerStream?: LogStream;
}

const DEFAULT_OPTIONS: AppOptions = {
  rateLimitMax: 300,
  pingIntervalMs: 15_000,
  titleTimeoutMs: 15_000,
};

function resolveOptions(overrides: Partial<AppOptions> = {}): AppOptions {
  const options = { ...DEFAULT_OPTIONS, ...overrides };
  for (const name of Object.keys(DEFAULT_OPTIONS) as (keyof AppOptions)[]) {
    if (!Number.isInteger(options[name]) || options[name] <= 0) {
      throw new Error(`Option ${name} must be a positive integer.`);
    }
  }
  return options;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const options = resolveOptions(deps.options);
  const loggerOptions = buildLoggerOptions(deps.config);
  const app = Fastify({
    logger:
      deps.loggerStream === undefined
        ? loggerOptions
        : { ...loggerOptions, stream: deps.loggerStream },
    trustProxy: false,
    forceCloseConnections: true,
    frameworkErrors: frameworkErrorHandler,
    clientErrorHandler,
  });
  await registerCore(app, {
    rateLimitMax: options.rateLimitMax,
    accessToken: deps.config.accessToken,
  });
  await app.register(healthRoutes, { model: deps.config.llm.model });
  await app.register(conversationRoutes, { db: deps.db });
  return app;
}
