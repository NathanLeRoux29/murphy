import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { FAKE_GITHUB_REPO, FAKE_GITHUB_TOKEN, startFakeGithub } from '../test/fakeGithub.js';
import {
  FAKE_GOOGLE_CLIENT_ID,
  FAKE_GOOGLE_CLIENT_SECRET,
  startFakeGoogle,
} from '../test/fakeGoogle.js';
import { fakePageReader } from '../test/fakePageReader.js';
import { fakeSearxng } from '../test/fakeSearxng.js';
import { readSse, sseEvents, TEST_TOKEN } from '../test/helpers.js';
import { plainJpeg } from '../test/jpeg.js';
import type { AppOptions } from './app.js';
import { ConfigError } from './config.js';
import { createDb, MigrationsError } from './db/client.js';
import { CALENDAR_SCOPE, GMAIL_SCOPE } from './google/oauth.js';
import { MIGRATIONS_FOLDER } from './migrations.js';
import type { LlmClient } from './llm/client.js';
import type { CurrencyRatesService } from './tools/currencyRates.js';
import type { WebSearchServices } from './tools/webSearch.js';
import { ActiveReplies } from './stream/reply.js';
import { runServer, startServer, startupFailureMessage, type RunningServer } from './start.js';
import { serverVersion } from './version.js';
import { createPageReader } from './web/pageReader.js';

// The real reader, watched: what `startServer` builds it with.
vi.mock('./web/pageReader.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./web/pageReader.js')>();
  return { ...actual, createPageReader: vi.fn(actual.createPageReader) };
});

/** A promise settled from outside. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const HOME_PATH = path.join(os.homedir(), 'secret-folder', 'murphy.sqlite');

/** The idempotency key of an action the tests carry out by hand. */
const ACTION_ID = '2e4c6a8b-1d3f-4a5b-8c7d-9e0f1a2b3c4d';

