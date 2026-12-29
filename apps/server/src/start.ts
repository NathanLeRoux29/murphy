import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp, type AppDeps, type AppOptions, type LogStream } from './app.js';
import { ConfigError, loadConfig, type Config } from './config.js';
import { createDb, MigrationsError } from './db/client.js';
import { appConnectReady } from './google/appConnect.js';
import { createGoogleClients } from './google/clients.js';
import { createLlmClient, type LlmClient } from './llm/client.js';
import { MIGRATIONS_FOLDER } from './migrations.js';
import { documentsDirFor } from './documents/service.js';
import {
  createRecipePhotoFiles,
  createRecipePhotos,
  recipePhotosDirFor,
} from './recipes/photos.js';
import { createDocumentExtractor } from './documents/extraction.js';
import { photosDirFor } from './photos/files.js';
import { createGithubClient, type IssueTracker } from './tools/github.js';
import { createGmailAccount } from './tools/gmailCommon.js';
import {
  createCurrencyRatesService,
  createEcbRatesReader,
  type CurrencyRatesService,
} from './tools/currencyRates.js';
import { createProductionTools } from './tools/production.js';
import { createToolRegistry, type ToolDefinition } from './tools/registry.js';
import { createSearxngClient } from './tools/searxng.js';
import type { WebSearchServices } from './tools/webSearch.js';
import { createExtractor, type ExtractionLog } from './web/extraction.js';
import { createPageReader } from './web/pageReader.js';
import { createRecipeReader, type RecipeReader } from './web/recipe.js';

interface StopResult {
  /** The shutdown deadline was reached: some replies had not ended when the database closed. */
  deadlineReached: boolean;
}

export interface RunningServer {
  /** The port listened on: the one the system chose when `PORT` is 0. */
  port: number;
  /** Closes the app, which aborts the replies and waits for them, then the database. */
  stop(): Promise<StopResult>;
}

export interface StartOptions {
  /** Where the log goes; standard output by default. */
  loggerStream?: LogStream;
  /**
   * Test seams: the model client built from the config, the services of web search (given, they
   * turn web search on whatever `SEARXNG_URL` says), the address of GitHub's API (a fake GitHub;
   * `report_issue` still needs `GITHUB_TOKEN` and `GITHUB_REPO`), the addresses of Google's OAuth
   * endpoints, calendar API and Gmail API (a fake Google; both still need `GOOGLE_CLIENT_ID` and
   * `GOOGLE_CLIENT_SECRET`), the daily rates of the ECB (a fake bank; the real one is the
   * default), the reader of the recipes of pages and of their photos (a fake one; the real one is
   * the default), tools offered besides those of production (the test write tool of the end-to-end
   * server), routes besides those of production (the test routes of the end-to-end server), and
   * the app's default options.
   */
  llm?: LlmClient;
  web?: WebSearchServices;
  rates?: CurrencyRatesService;
  recipeReader?: RecipeReader;
  githubApiUrl?: string;
  googleOAuthUrl?: string;
  googleApiUrl?: string;
  gmailApiUrl?: string;
  extraTools?: readonly ToolDefinition[];
  /** Routes of the tests registered last (the end-to-end server's); none in production. */
  extraRoutes?: AppDeps['extraRoutes'];
  /**
   * Where the online MCP servers are reached: the real network by default; the end-to-end server
   * leads its address of « Notes de test » to the local test server.
   */
  mcpNetwork?: AppDeps['mcpNetwork'];
  options?: Partial<AppOptions>;
}

/**
 * The services of web search: those given, or the configured SearXNG and the page reader; none
 * when SearXNG is not configured, and then not even a page reader is created.
 */
function webSearchServices(
  config: Config,
  injected: WebSearchServices | undefined,
  log: ExtractionLog,
): WebSearchServices | undefined {
  if (injected !== undefined) return injected;
  if (config.searxngUrl === null) return undefined;
  return { search: createSearxngClient(config.searxngUrl), reader: createPageReader({ log }) };
}

