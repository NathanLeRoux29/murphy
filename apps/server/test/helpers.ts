import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeStreamEvent, splitSseBlocks, type StreamEvent } from '@murphy/shared';
import type { FastifyInstance } from 'fastify';
import { onTestFinished } from 'vitest';
import { buildApp, type AppOptions, type LogStream } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { createDb, type CreateDbOptions, type Db } from '../src/db/client.js';
import { createGoogleClients } from '../src/google/clients.js';
import { createLlmClient, type LlmClient } from '../src/llm/client.js';
import type { Timers } from '../src/timers.js';
import { createProductionTools } from '../src/tools/production.js';
import { createToolRegistry, type ToolDefinition } from '../src/tools/registry.js';
import type { WebSearchServices } from '../src/tools/webSearch.js';
import type { Network } from '../src/web/network.js';
import type { RecipeReader } from '../src/web/recipe.js';
import {
  createRecipePhotoFiles,
  createRecipePhotos,
  type RecipePhotos,
} from '../src/recipes/photos.js';
import { startFakeLlm, type FakeLlm, type FakeLlmTimers } from './fakeLlm.js';

export const TEST_TOKEN = 'a-very-long-access-token';
export const MODEL = 'test-model';

export const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));

export interface TestAppOverrides {
  options?: Partial<AppOptions>;
  llm?: LlmClient;
  loggerStream?: LogStream;
  logLevel?: Config['logLevel'];
  dbOptions?: Partial<CreateDbOptions>;
  /** A database file instead of the in-memory database, to reopen it once closed. */
  dbPath?: string;
  /** The folder of the photos; a new temporary folder by default, removed after the test. */
  photosDir?: string;
  /** The folder of the documents; a new temporary folder by default, removed after the test. */
  documentsDir?: string;
  /** The folder of the photos of the dishes; a new temporary folder by default. */
  recipePhotosDir?: string;
  /** The data folder (the drawings of the catalog); a new temporary folder by default. */
  dataDir?: string;
  /** Environment variables merged into the test config before `loadConfig`. */
  env?: Record<string, string>;
  timers?: Timers;
  /** The timer of the photos' purge. */
  photoTimers?: Timers;
  /** The timer of the documents' purge. */
  documentTimers?: Timers;
  /** The services of web search, fakes only: given, the model is offered `web_search`. */
  web?: WebSearchServices;
  /**
   * The reader of the recipes of pages, a fake only: given, the model is offered the tools of the
   * notebook of recipes, their photos kept in `recipePhotosDir`.
   */
  recipeReader?: RecipeReader;
  /** The photos of the dishes, shared by the routes and the tools; by default made on `recipePhotosDir`. */
  recipePhotos?: RecipePhotos;
  /** Tools offered besides those of production: the test write tool, say. */
  extraTools?: readonly ToolDefinition[];
  /**
   * The addresses of a fake Google (`startFakeGoogle`): with `GOOGLE_CLIENT_ID` and its secret in
   * `env`, the calendar goes there, on `timers` when given, and the connection from the app (its
   * consent page too, when given).
   */
  google?: { oauthUrl: string; apiUrl: string; consentUrl?: string };
  /** Called on close when the shutdown deadline is reached. */
  onShutdownDeadline?: () => void;
  /** The version `/health` gives; that of the environment by default. */
  version?: string;
  /** Where the online MCP servers are reached (`mcpTestNetwork`); the real network by default. */
  mcpNetwork?: Network;
  /** The timers of the MCP servers: their delays, their tries again, their readings. */
  mcpTimers?: Timers;
}

