import Fastify, { type FastifyInstance, type FastifyPluginCallback } from 'fastify';
import { MAX_TIMER_MS, type Config } from './config.js';
import { registerCore } from './core.js';
import { hideArgKeys } from './db/actions.js';
import type { Db } from './db/client.js';
import { acceptEmptyJsonBody } from './jsonBody.js';
import { clientErrorHandler, frameworkErrorHandler } from './errors.js';
import { createMailWatch, type MailWatch } from './gmail/watch.js';
import { createGreetings } from './greetings/service.js';
import { buildLoggerOptions } from './logger.js';
import { appConnectReady } from './google/appConnect.js';
import type { CalendarClient } from './google/calendar.js';
import type { GmailClient } from './google/gmail.js';
import type { LlmClient } from './llm/client.js';
import { TITLE_TIMEOUT_MS } from './llm/title.js';
import { actionRoutes } from './routes/actions.js';
import { appUpdateRoutes } from './routes/appUpdates.js';
import { briefingRoutes } from './routes/briefing.js';
import { calendarRoutes } from './routes/calendar.js';
import { googleRoutes } from './routes/google.js';
import { conversationRoutes } from './routes/conversations.js';
import { exerciseRoutes } from './routes/exercises.js';
import { greetingRoutes } from './routes/greetings.js';
import { healthRoutes } from './routes/health.js';
import { listRoutes } from './routes/lists.js';
import { mealRoutes, purgeOldMeals } from './routes/meals.js';
import { pantryRoutes } from './routes/pantry.js';
import { recipeRoutes } from './routes/recipes.js';
import type { RecipePhotos } from './recipes/photos.js';
import { mailAlertRoutes } from './routes/mailAlerts.js';
import { mcpRoutes } from './routes/mcp.js';
import { createRunnerClient } from './mcp/runnerClient.js';
import { createMcpHub } from './mcp/hub.js';
import { createMcpTools, MCP_ARGS_KEY } from './mcp/tools.js';
import { memoryRoutes } from './routes/memory.js';
import { messageRoutes } from './routes/messages.js';
import { personalityRoutes } from './routes/personality.js';
import { reminderRoutes } from './routes/reminders.js';
import { trainingRoutes } from './routes/training.js';
import { voiceRoutes } from './routes/voice.js';
import { photoRoutes } from './routes/photos.js';
import { createPhotoFiles } from './photos/files.js';
import { createPhotos } from './photos/service.js';
import { documentRoutes } from './routes/documents.js';
import { createDocumentExtractor, type DocumentExtractor } from './documents/extraction.js';
import {
  createDocumentFiles,
  createDocumentPageFiles,
  createDocuments,
} from './documents/service.js';
import { ActionRuns } from './actions/runs.js';
import { ActionWatchers } from './actions/watchers.js';
import { ActiveReplies, TitleGenerations } from './stream/reply.js';
import { systemTimers, type Timers } from './timers.js';
import { serverVersion } from './version.js';
import type { GmailAccount } from './tools/gmailCommon.js';
import type { ToolRegistry } from './tools/registry.js';
import { createVoiceAvailability } from './voice/availability.js';
import { type Network, systemNetwork } from './web/network.js';

/** Where log lines go; satisfied by a pino destination stream. */
export interface LogStream {
  write(line: string): void;
}

export interface AppOptions {
  rateLimitMax: number;
  pingIntervalMs: number;
  titleTimeoutMs: number;
  /**
   * On close, how long to wait for the replies, the titles, the actions and the greetings to end
   * once aborted, all within this one deadline.
   */
  shutdownTimeoutMs: number;
  /**
   * On close, how long the actions being carried out may end on their own before they are
   * aborted: a tool may be writing outside, and an aborted action is only `failed`.
   */
  actionGraceMs: number;
}

