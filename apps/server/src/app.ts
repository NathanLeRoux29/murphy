import Fastify, { type FastifyInstance } from 'fastify';
import { MAX_TIMER_MS, type Config } from './config.js';
import { registerCore } from './core.js';
import type { Db } from './db/client.js';
import { acceptEmptyJsonBody } from './jsonBody.js';
import { clientErrorHandler, frameworkErrorHandler } from './errors.js';
import { buildLoggerOptions } from './logger.js';
import type { LlmClient } from './llm/client.js';
import { conversationRoutes } from './routes/conversations.js';
import { healthRoutes } from './routes/health.js';
import { actionRoutes } from './routes/actions.js';
import { messageRoutes } from './routes/messages.js';
import { personalityRoutes } from './routes/personality.js';
import { PendingDecisions } from './stream/decisions.js';
import { ActiveReplies, TitleGenerations } from './stream/reply.js';
import { systemTimers, type Timers } from './timers.js';
import type { ToolRegistry } from './tools/registry.js';

/** Where log lines go; satisfied by a pino destination stream. */
export interface LogStream {
  write(line: string): void;
}

export interface AppOptions {
  rateLimitMax: number;
  pingIntervalMs: number;
  titleTimeoutMs: number;
  /** On close, how long to wait for the replies and the titles to end once aborted. */
  shutdownTimeoutMs: number;
  /** How long a write tool's action waits for the owner's decision before it counts as refused. */
  decisionTimeoutMs: number;
}

export interface AppDeps {
  config: Config;
  /**
   * Owned by the caller: `buildApp` never closes it. On shutdown, run
   * `await app.close()` first, then `db.close()`.
   */
  db: Db;
  llm: LlmClient;
  /**
   * The tools the model may call in every reply. No default: the caller decides where the
   * weather comes from (Open-Meteo in production, a fake in the tests).
   */
  tools: ToolRegistry;
  options?: Partial<AppOptions>;
  loggerStream?: LogStream;
  /** The timers of the replies and of the shutdown deadline; the global ones by default. */
  timers?: Timers;
  /** Called on close when the shutdown deadline is reached before every reply has ended. */
  onShutdownDeadline?: () => void;
}

/**
 * Resolves with `true` once `work` has settled, or with `false` when `ms`
 * elapse first. Its timer never outlives it.
 */
function settlesWithin(work: Promise<unknown>, ms: number, timers: Timers): Promise<boolean> {
  return new Promise((resolve) => {
    const deadline = timers.setTimeout(() => {
      resolve(false);
    }, ms);
    void work.then(() => {
      timers.clearTimeout(deadline);
      resolve(true);
    });
  });
}

const DEFAULT_OPTIONS: AppOptions = {
  rateLimitMax: 300,
  pingIntervalMs: 15_000,
  titleTimeoutMs: 15_000,
  shutdownTimeoutMs: 5_000,
  decisionTimeoutMs: 600_000,
};

function resolveOptions(overrides: Partial<AppOptions> = {}): AppOptions {
  const options = { ...DEFAULT_OPTIONS, ...overrides };
  for (const name of Object.keys(DEFAULT_OPTIONS) as (keyof AppOptions)[]) {
    const max = name === 'rateLimitMax' ? Number.MAX_SAFE_INTEGER : MAX_TIMER_MS;
    if (!Number.isInteger(options[name]) || options[name] <= 0 || options[name] > max) {
      throw new Error(`Option ${name} must be an integer between 1 and ${String(max)}.`);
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
  acceptEmptyJsonBody(app);
  await app.register(healthRoutes, { model: deps.config.llm.model });
  const timers = deps.timers ?? systemTimers;
  const activeReplies = new ActiveReplies();
  // A reply frees its lock at `done`, before its title is generated: the titles have their own registry.
  const titles = new TitleGenerations();
  // The actions waiting for the owner: each reply waits here, the decision route answers.
  const decisions = new PendingDecisions(timers, options.decisionTimeoutMs);
  // Each reply then saves what it received, ends its own stream and frees its lock; an abandoned
  // title is not saved. Once this resolves, the caller may close the database.
  app.addHook('onClose', async () => {
    const ended = Promise.all([activeReplies.abortAll(), titles.abortAll()]);
    if (!(await settlesWithin(ended, options.shutdownTimeoutMs, timers))) {
      // A reply still generating its title counts in both.
      const pending = activeReplies.inFlight;
      app.log.warn({ pending }, 'shutdown deadline reached');
      deps.onShutdownDeadline?.();
    }
  });
  await app.register(conversationRoutes, { db: deps.db, activeReplies, titles });
  await app.register(messageRoutes, {
    db: deps.db,
    llm: deps.llm,
    activeReplies,
    titles,
    decisions,
    replySettings: {
      idleTimeoutMs: deps.config.llm.idleTimeoutMs,
      pingIntervalMs: options.pingIntervalMs,
      titleTimeoutMs: options.titleTimeoutMs,
      timers,
      tools: deps.tools.all(),
    },
  });
  await app.register(actionRoutes, { db: deps.db, decisions });
  await app.register(personalityRoutes, { db: deps.db });
  return app;
}