export interface TestApp {
  app: FastifyInstance;
  db: Db;
  photosDir: string;
  documentsDir: string;
  recipePhotosDir: string;
  dataDir: string;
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

function testConfig(overrides: TestAppOverrides): Config {
  return loadConfig({
    LLM_BASE_URL: 'http://llm.test/v1',
    LLM_API_KEY: 'test-api-key',
    LLM_MODEL: MODEL,
    ACCESS_TOKEN: TEST_TOKEN,
    LOG_LEVEL: overrides.logLevel ?? 'silent',
    ...overrides.env,
  });
}

/**
 * A folder of attachments (`photos`, `documents`, `recipes`) of its own, not created yet (the app creates
 * it), removed after the test.
 */
function temporaryAttachmentsDir(kind: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-test-'));
  onTestFinished(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  return path.join(root, kind);
}

/** A data folder of its own, created empty, removed after the test. */
function temporaryDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-data-'));
  onTestFinished(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** Builds the real app on an in-memory database by default; closed automatically after each test. */
export async function buildTestApp(overrides: TestAppOverrides = {}): Promise<TestApp> {
  const config = testConfig(overrides);
  const db = createDb(overrides.dbPath ?? ':memory:', {
    migrationsFolder,
    ...overrides.dbOptions,
  });
  onTestFinished(() => {
    db.close();
  });
  const photosDir = overrides.photosDir ?? temporaryAttachmentsDir('photos');
  const documentsDir = overrides.documentsDir ?? temporaryAttachmentsDir('documents');
  const recipePhotosDir = overrides.recipePhotosDir ?? temporaryAttachmentsDir('recipes');
  const dataDir = overrides.dataDir ?? temporaryDataDir();
  // The calendar and the photos of the dishes report in the app's log, which comes with the app:
  // nothing is read before.
  const built: { app?: FastifyInstance } = {};
  const appLog = {
    warn: (details: object, message: string) => built.app?.log.warn(details, message),
    info: (details: object, message: string) => built.app?.log.info(details, message),
  };
  // One pair of rows and files for the photos of the dishes: the routes' and the tools'.
  const recipePhotos =
    overrides.recipePhotos ??
    createRecipePhotos({
      db,
      files: createRecipePhotoFiles(recipePhotosDir, { log: appLog }),
      log: appLog,
    });
  const calendar =
    config.google === null || overrides.google === undefined
      ? undefined
      : createGoogleClients({
          db,
          google: config.google,
          oauthUrl: overrides.google.oauthUrl,
          calendarApiUrl: overrides.google.apiUrl,
          // The mails are not read by the app's tests yet: no HTML goes through it.
          extractor: { extractArticle: () => Promise.resolve(null) },
          timers: overrides.timers,
          log: { warn: (message) => built.app?.log.warn(message) },
        }).calendar;
  const app = await buildApp({
    config,
    db,
    photosDir,
    documentsDir,
    recipePhotos,
    dataDir,
    llm: overrides.llm ?? stubLlm(),
    tools: createToolRegistry([
      ...createProductionTools({
        web: overrides.web,
        recipes:
          overrides.recipeReader === undefined
            ? undefined
            : {
                reader: overrides.recipeReader,
                photos: recipePhotos,
                log: appLog,
              },
      }).all(),
      ...(overrides.extraTools ?? []),
    ]),
    ...(calendar === undefined ? {} : { calendar }),
    ...(overrides.google === undefined
      ? {}
      : {
          googleEndpoints: {
            oauthUrl: overrides.google.oauthUrl,
            ...(overrides.google.consentUrl === undefined
              ? {}
              : { consentUrl: overrides.google.consentUrl }),
          },
        }),
    ...(overrides.options === undefined ? {} : { options: overrides.options }),
    ...(overrides.loggerStream === undefined ? {} : { loggerStream: overrides.loggerStream }),
    ...(overrides.version === undefined ? {} : { version: overrides.version }),
    ...(overrides.timers === undefined ? {} : { timers: overrides.timers }),
    ...(overrides.photoTimers === undefined ? {} : { photoTimers: overrides.photoTimers }),
    ...(overrides.documentTimers === undefined ? {} : { documentTimers: overrides.documentTimers }),
    ...(overrides.onShutdownDeadline === undefined
      ? {}
      : { onShutdownDeadline: overrides.onShutdownDeadline }),
    ...(overrides.mcpNetwork === undefined ? {} : { mcpNetwork: overrides.mcpNetwork }),
    ...(overrides.mcpTimers === undefined ? {} : { mcpTimers: overrides.mcpTimers }),
  });
  built.app = app;
  // Cleanups run in reverse order: the app closes before the database.
  onTestFinished(() => app.close());
  return {
    app,
    db,
    photosDir,
    documentsDir,
    recipePhotosDir,
    dataDir,
    authHeaders: { authorization: `Bearer ${TEST_TOKEN}` },
  };
}

export interface TestServer extends TestApp {
  fake: FakeLlm;
  /** Origin of the listening app, without a trailing slash. */
  url: string;
}

/**
 * The real app listening on a free port, with the real model client pointed at
 * a fake model. Everything is closed automatically after each test.
 */
export async function startTestServer(
  overrides: Omit<TestAppOverrides, 'llm'> & { fakeTimers?: FakeLlmTimers } = {},
): Promise<TestServer> {
  const { fakeTimers, ...appOverrides } = overrides;
  const fake = await startFakeLlm(fakeTimers === undefined ? {} : { timers: fakeTimers });
  // Registered first, so closed last: the app aborts its model calls before.
  onTestFinished(() => fake.close());
  const env = { ...appOverrides.env, LLM_BASE_URL: fake.baseUrl };
  // Always the first wording of a tool's bubbles: the tests know what they read.
  const llm = createLlmClient(testConfig({ ...appOverrides, env }).llm, { random: () => 0 });
  const test = await buildTestApp({ ...appOverrides, env, llm });
  await test.app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = test.app.server.address() as AddressInfo;
  return { ...test, fake, url: `http://127.0.0.1:${String(port)}` };
}

/** The events of an SSE response, decoded as they arrive. */
export async function* sseEvents(response: Response): AsyncGenerator<StreamEvent> {
  if (response.body === null) throw new Error('The response has no body.');
  const decoder = new TextDecoder();
  let buffer = '';
  const decode = function* (blocks: string[]): Generator<StreamEvent> {
    for (const block of blocks) {
      const event = decodeStreamEvent(block);
      if (event !== null) yield event;
    }
  };
  for await (const chunk of response.body as ReadableStream<Uint8Array>) {
    const { blocks, rest } = splitSseBlocks(buffer + decoder.decode(chunk, { stream: true }));
    buffer = rest;
    yield* decode(blocks);
  }
  // Final flush: a stream cut short may end without the blank line that closes a block.
  yield* decode(splitSseBlocks(`${buffer}${decoder.decode()}\n\n`).blocks);
}

/** Reads an SSE response to its end and returns its events. */
export async function readSse(response: Response): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of sseEvents(response)) events.push(event);
  return events;
}

/** Reads an SSE response to its end and returns the raw text, comments included. */
export function readRawSse(response: Response): Promise<string> {
  return response.text();
}