// Each test starts the real server on a socket, with its SQLite database on disk: well under a
// second on a laptop, seconds on a loaded CI runner. 20 s spares them the default 5 s.
describe('startServer', { timeout: 20_000 }, () => {
  let dir: string;
  let dbPath: string;
  let lines: string[];
  const stops: (() => Promise<unknown>)[] = [];

  function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
    return {
      LLM_BASE_URL: 'http://127.0.0.1:9/v1',
      LLM_API_KEY: 'test-api-key',
      LLM_MODEL: 'test-model',
      ACCESS_TOKEN: TEST_TOKEN,
      HOST: '127.0.0.1',
      PORT: '0',
      DB_PATH: dbPath,
      LOG_LEVEL: 'info',
      ...overrides,
    };
  }

  async function start(
    overrides: Record<string, string | undefined> = {},
    seams: {
      llm?: LlmClient;
      options?: Partial<AppOptions>;
      web?: WebSearchServices;
      rates?: CurrencyRatesService;
      githubApiUrl?: string;
      googleOAuthUrl?: string;
      googleApiUrl?: string;
      gmailApiUrl?: string;
    } = {},
  ) {
    const server = await startServer(env(overrides), {
      loggerStream: { write: (line: string) => void lines.push(line) },
      ...seams,
    });
    stops.push(() => server.stop());
    return server;
  }

  beforeEach(() => {
    vi.mocked(createPageReader).mockClear();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-start-'));
    dbPath = path.join(dir, 'data', 'murphy.sqlite');
    lines = [];
  });

  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
    vi.restoreAllMocks();
    fs.chmodSync(dir, 0o700);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('listens on the port the system chose, with the migrations applied, and logs it', async () => {
    const server = await start();
    expect(server.port).toBeGreaterThan(0);
    const origin = `http://127.0.0.1:${String(server.port)}`;
    const headers = { authorization: `Bearer ${TEST_TOKEN}` };

    const health = await fetch(`${origin}/health`, { headers });
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      status: 'ok',
      model: 'test-model',
      version: serverVersion(process.env),
    });
    const list = await fetch(`${origin}/conversations`, { headers });
    expect(await list.json()).toEqual({ conversations: [] });
    expect(fs.existsSync(dbPath)).toBe(true);

    const ready = lines
      .map((line) => JSON.parse(line) as { msg?: string; port?: number })
      .find((entry) => entry.msg === 'server ready');
    expect(ready?.port).toBe(server.port);
  });

  it('keeps the photos of two databases of one folder apart: neither erases the other', async () => {
    const headers = { authorization: `Bearer ${TEST_TOKEN}`, 'content-type': 'image/jpeg' };
    const first = await start();
    const sent = await fetch(`http://127.0.0.1:${String(first.port)}/photos`, {
      method: 'POST',
      headers,
      body: new Uint8Array(plainJpeg()),
    });
    expect(sent.status).toBe(201);
    const { id } = (await sent.json()) as { id: string };
    const photo = path.join(dir, 'data', 'murphy.photos', `${id}.jpg`);
    expect(fs.existsSync(photo)).toBe(true);

    // A second server on another database of the same folder: its startup cleans its own photos.
    await start({ DB_PATH: path.join(dir, 'data', 'essai.sqlite') });
    expect(fs.existsSync(photo)).toBe(true);
    expect(fs.readdirSync(path.join(dir, 'data', 'essai.photos'))).toEqual([]);
  });

  describe('the Google Calendar', () => {
    const googleEnv = {
      GOOGLE_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: FAKE_GOOGLE_CLIENT_SECRET,
    };

    async function status(server: RunningServer): Promise<unknown> {
      const response = await fetch(`http://127.0.0.1:${String(server.port)}/calendar/status`, {
        headers: { authorization: `Bearer ${TEST_TOKEN}` },
      });
      return response.json();
    }

    it('reads the connection the command stored, on the Google given, the token never logged', async () => {
      const google = await startFakeGoogle();
      onTestFinished(() => google.close());
      const server = await start(googleEnv, {
        googleOAuthUrl: google.oauthUrl,
        googleApiUrl: google.apiUrl,
      });
      expect(await status(server)).toEqual({ state: 'disconnected' });

      // `google:connect`, the server running: another handle on the same base.
      google.refreshTokens.push('faux-rafraichir-demarrage');
      const command = createDb(dbPath, {
        migrationsFolder: MIGRATIONS_FOLDER,
        recoverInterrupted: false,
      });
      command.googleConnection.save({
        refreshToken: 'faux-rafraichir-demarrage',
        scope: CALENDAR_SCOPE,
      });
      command.close();

      expect(await status(server)).toMatchObject({
        state: 'connected',
        timeZone: 'Europe/Paris',
        calendars: [{ name: 'proprietaire@exemple.test', primary: true }, {}, {}],
      });
      google.refreshTokens.splice(0);
      google.expireAccessTokens();
      expect(await status(server)).toEqual({ state: 'expired' });
      const log = lines.join('');
      expect(log).toContain('google connection expired');
      for (const token of [
        ...google.issued,
        'faux-rafraichir-demarrage',
        FAKE_GOOGLE_CLIENT_SECRET,
      ]) {
        expect(log).not.toContain(token);
      }
    });

    it('disconnects from the app on the Google given', async () => {
      const google = await startFakeGoogle();
      onTestFinished(() => google.close());
      const server = await start(googleEnv, { googleOAuthUrl: google.oauthUrl });
      google.refreshTokens.push('faux-rafraichir-app');
      const command = createDb(dbPath, {
        migrationsFolder: MIGRATIONS_FOLDER,
        recoverInterrupted: false,
      });
      command.googleConnection.save({ refreshToken: 'faux-rafraichir-app', scope: CALENDAR_SCOPE });
      command.close();
      const response = await fetch(`http://127.0.0.1:${String(server.port)}/google/connection`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${TEST_TOKEN}` },
      });
      expect(await response.json()).toEqual({ result: 'revoked' });
      expect(google.revoked).toEqual(['faux-rafraichir-app']);
    });

    it('is disconnected without GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET', async () => {
      const server = await start({ GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: ' ' });
      expect(await status(server)).toEqual({ state: 'disconnected' });
    });
  });

  it('closes the app, then the database, on stop, and reports a clean end', async () => {
    const close = vi.spyOn(Database.prototype, 'close');
    const server = await start();
    stops.pop();
    await expect(server.stop()).resolves.toEqual({ deadlineReached: false });

    expect(close).toHaveBeenCalledOnce();
    await expect(fetch(`http://127.0.0.1:${String(server.port)}/health`)).rejects.toThrow();
  });

  it('reports a stop that reached the shutdown deadline', async () => {
    const release = deferred();
    // A model that never stops by itself, abort or not.
    const llm: LlmClient = {
      async *streamChat() {
        yield { type: 'text', text: 'Il est ' };
        await release.promise;
      },
      complete: () => Promise.resolve(''),
    };
    const server = await start({}, { llm, options: { shutdownTimeoutMs: 20 } });
    stops.pop();
    const origin = `http://127.0.0.1:${String(server.port)}`;
    const json = { authorization: `Bearer ${TEST_TOKEN}`, 'content-type': 'application/json' };
    const created = await fetch(`${origin}/conversations`, {
      method: 'POST',
      headers: { authorization: json.authorization },
    });
    const { id } = (await created.json()) as { id: string };
    const response = await fetch(`${origin}/conversations/${id}/messages`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ content: 'Bonjour' }),
    });
    const events = sseEvents(response);
    expect((await events.next()).value).toMatchObject({ type: 'start' });

    const stopping = server.stop();
    await expect(stopping).resolves.toEqual({ deadlineReached: true });
    release.resolve();
  });

  describe("Murphy's tools", () => {
    type StreamChatInput = Parameters<LlmClient['streamChat']>[0];

    /** A model that records the tools of each reply and answers « Midi. ». */
    function recordingLlm() {
      const inputs: StreamChatInput[] = [];
      const llm: LlmClient = {
        // eslint-disable-next-line @typescript-eslint/require-await
        async *streamChat(input) {
          inputs.push(input);
          yield { type: 'text', text: 'Midi.' };
        },
        complete: () => Promise.resolve(''),
      };
      return { llm, inputs };
    }

    /** Sends one message through the running server and reads the reply to its end. */
    async function chat(server: RunningServer): Promise<void> {
      const origin = `http://127.0.0.1:${String(server.port)}`;
      const authorization = `Bearer ${TEST_TOKEN}`;
      const created = await fetch(`${origin}/conversations`, {
        method: 'POST',
        headers: { authorization },
      });
      const { id } = (await created.json()) as { id: string };
      const response = await fetch(`${origin}/conversations/${id}/messages`, {
        method: 'POST',
        headers: { authorization, 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'Bonjour' }),
      });
      expect((await readSse(response)).map((event) => event.type)).toContain('done');
    }

    function toolOf(input: StreamChatInput | undefined, name: string) {
      const tool = input?.tools?.definitions.find((definition) => definition.name === name);
      if (tool === undefined || input?.tools === undefined) throw new Error(`no ${name} tool`);
      const { db, conversationId, sources, memory, actions } = input.tools;
      return {
        tool,
        context: {
          db,
          conversationId,
          sources,
          memory,
          actions,
          signal: new AbortController().signal,
        },
      };
    }

    it('offers the model the date and time tool and the search in the conversations, and no weather tool', async () => {
      const { llm, inputs } = recordingLlm();
      await chat(await start({}, { llm }));

      expect(inputs[0]?.tools?.definitions.map((definition) => definition.name)).toEqual([
        'datetime',
        'calculate',
        'search_conversations',
        'memory',
        'lists',
        'lists_delete',
        'reminders',
        'timers',
        'training_read',
        'exercise_search',
        'training_program_propose',
        'training_week_propose',
        'training_phases_describe',
        'training_session_change',
        'training_log',
        'training_pain_update',
        'recipes',
        'recipes_save',
        'recipes_delete',
        'meals',
        'meals_plan',
        'pantry',
        'pantry_add',
      ]);
    });

    it('offers the tools of Gmail once the connection holds its right, on the Gmail given', async () => {
      const google = await startFakeGoogle();
      onTestFinished(() => google.close());
      google.refreshTokens.push('faux-rafraichir-gmail');
      const stored = createDb(dbPath, { migrationsFolder: MIGRATIONS_FOLDER });
      stored.googleConnection.save({
        refreshToken: 'faux-rafraichir-gmail',
        scope: `${CALENDAR_SCOPE} ${GMAIL_SCOPE}`,
      });
      stored.close();
      const { llm, inputs } = recordingLlm();
      await chat(
        await start(
          {
            GOOGLE_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID,
            GOOGLE_CLIENT_SECRET: FAKE_GOOGLE_CLIENT_SECRET,
          },
          {
            llm,
            googleOAuthUrl: google.oauthUrl,
            googleApiUrl: google.apiUrl,
            gmailApiUrl: google.gmailApiUrl,
          },
        ),
      );

      const names = inputs[0]?.tools?.definitions.map((definition) => definition.name) ?? [];
      expect(names).toEqual(
        expect.arrayContaining(['gmail_search', 'gmail_read', 'gmail_attachment', 'gmail_show']),
      );
      const { tool, context } = toolOf(inputs[0], 'gmail_search');
      const result = await tool.execute({ query: 'devis', max: null }, context);
      expect(result).toMatchObject({
        ok: true,
        value: { mails: [{ id: 'm-devis-2' }, { id: 'm-devis-1' }] },
      });
    });

    /** A local HTTP server answering every request with `body`; the paths it was asked. */
    async function localJsonServer(body: unknown) {
      const paths: string[] = [];
      const local: Server = createServer((req, res) => {
        paths.push(new URL(req.url ?? '/', 'http://127.0.0.1').pathname);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      });
      await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', resolve));
      onTestFinished(
        () =>
          new Promise<void>((resolve) => {
            local.close(() => {
              resolve();
            });
          }),
      );
      return { paths, url: `http://127.0.0.1:${String((local.address() as AddressInfo).port)}` };
    }

    it('offers web search and page reads on the services given, even without SEARXNG_URL', async () => {
      const { llm, inputs } = recordingLlm();
      const searxng = fakeSearxng();
      const pages = fakePageReader();
      await chat(await start({}, { llm, web: { search: searxng.service, reader: pages.reader } }));

      expect(inputs[0]?.tools?.definitions.map((definition) => definition.name)).toEqual([
        'datetime',
        'calculate',
        'search_conversations',
        'memory',
        'lists',
        'lists_delete',
        'reminders',
        'timers',
        'training_read',
        'exercise_search',
        'training_program_propose',
        'training_week_propose',
        'training_phases_describe',
        'training_session_change',
        'training_log',
        'training_pain_update',
        'recipes',
        'recipes_save',
        'recipes_delete',
        'meals',
        'meals_plan',
        'pantry',
        'pantry_add',
        'web_search',
        'read_page',
      ]);
      const { tool, context } = toolOf(inputs[0], 'web_search');
      expect(await tool.execute({ query: 'crêpes' }, context)).toMatchObject({ ok: true });
      expect(searxng.queries).toEqual(['crêpes']);
      expect(pages.urls).toHaveLength(2);

      const readPage = toolOf(inputs[0], 'read_page');
      const url = 'https://forum.exemple.test/';
      readPage.context.sources.addSearchResult({ url, title: 'Forum fictif', site: 'forum' });
      expect(await readPage.tool.execute({ url }, readPage.context)).toMatchObject({ ok: true });
      expect(pages.urls).toHaveLength(3);
      expect(createPageReader).not.toHaveBeenCalled();
    });

    it('offers no web search without SEARXNG_URL, and creates no page reader', async () => {
      const { llm, inputs } = recordingLlm();
      await chat(await start({ SEARXNG_URL: ' ' }, { llm }));

      expect(inputs[0]?.tools?.definitions.map((definition) => definition.name)).toEqual([
        'datetime',
        'calculate',
        'search_conversations',
        'memory',
        'lists',
        'lists_delete',
        'reminders',
        'timers',
        'training_read',
        'exercise_search',
        'training_program_propose',
        'training_week_propose',
        'training_phases_describe',
        'training_session_change',
        'training_log',
        'training_pain_update',
        'recipes',
        'recipes_save',
        'recipes_delete',
        'meals',
        'meals_plan',
        'pantry',
        'pantry_add',
      ]);
      expect(createPageReader).not.toHaveBeenCalled();
    });

    it("reports a failed page extraction in the server's log", async () => {
      const { llm } = recordingLlm();
      await chat(await start({ SEARXNG_URL: 'http://127.0.0.1:9' }, { llm }));
      const log = vi.mocked(createPageReader).mock.calls[0]?.[0].log;

      // What the extraction reports when its process cannot start (`extraction.ts`).
      log?.warn({ code: 'EMFILE' }, 'page extraction process failed');

      const entries = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(entries).toContainEqual(
        expect.objectContaining({
          level: 40,
          code: 'EMFILE',
          msg: 'page extraction process failed',
        }),
      );
    });

    it('offers report_issue with GITHUB_TOKEN and GITHUB_REPO, creating its issues there', async () => {
      const github = await startFakeGithub();
      onTestFinished(() => github.close());
      const { llm, inputs } = recordingLlm();
      const server = await start(
        { GITHUB_TOKEN: FAKE_GITHUB_TOKEN, GITHUB_REPO: FAKE_GITHUB_REPO },
        { llm, githubApiUrl: github.url },
      );
      await chat(server);

      const { tool, context } = toolOf(inputs[0], 'report_issue');
      const args = {
        kind: 'feature',
        title: 'feat(server): un rappel le matin',
        body: 'Un rappel le matin.',
        context: { previousTools: [], tools: [], date: '2026-12-04' },
      };
      expect(await tool.execute(args, { ...context, actionId: ACTION_ID })).toMatchObject({
        ok: true,
        value: { label: 'Issue #1' },
      });
      expect(github.issues).toHaveLength(1);
      // The token never reaches the log.
      expect(lines.join('')).not.toContain(FAKE_GITHUB_TOKEN);
    });

    it('offers no report_issue without GITHUB_TOKEN and GITHUB_REPO', async () => {
      const { llm, inputs } = recordingLlm();
      await chat(await start({ GITHUB_TOKEN: '', GITHUB_REPO: ' ' }, { llm }));
      const names = inputs[0]?.tools?.definitions.map((definition) => definition.name);
      expect(names).not.toContain('report_issue');
    });

    it('searches the configured SearXNG by default', async () => {
      // No result: no page is read, and nothing leaves the machine.
      const searxng = await localJsonServer({ results: [] });
      const { llm, inputs } = recordingLlm();
      await chat(await start({ SEARXNG_URL: `${searxng.url}/` }, { llm }));

      const { tool, context } = toolOf(inputs[0], 'web_search');
      expect(await tool.execute({ query: 'crêpes' }, context)).toMatchObject({
        ok: true,
        value: { sources: [] },
      });
      expect(searxng.paths).toEqual(['/search']);
    });

    it('converts the currencies of calculate on the rates it is given', async () => {
      const { llm, inputs } = recordingLlm();
      const rates: CurrencyRatesService = {
        rates: () =>
          Promise.resolve({
            ok: true,
            stale: false,
            rates: { date: '2026-12-04', rates: { EUR: '1', USD: '1.25' } },
          }),
      };
      await chat(await start({}, { llm, rates }));

      const { tool, context } = toolOf(inputs[0], 'calculate');
      expect(await tool.execute({ expression: '120 USD to EUR' }, context)).toMatchObject({
        ok: true,
        value: { result: '96 EUR', rateDate: '2026-12-04' },
      });
    });
  });

  it('fails with a ConfigError before touching the database when the config is invalid', async () => {
    await expect(start({ ACCESS_TOKEN: undefined })).rejects.toThrow(ConfigError);
    expect(fs.existsSync(dbPath)).toBe(false);
  });

  it('closes the app and the database when the port is already taken', async () => {
    const taken: Server = createServer();
    await new Promise<void>((resolve) => {
      taken.listen(0, '127.0.0.1', resolve);
    });
    const { port } = taken.address() as AddressInfo;
    const close = vi.spyOn(Database.prototype, 'close');
    // Called by the app's close hook only.
    const appClosed = vi.spyOn(ActiveReplies.prototype, 'abortAll');
    try {
      const failure: unknown = await start({ PORT: String(port) }).catch((error: unknown) => error);
      expect(startupFailureMessage(failure)).toBe(
        "Le port demandé est déjà utilisé : choisis un autre PORT ou arrête l'autre serveur.",
      );
      expect(appClosed).toHaveBeenCalledOnce();
      expect(close).toHaveBeenCalledOnce();
    } finally {
      await new Promise((resolve) => taken.close(resolve));
    }
  });

  it('fails with a French message when DB_PATH is not a SQLite database', async () => {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.writeFileSync(dbPath, 'this is not a database, but a long enough text file '.repeat(20));
    const failure: unknown = await start().catch((error: unknown) => error);
    expect(startupFailureMessage(failure)).toBe(
      "Le fichier de DB_PATH n'est pas une base SQLite valide.",
    );
  });

  it.skipIf(process.getuid?.() === 0)(
    'fails with a French message when the database folder cannot be created',
    async () => {
      fs.chmodSync(dir, 0o500);
      const failure: unknown = await start().catch((error: unknown) => error);
      expect(startupFailureMessage(failure)).toBe(
        'Accès refusé au dossier ou au fichier de la base : vérifie les droits sur DB_PATH.',
      );
    },
  );
});

