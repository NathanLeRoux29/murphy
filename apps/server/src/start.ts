import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { buildApp, type LogStream } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { createDb } from './db/client.js';
import { createLlmClient } from './llm/client.js';

// Right from `src/start.ts` as from the bundled `dist/server.js`.
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../drizzle', import.meta.url));

export interface RunningServer {
  /** The port listened on: the one the system chose when `PORT` is 0. */
  port: number;
  /** Closes the app, which aborts the replies and waits for them, then the database. */
  stop(): Promise<void>;
}

export interface StartOptions {
  /** Where the log goes; standard output by default. */
  loggerStream?: LogStream;
}

/**
 * Loads the config from `env`, opens the database, then starts listening. Throws
 * a `ConfigError` before touching anything when the config is invalid; on any
 * later failure, what was opened is closed again.
 */
export async function startServer(
  env: NodeJS.ProcessEnv,
  options: StartOptions = {},
): Promise<RunningServer> {
  const config = loadConfig(env);
  const db = createDb(config.dbPath, { migrationsFolder: MIGRATIONS_FOLDER });
  let app: FastifyInstance | undefined;
  try {
    app = await buildApp({
      config,
      db,
      llm: createLlmClient(config.llm),
      ...(options.loggerStream === undefined ? {} : { loggerStream: options.loggerStream }),
    });
    await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    await app?.close();
    db.close();
    throw error;
  }
  const { port } = app.server.address() as AddressInfo;
  app.log.info({ port }, 'server ready');
  const running = app;
  return {
    port,
    stop: async () => {
      await running.close();
      db.close();
    },
  };
}

/** What to print when the server cannot start. Never a value from the config. */
export function startupFailureMessage(error: unknown): string {
  if (error instanceof ConfigError) return error.message;
  const detail = error instanceof Error ? error.message : 'erreur inconnue';
  return `Démarrage impossible : ${detail}`;
}

/**
 * The handler of SIGINT and SIGTERM: the first signal stops the server, then
 * exits with 0 (1 if stopping fails); a second one exits at once with 1.
 */
export function shutdownOnSignal(
  server: Pick<RunningServer, 'stop'>,
  exit: (code: number) => void,
): () => void {
  let stopping = false;
  return () => {
    if (stopping) {
      exit(1);
      return;
    }
    stopping = true;
    server.stop().then(
      () => {
        exit(0);
      },
      () => {
        exit(1);
      },
    );
  };
}
