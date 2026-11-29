import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { onTestFinished } from 'vitest';
import { buildApp, type AppOptions, type LogStream } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { createDb, type CreateDbOptions, type Db } from '../src/db/client.js';
import type { LlmClient } from '../src/llm/client.js';

export const TEST_TOKEN = 'a-very-long-access-token';
export const MODEL = 'test-model';

const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));

export interface TestAppOverrides {
  options?: Partial<AppOptions>;
  llm?: LlmClient;
  loggerStream?: LogStream;
  logLevel?: Config['logLevel'];
  dbOptions?: Partial<CreateDbOptions>;
  /** Environment variables merged into the test config before `loadConfig`. */
  env?: Record<string, string>;
}

export interface TestApp {
  app: FastifyInstance;
  db: Db;
  authHeaders: { authorization: string };
}

/** A fake model that streams nothing and answers with an empty string. */
function stubLlm(): LlmClient {
  return {
    // eslint-disable-next-line @typescript-eslint/require-await, require-yield
    async *streamChat() {
      return;
    },
    complete: () => Promise.resolve(''),
  };
}

/** Builds the real app on an in-memory database; closed automatically after each test. */
export async function buildTestApp(overrides: TestAppOverrides = {}): Promise<TestApp> {
  const config = loadConfig({
    LLM_BASE_URL: 'http://llm.test/v1',
    LLM_API_KEY: 'test-api-key',
    LLM_MODEL: MODEL,
    ACCESS_TOKEN: TEST_TOKEN,
    LOG_LEVEL: overrides.logLevel ?? 'silent',
    ...overrides.env,
  });
  const db = createDb(':memory:', { migrationsFolder, ...overrides.dbOptions });
  onTestFinished(() => {
    db.close();
  });
  const app = await buildApp({
    config,
    db,
    llm: overrides.llm ?? stubLlm(),
    ...(overrides.options === undefined ? {} : { options: overrides.options }),
    ...(overrides.loggerStream === undefined ? {} : { loggerStream: overrides.loggerStream }),
  });
  // Cleanups run in reverse order: the app closes before the database.
  onTestFinished(() => app.close());
  return { app, db, authHeaders: { authorization: `Bearer ${TEST_TOKEN}` } };
}