describe('startupFailureMessage', () => {
  /** An error as Node or the SQLite driver raises it, its raw message holding a private path. */
  function failure(code: string, syscall?: string): Error {
    return Object.assign(new Error(`${code}: something went wrong with ${HOME_PATH}`), {
      code,
      ...(syscall === undefined ? {} : { syscall }),
    });
  }

  it('gives the message of a ConfigError as it is: it names the variables, never a value', () => {
    expect(startupFailureMessage(new ConfigError('Configuration invalide : ACCESS_TOKEN'))).toBe(
      'Configuration invalide : ACCESS_TOKEN',
    );
  });

  it.each([
    {
      error: failure('EADDRINUSE', 'listen'),
      message:
        "Le port demandé est déjà utilisé : choisis un autre PORT ou arrête l'autre serveur.",
    },
    {
      error: failure('EACCES', 'listen'),
      message:
        'Accès refusé au port demandé : un port inférieur à 1024 demande des droits, choisis un autre PORT.',
    },
    {
      error: failure('EACCES', 'mkdir'),
      message: 'Accès refusé au dossier ou au fichier de la base : vérifie les droits sur DB_PATH.',
    },
    {
      error: failure('EPERM', 'chmod'),
      message:
        "Permission refusée sur la base : le fichier de DB_PATH et son dossier doivent appartenir à l'utilisateur qui lance le serveur.",
    },
    {
      error: failure('ENOENT', 'open'),
      message: 'Fichier ou dossier introuvable : vérifie DB_PATH.',
    },
    {
      error: new MigrationsError(path.join(os.homedir(), 'drizzle')),
      message:
        'Migrations introuvables ou invalides : le dossier drizzle doit accompagner dist/server.js.',
    },
    {
      error: failure('SQLITE_NOTADB'),
      message: "Le fichier de DB_PATH n'est pas une base SQLite valide.",
    },
    {
      error: failure('SQLITE_CANTOPEN'),
      message:
        "La base ne peut pas être ouverte : vérifie que le dossier de DB_PATH existe et que l'utilisateur qui lance le serveur peut y écrire.",
    },
    {
      error: failure('ENOTFOUND', 'getaddrinfo'),
      message: "Adresse d'écoute invalide : vérifie HOST.",
    },
    {
      error: failure('EADDRNOTAVAIL', 'listen'),
      message: "Adresse d'écoute invalide : vérifie HOST.",
    },
    { error: failure('EMFILE', 'open'), message: 'Démarrage impossible (code EMFILE).' },
    {
      error: failure('weird code with spaces'),
      message: 'Démarrage impossible : erreur inattendue.',
    },
    {
      error: new Error(`unexpected in ${HOME_PATH}`),
      message: 'Démarrage impossible : erreur inattendue.',
    },
    { error: 'weird', message: 'Démarrage impossible : erreur inattendue.' },
  ])('says "$message", never the raw message nor a path', ({ error, message }) => {
    const text = startupFailureMessage(error);
    expect(text).toBe(message);
    expect(text).not.toContain(os.homedir());
  });
});