/** The issues of the configured repository, on GitHub or at `apiUrl`; none when not configured. */
function repositoryIssues(config: Config, apiUrl: string | undefined): IssueTracker | undefined {
  if (config.github === null) return undefined;
  return createGithubClient({ ...config.github, ...(apiUrl === undefined ? {} : { apiUrl }) });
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
  let deadlineReached = false;
  let app: FastifyInstance | undefined;
  // The page reader reports a failed extraction in the server's log, which comes with the app:
  // nothing is read before the app listens.
  const log: ExtractionLog = {
    warn: (details, message) => {
      app?.log.warn(details, message);
    },
  };
  // One connection for the calendar and Gmail, whose clients are handed to their tools; the
  // Gmail client also goes to the reading of the inbox.
  const google =
    config.google === null
      ? undefined
      : createGoogleClients({
          db,
          google: config.google,
          oauthUrl: options.googleOAuthUrl,
          calendarApiUrl: options.googleApiUrl,
          gmailApiUrl: options.gmailApiUrl,
          extractor: createExtractor(log),
          log: { warn: (message) => app?.log.warn(message) },
        });
  const calendar = google?.calendar;
  // Gmail's tools read the attachments as the documents are read: in a process of their own.
  const gmail =
    google === undefined
      ? undefined
      : {
          client: google.gmail,
          documents: createDocumentExtractor(log),
          account: createGmailAccount(google.gmail),
        };
  // The notebook of recipes: one pair of rows and files for the photos of the dishes, shared by
  // the routes and the tools (the photo of a site, that of a recipe deleted); the app prepares
  // their folder before listening.
  const recipeLog = {
    warn: (details: object, message: string) => {
      app?.log.warn(details, message);
    },
    info: (details: object, message: string) => {
      app?.log.info(details, message);
    },
  };
  const recipes = {
    reader: options.recipeReader ?? createRecipeReader(),
    photos: createRecipePhotos({
      db,
      files: createRecipePhotoFiles(recipePhotosDirFor(config.dbPath), { log: recipeLog }),
      log: recipeLog,
    }),
    log: recipeLog,
  };
  try {
    app = await buildApp({
      config,
      db,
      photosDir: photosDirFor(config.dbPath),
      documentsDir: documentsDirFor(config.dbPath),
      recipePhotos: recipes.photos,
      dataDir: path.dirname(config.dbPath),
      llm: options.llm ?? createLlmClient(config.llm),
      tools: createToolRegistry([
        ...createProductionTools({
          web: webSearchServices(config, options.web, log),
          issues: repositoryIssues(config, options.githubApiUrl),
          calendar,
          gmail,
          rates: options.rates ?? createCurrencyRatesService({ read: createEcbRatesReader() }),
          recipes,
          log,
          googleAppConnect: appConnectReady(config.google),
        }).all(),
        ...(options.extraTools ?? []),
      ]),
      ...(calendar === undefined ? {} : { calendar }),
      ...(gmail === undefined ? {} : { gmail: { client: gmail.client, account: gmail.account } }),
      ...(options.googleOAuthUrl === undefined
        ? {}
        : { googleEndpoints: { oauthUrl: options.googleOAuthUrl } }),
      ...(options.extraRoutes === undefined ? {} : { extraRoutes: options.extraRoutes }),
      ...(options.mcpNetwork === undefined ? {} : { mcpNetwork: options.mcpNetwork }),
      onShutdownDeadline: () => {
        deadlineReached = true;
      },
      ...(options.loggerStream === undefined ? {} : { loggerStream: options.loggerStream }),
      ...(options.options === undefined ? {} : { options: options.options }),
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
      return { deadlineReached };
    },
  };
}

const CODE_MESSAGES: Record<string, string> = {
  EADDRINUSE: "Le port demandé est déjà utilisé : choisis un autre PORT ou arrête l'autre serveur.",
  EPERM:
    "Permission refusée sur la base : le fichier de DB_PATH et son dossier doivent appartenir à l'utilisateur qui lance le serveur.",
  ENOENT: 'Fichier ou dossier introuvable : vérifie DB_PATH.',
  SQLITE_NOTADB: "Le fichier de DB_PATH n'est pas une base SQLite valide.",
  SQLITE_CANTOPEN:
    "La base ne peut pas être ouverte : vérifie que le dossier de DB_PATH existe et que l'utilisateur qui lance le serveur peut y écrire.",
  ENOTFOUND: "Adresse d'écoute invalide : vérifie HOST.",
  EADDRNOTAVAIL: "Adresse d'écoute invalide : vérifie HOST.",
};

const SAFE_CODE = /^[A-Z][A-Z0-9_]*$/;

/**
 * What to print when the server cannot start, in French. Never the raw message
 * of an error: it can hold a path of the machine, or a value of the config.
 */
export function startupFailureMessage(error: unknown): string {
  if (error instanceof ConfigError) return error.message;
  if (error instanceof MigrationsError) {
    return 'Migrations introuvables ou invalides : le dossier drizzle doit accompagner dist/server.js.';
  }
  const { code, syscall } = (typeof error === 'object' && error !== null ? error : {}) as {
    code?: unknown;
    syscall?: unknown;
  };
  if (typeof code !== 'string') return 'Démarrage impossible : erreur inattendue.';
  if (code === 'EACCES') {
    return syscall === 'listen'
      ? 'Accès refusé au port demandé : un port inférieur à 1024 demande des droits, choisis un autre PORT.'
      : 'Accès refusé au dossier ou au fichier de la base : vérifie les droits sur DB_PATH.';
  }
  const known = CODE_MESSAGES[code];
  if (known !== undefined) return known;
  return SAFE_CODE.test(code)
    ? `Démarrage impossible (code ${code}).`
    : 'Démarrage impossible : erreur inattendue.';
}

export interface ProcessIo {
  exit(code: number): void;
  /** Prints one line on the standard error. */
  writeError(message: string): void;
}

/**
 * Runs the server for the entry point and returns the handler of SIGINT and
 * SIGTERM, to register in the same synchronous step, before `start` can
 * resolve.
 *
 * - A failed startup prints its French message and exits with 1.
 * - The first signal stops the server, then exits with 0, or 1 when stopping
 *   fails or reaches the shutdown deadline. A signal received during startup
 *   waits for it: the server then stops at once, which closes the database.
 * - A second signal exits at once with 1.
 */
export function runServer(start: () => Promise<RunningServer>, io: ProcessIo): () => void {
  let exited = false;
  const exit = (code: number): void => {
    if (exited) return;
    exited = true;
    io.exit(code);
  };
  let server: RunningServer | undefined;
  let signalled = false;
  const stop = (running: RunningServer): void => {
    running.stop().then(
      ({ deadlineReached }) => {
        exit(deadlineReached ? 1 : 0);
      },
      () => {
        exit(1);
      },
    );
  };
  start().then(
    (running) => {
      server = running;
      if (signalled) stop(running);
    },
    (error: unknown) => {
      io.writeError(startupFailureMessage(error));
      exit(1);
    },
  );
  return () => {
    if (signalled) {
      exit(1);
      return;
    }
    signalled = true;
    if (server !== undefined) stop(server);
  };
}