export interface AppDeps {
  config: Config;
  /**
   * Owned by the caller: `buildApp` never closes it. On shutdown, run
   * `await app.close()` first, then `db.close()`.
   */
  db: Db;
  /**
   * The folder of the photos' files (`murphy.photos/` next to `murphy.sqlite` in production):
   * created at startup, readable by the server alone.
   */
  photosDir: string;
  /**
   * The folder of the documents' files (`murphy.documents/` next to `murphy.sqlite` in
   * production): created at startup, readable by the server alone.
   */
  documentsDir: string;
  /**
   * The photos of the dishes (files in `murphy.recipes/` next to `murphy.sqlite` in production),
   * one pair of rows and files that the routes share with the tools of the notebook: the folder is
   * prepared at startup, readable by the server alone.
   */
  recipePhotos: RecipePhotos;
  /**
   * The data folder of the server, the folder of the base (`/data` in the image): the drawings of
   * the catalog lie in its `exercises/`, written by `exercises:import`.
   */
  dataDir: string;
  llm: LlmClient;
  /**
   * The tools the model may call in every reply. No default: the caller decides where web search
   * runs (SearXNG in production, a fake in the tests).
   */
  tools: ToolRegistry;
  /**
   * The owner's Google Calendar, built from `config.google`; none when it is not configured, and
   * `GET /calendar/status` then answers `disconnected`.
   */
  calendar?: CalendarClient;
  /**
   * The owner's Gmail, on the same connection; none when Google is not configured, and the
   * reading of the inbox then never reads anything.
   */
  gmail?: { client: GmailClient; account: GmailAccount };
  /**
   * Google's OAuth endpoints and consent page for the connection from the app and the
   * disconnection: a fake Google's in the tests and the end-to-end server, Google's own by default.
   */
  googleEndpoints?: { oauthUrl?: string; consentUrl?: string };
  options?: Partial<AppOptions>;
  loggerStream?: LogStream;
  /** The version `GET /health` gives; `serverVersion(process.env)` by default. */
  version?: string;
  /** The timers of the replies and of the shutdown deadline; the global ones by default. */
  timers?: Timers;
  /**
   * The timer of the photos' purge; the global ones by default. Apart from `timers`, so that the
   * tests of the replies count their own timers only.
   */
  photoTimers?: Timers;
  /** The timer of the documents' purge; the global ones by default, apart for the same reason. */
  documentTimers?: Timers;
  /**
   * The timers of the reading of the inbox and of its purge; the global ones by default, apart for
   * the same reason.
   */
  mailTimers?: Timers;
  /**
   * Routes registered last, given the services of the app: the test routes of the end-to-end
   * server. None in production.
   */
  extraRoutes?: FastifyPluginCallback<{ mailWatch: MailWatch }>;
  /** Reads the documents sent; in processes of their own by default. */
  documentExtractor?: DocumentExtractor;
  /**
   * Called on close when the shutdown deadline is reached before every reply, action and greetings'
   * generation has ended.
   */
  onShutdownDeadline?: () => void;
  /**
   * Where the online MCP servers are reached: the real network by default. Only the tests replace
   * it, from code (`mcpTestNetwork`); no setting does. Whatever it is, every address is checked
   * public by the guarded connector.
   */
  mcpNetwork?: Network;
  /**
   * The timers of the MCP servers (delays, tries again, readings); the global ones by default,
   * apart for the same reason as `photoTimers`.
   */
  mcpTimers?: Timers;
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
  titleTimeoutMs: TITLE_TIMEOUT_MS,
  shutdownTimeoutMs: 5_000,
  actionGraceMs: 10_000,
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
  await app.register(healthRoutes, {
    model: deps.config.llm.model,
    version: deps.version ?? serverVersion(process.env),
  });
  // The last version of the app built on the PC, and its APK.
  await app.register(appUpdateRoutes, { dir: deps.config.appUpdatesDir });
  const timers = deps.timers ?? systemTimers;
  const photos = createPhotos({
    db: deps.db,
    files: createPhotoFiles(deps.photosDir, { log: app.log }),
    timers: deps.photoTimers ?? systemTimers,
    log: app.log,
  });
  const documents = createDocuments({
    db: deps.db,
    files: createDocumentFiles(deps.documentsDir, { log: app.log }),
    pageFiles: createDocumentPageFiles(deps.documentsDir, { log: app.log }),
    timers: deps.documentTimers ?? systemTimers,
    log: app.log,
  });
  const { recipePhotos } = deps;
  const activeReplies = new ActiveReplies();
  // A reply frees its lock at `done`, before its title is generated: the titles have their own registry.
  const titles = new TitleGenerations();
  const actionWatchers = new ActionWatchers();
  // The actions being carried out: a shutdown lets them end, then aborts the others and waits.
  const actionRuns = new ActionRuns();
  // The greetings of the day, prepared in the background when a date asks for them.
  const greetings = createGreetings({ db: deps.db, llm: deps.llm, timers, log: app.log });
  // The reading of the inbox every 5 minutes, and the judgement of the new mails (#440): it waits
  // for the replies in progress.
  const mailWatch = createMailWatch({
    db: deps.db,
    gmail: deps.gmail,
    llm: deps.llm,
    timers: deps.mailTimers ?? systemTimers,
    log: app.log,
    replies: activeReplies,
  });
  // The MCP servers, each kept connected; reached once the routes are in place (step 8c).
  const mcp = createMcpHub({
    db: deps.db,
    network: deps.mcpNetwork ?? systemNetwork,
    timers: deps.mcpTimers ?? systemTimers,
    log: app.log,
    // The local servers, through the runner of `config.mcpRunner`; none when it is unset.
    runner: deps.config.mcpRunner === null ? null : createRunnerClient(deps.config.mcpRunner),
  });
  // Their tools in the discussion: offered at each reply, found again at each confirmation.
  const mcpTools = createMcpTools({ db: deps.db, hub: mcp });
  // Each reply then saves what it received, ends its own stream and frees its lock; an abandoned
  // title is not saved. Once this resolves, the caller may close the database.
  app.addHook('onClose', async () => {
    // The greetings' generation in flight is aborted at once; waited for below, with the replies.
    let greetingsPending = true;
    const greetingsClosed = greetings.close().then(() => {
      greetingsPending = false;
    });
    photos.close();
    documents.close();
    // The reading in progress is aborted at once; waited for below, with the replies.
    const mailWatchClosed = mailWatch.close();
    const mcpClosed = mcp.close();
    const replies = Promise.all([activeReplies.abortAll(), titles.abortAll()]);
    // A run cut short may have written all the same: it gets a while to end on its own first.
    await settlesWithin(actionRuns.close(), options.actionGraceMs, timers);
    // One deadline for all: the greetings are not waited for after the replies.
    const ended = Promise.all([
      replies,
      actionRuns.abortAll(),
      greetingsClosed,
      mailWatchClosed,
      mcpClosed,
    ]);
    if (!(await settlesWithin(ended, options.shutdownTimeoutMs, timers))) {
      // A reply still generating its title counts in both.
      const pending = activeReplies.inFlight;
      app.log.warn({ pending, greetingsPending }, 'shutdown deadline reached');
      deps.onShutdownDeadline?.();
    }
  });
  await app.register(conversationRoutes, {
    db: deps.db,
    activeReplies,
    titles,
    photos,
    documents,
  });
  await app.register(photoRoutes, { photos });
  await app.register(documentRoutes, {
    documents,
    extractor: deps.documentExtractor ?? createDocumentExtractor(app.log),
  });
  await app.register(messageRoutes, {
    db: deps.db,
    llm: deps.llm,
    activeReplies,
    titles,
    actionWatchers,
    photos,
    // The pages of a scanned PDF drawn at its sending (`pdf-scanned`), each with its place.
    scannedPages: async (documentId) =>
      (await documents.pageImages(documentId)).map(({ position, data }) => ({
        position,
        image: data,
      })),
    replySettings: {
      idleTimeoutMs: deps.config.llm.idleTimeoutMs,
      pingIntervalMs: options.pingIntervalMs,
      titleTimeoutMs: options.titleTimeoutMs,
      timers,
      tools: deps.tools.all(),
      mcp: mcpTools,
      googleAppConnect: appConnectReady(deps.config.google),
    },
  });
  // What the server filled itself in the arguments of an action, the app never reads: the Google
  // id of a calendar, say, which it only ever sees as its reference.
  // The fingerprint of a tool of a service, kept with its card, likewise.
  hideArgKeys([...deps.tools.all().map((tool) => tool.serverArgs?.key), MCP_ARGS_KEY]);
  await app.register(personalityRoutes, { db: deps.db });
  await app.register(memoryRoutes, { db: deps.db });
  await app.register(reminderRoutes, { db: deps.db });
  await app.register(listRoutes, { db: deps.db });
  await app.register(recipeRoutes, { db: deps.db, photos: recipePhotos });
  await app.register(mealRoutes, { db: deps.db });
  await app.register(pantryRoutes, { db: deps.db });
  await app.register(exerciseRoutes, { db: deps.db, dataDir: deps.dataDir });
  await app.register(trainingRoutes, { db: deps.db });
  await app.register(greetingRoutes, { greetings });
  await app.register(briefingRoutes, { db: deps.db });
  await app.register(calendarRoutes, { db: deps.db, calendar: deps.calendar, timers });
  await app.register(googleRoutes, {
    db: deps.db,
    google: deps.config.google,
    ...deps.googleEndpoints,
  });
  await app.register(mailAlertRoutes, {
    db: deps.db,
    configured: deps.config.google !== null,
    appConnect: appConnectReady(deps.config.google),
    onAlertsOn: () => {
      void mailWatch.poll();
    },
  });
  await app.register(mcpRoutes, {
    db: deps.db,
    hub: mcp,
    localAvailable: deps.config.mcpRunner !== null,
  });
  // The voice services of `config.voice`, asked with a short delay; none when they are unset.
  await app.register(voiceRoutes, {
    availability: createVoiceAvailability(deps.config.voice),
    db: deps.db,
    voice: deps.config.voice,
  });
  await app.register(actionRoutes, {
    db: deps.db,
    tools: deps.tools.all(),
    mcp: mcpTools,
    runs: actionRuns,
    watchers: actionWatchers,
    timers,
  });
  // Last, once the close hook that stops their purge is in place, and before any request: the
  // files without a row, the photos and documents attached to nothing for an hour, and so on, are
  // erased.
  purgeOldMeals(deps.db);
  await photos.start();
  await documents.start();
  await recipePhotos.start();
  if (deps.extraRoutes !== undefined) await app.register(deps.extraRoutes, { mailWatch });
  mailWatch.start();
  mcp.start();
  return app;
}
