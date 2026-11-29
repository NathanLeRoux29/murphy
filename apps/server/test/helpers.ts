import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterEach } from 'vitest';
import { buildApp, type AppOptions, type LlmClientDep, type LogStream } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { createDb, type CreateDbOptions, type Db } from '../src/db/client.js';

export const TEST_TOKEN = 'a-very-long-access-token';
export const MODEL = 'test-model';

const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));

export interface TestAppOverrides {
  options?: Partial<AppOptions>;
  llm?: LlmClientDep;
  loggerStream?: LogStream;
  logLevel?: Config['logLevel'];
  dbOptions?: Partial<CreateDbOptions>;
}

export interface TestApp {
  app: FastifyInstance;
  db: Db;
  authHeaders: { authorization: string };
}

/** A fake model that streams nothing and answers with an empty string. */
function fakeLlm(): LlmClientDep {
  return {
    // eslint-disable-next-line @typescript-eslint/require-await, require-yield
    async *streamChat() {
      return;
    },
    complete: () => Promise.resolve(''),
  };
}

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

/** Builds the real app on an in-memory database; closed automatically after each test. */
export async function buildTestApp(overrides: TestAppOverrides = {}): Promise<TestApp> {
  const config = loadConfig({
    LLM_BASE_URL: 'http://llm.test/v1',
    LLM_API_KEY: 'test-api-key',
    LLM_MODEL: MODEL,
    ACCESS_TOKEN: TEST_TOKEN,
    LOG_LEVEL: overrides.logLevel ?? 'silent',
  });
  const db = createDb(':memory:', { migrationsFolder, ...overrides.dbOptions });
  cleanups.push(() => {
    db.close();
  });
  const app = await buildApp({
    config,
    db,
    llm: overrides.llm ?? fakeLlm(),
    ...(overrides.options === undefined ? {} : { options: overrides.options }),
    ...(overrides.loggerStream === undefined ? {} : { loggerStream: overrides.loggerStream }),
  });
  cleanups.push(() => app.close());
  return { app, db, authHeaders: { authorization: `Bearer ${TEST_TOKEN}` } };
}