describe('runServer', () => {
  /** A running server whose stop settles from outside. */
  function fakeServer() {
    const stopped = deferred<{ deadlineReached: boolean }>();
    const stop = vi.fn(() => stopped.promise);
    const running: RunningServer = { port: 1, stop };
    return { running, stop, stopped };
  }

  function io() {
    return { exit: vi.fn(), writeError: vi.fn() };
  }

  it('stops the server on a signal, then exits with 0', async () => {
    const fake = fakeServer();
    const out = io();
    const onSignal = runServer(() => Promise.resolve(fake.running), out);
    await Promise.resolve();

    onSignal();
    expect(fake.stop).toHaveBeenCalledOnce();
    expect(out.exit).not.toHaveBeenCalled();
    fake.stopped.resolve({ deadlineReached: false });
    await vi.waitFor(() => {
      expect(out.exit).toHaveBeenCalledExactlyOnceWith(0);
    });
    expect(out.writeError).not.toHaveBeenCalled();
  });

  it('exits with 1 when the stop reached the shutdown deadline', async () => {
    const fake = fakeServer();
    const out = io();
    const onSignal = runServer(() => Promise.resolve(fake.running), out);
    await Promise.resolve();
    onSignal();
    fake.stopped.resolve({ deadlineReached: true });
    await vi.waitFor(() => {
      expect(out.exit).toHaveBeenCalledExactlyOnceWith(1);
    });
  });

  it('exits with 1 when stopping fails', async () => {
    const fake = fakeServer();
    const out = io();
    const onSignal = runServer(() => Promise.resolve(fake.running), out);
    await Promise.resolve();
    onSignal();
    fake.stopped.reject(new Error('boom'));
    await vi.waitFor(() => {
      expect(out.exit).toHaveBeenCalledExactlyOnceWith(1);
    });
  });

  it('exits at once with 1 on a second signal, and only once', async () => {
    const fake = fakeServer();
    const out = io();
    const onSignal = runServer(() => Promise.resolve(fake.running), out);
    await Promise.resolve();
    onSignal();
    onSignal();
    expect(fake.stop).toHaveBeenCalledOnce();
    expect(out.exit).toHaveBeenCalledExactlyOnceWith(1);

    fake.stopped.resolve({ deadlineReached: false });
    await fake.stopped.promise;
    await Promise.resolve();
    expect(out.exit).toHaveBeenCalledOnce();
  });

  it('stops as soon as it has started when the signal came during startup', async () => {
    const fake = fakeServer();
    const started = deferred<RunningServer>();
    const out = io();
    const onSignal = runServer(() => started.promise, out);

    onSignal();
    expect(out.exit).not.toHaveBeenCalled();
    started.resolve(fake.running);
    await vi.waitFor(() => {
      expect(fake.stop).toHaveBeenCalledOnce();
    });
    fake.stopped.resolve({ deadlineReached: false });
    await vi.waitFor(() => {
      expect(out.exit).toHaveBeenCalledExactlyOnceWith(0);
    });
  });

  it('prints the failure in French and exits with 1 when the server cannot start', async () => {
    const out = io();
    runServer(() => Promise.reject(new ConfigError('Configuration invalide : PORT')), out);
    await vi.waitFor(() => {
      expect(out.exit).toHaveBeenCalledExactlyOnceWith(1);
    });
    expect(out.writeError).toHaveBeenCalledExactlyOnceWith('Configuration invalide : PORT');
  });

  it('exits with 1 when the startup interrupted by a signal fails', async () => {
    const started = deferred<RunningServer>();
    const out = io();
    const onSignal = runServer(() => started.promise, out);
    onSignal();
    started.reject(new ConfigError('Configuration invalide : PORT'));
    await vi.waitFor(() => {
      expect(out.exit).toHaveBeenCalledExactlyOnceWith(1);
    });
  });

  // The real server starts, then stops: well under a second on a laptop, over 10 s on a loaded CI
  // runner. 15 s to wait for the exit, 20 s for the test, rather than 1 s and 5 s by default.
  it(
    'closes the real server and its database on a signal received during startup',
    { timeout: 20_000 },
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-run-'));
      const close = vi.spyOn(Database.prototype, 'close');
      try {
        const out = io();
        const onSignal = runServer(
          () =>
            startServer(
              {
                LLM_BASE_URL: 'http://127.0.0.1:9/v1',
                LLM_API_KEY: 'test-api-key',
                LLM_MODEL: 'test-model',
                ACCESS_TOKEN: TEST_TOKEN,
                HOST: '127.0.0.1',
                PORT: '0',
                DB_PATH: path.join(dir, 'murphy.sqlite'),
                LOG_LEVEL: 'silent',
              },
              {},
            ),
          out,
        );
        onSignal();
        await vi.waitFor(
          () => {
            expect(out.exit).toHaveBeenCalledExactlyOnceWith(0);
          },
          { timeout: 15_000 },
        );
        expect(close).toHaveBeenCalledOnce();
      } finally {
        close.mockRestore();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
