import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LogStream } from '../src/app.js';
import { startServer, type RunningServer } from '../src/start.js';
import { WEB_SEARCH_TOOL_NAME } from '../src/tools/webSearch.js';
import { startFakeLlm, type FakeLlm, type FakeLlmOptions, type StreamScenario } from './fakeLlm.js';
import { fakePageReader } from './fakePageReader.js';
import { fakeSearxng } from './fakeSearxng.js';
import { fakeWeather } from './fakeWeather.js';

/** The access code the end-to-end flows type in Réglages: a test value, never a real code. */
export const E2E_ACCESS_TOKEN = 'code-de-test-bout-en-bout';

const REPLY_CHUNKS = ['Bonjour, ', 'ici Murphy. ', 'Ceci est une réponse de test.'];
/** Murphy's reply to every message: what the flows wait for on screen. */
export const E2E_REPLY = REPLY_CHUNKS.join('');
/** Slow enough for the reply to be seen streaming on the phone. */
const CHUNK_DELAY_MS = 150;
const TITLE_WORDS = 3;

/**
 * Words that make the fake model search the web, wherever they stand in the message, whatever
 * their case: ASCII only, typed as is by the flows.
 */
export const E2E_SEARCH_TRIGGER = 'cherche sur internet';
const SEARCH_ARGUMENTS = JSON.stringify({ query: 'recette de crêpes' });
const SEARCH_REPLY_CHUNKS = ['Selon une recette fictive, ', 'la pâte repose une heure [1].'];
/**
 * Murphy's reply once the search results came: it cites the first of the two sources only, so
 * the app shows « 1 source ».
 */
export const E2E_SEARCH_REPLY = SEARCH_REPLY_CHUNKS.join('');

/** The messages of a chat completion request, `[]` if there are none. */
function messagesOf(body: unknown): unknown[] {
  const { messages } = (typeof body === 'object' && body !== null ? body : {}) as {
    messages?: unknown;
  };
  return Array.isArray(messages) ? (messages as unknown[]) : [];
}

function roleOf(message: unknown): unknown {
  return typeof message === 'object' && message !== null
    ? (message as { role?: unknown }).role
    : undefined;
}

/** The text of the last user message of a chat completion request, or '' if there is none. */
function lastUserText(body: unknown): string {
  const last: unknown = messagesOf(body).findLast((message) => roleOf(message) === 'user');
  // The server sends the title prompt as plain text.
  const { content } = (last ?? {}) as { content?: unknown };
  return typeof content === 'string' ? content : '';
}

/** Whether the request ends with the result of a web search the fake model asked for. */
function endsWithSearchResult(body: unknown): boolean {
  const messages = messagesOf(body);
  const call = messages.at(-2) as { tool_calls?: unknown } | undefined;
  if (roleOf(messages.at(-1)) !== 'tool' || roleOf(call) !== 'assistant') return false;
  const calls = Array.isArray(call?.tool_calls) ? (call.tool_calls as unknown[]) : [];
  return calls.some(
    (toolCall) =>
      (toolCall as { function?: { name?: unknown } } | null)?.function?.name ===
      WEB_SEARCH_TOOL_NAME,
  );
}

/**
 * The answer of the fake model to a reply's request: after the results of a web search, a text
 * citing the first source; to a message asking for a search, a call to `web_search`; otherwise
 * `E2E_REPLY`.
 */
function e2eReply(body: unknown): StreamScenario {
  if (endsWithSearchResult(body)) {
    return { kind: 'stream', chunks: SEARCH_REPLY_CHUNKS, chunkDelayMs: CHUNK_DELAY_MS };
  }
  const asksForSearch =
    roleOf(messagesOf(body).at(-1)) === 'user' &&
    lastUserText(body).toLowerCase().includes(E2E_SEARCH_TRIGGER);
  if (asksForSearch) {
    return {
      kind: 'toolCalls',
      calls: [{ name: WEB_SEARCH_TOOL_NAME, arguments: SEARCH_ARGUMENTS }],
    };
  }
  return { kind: 'stream', chunks: REPLY_CHUNKS, chunkDelayMs: CHUNK_DELAY_MS };
}

/** « Sujet : » and the first words of the message: a title each flow can find in the menu. */
export function e2eTitle(body: unknown): string {
  const words = lastUserText(body).trim().split(/\s+/).slice(0, TITLE_WORDS);
  return `Sujet : ${words.join(' ')}`;
}

export interface E2eServerOptions {
  port?: number;
  /** `127.0.0.1` by default: the emulator reaches the host loopback at 10.0.2.2. */
  host?: string;
  loggerStream?: LogStream;
  /** Test seam: starts the fake model. */
  startFake?: (options: FakeLlmOptions) => Promise<FakeLlm>;
}

export interface E2eServer extends RunningServer {
  /** The temporary folder of the database, removed by `stop`. */
  dataDir: string;
}

/**
 * The real server, wired to an in-process fake model that answers every message with
 * `E2E_REPLY` (a message holding `E2E_SEARCH_TRIGGER` searches the web first, then gets
 * `E2E_SEARCH_REPLY`) and titles each conversation, to a fake weather service, and to a fake
 * SearXNG and a fake page reader. Its environment is built here, never read from `process.env`:
 * no real model address or key can reach it, nor `SEARXNG_URL`, and no page is fetched from the
 * web. The database lives in a temporary folder, removed on `stop`, or at once if the server
 * cannot start.
 */
export async function startE2eServer({
  port = 3000,
  host = '127.0.0.1',
  loggerStream,
  startFake = startFakeLlm,
}: E2eServerOptions = {}): Promise<E2eServer> {
  const fake = await startFake({
    whenEmpty: {
      stream: e2eReply,
      json: (body) => ({ kind: 'json', content: e2eTitle(body) }),
    },
  });
  const dataDir = mkdtempSync(join(tmpdir(), 'murphy-e2e-'));
  const cleanUp = async (): Promise<void> => {
    try {
      await fake.close();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  };
  let running: RunningServer;
  try {
    running = await startServer(
      {
        LLM_BASE_URL: fake.baseUrl,
        LLM_API_KEY: 'faux-modele-sans-cle',
        LLM_MODEL: 'faux-modele',
        // Unused (the weather service is a fake), and closed all the same.
        WEATHER_GEOCODING_URL: 'http://127.0.0.1:9',
        WEATHER_FORECAST_URL: 'http://127.0.0.1:9',
        ACCESS_TOKEN: E2E_ACCESS_TOKEN,
        PORT: String(port),
        HOST: host,
        DB_PATH: join(dataDir, 'murphy.sqlite'),
        LOG_LEVEL: 'warn',
      },
      // The weather and the web come from fakes too: the flows never reach Open-Meteo, SearXNG
      // nor any web page.
      {
        weather: fakeWeather().service,
        web: { search: fakeSearxng().service, reader: fakePageReader().reader },
        ...(loggerStream === undefined ? {} : { loggerStream }),
      },
    );
  } catch (error) {
    await cleanUp();
    throw error;
  }
  return {
    port: running.port,
    dataDir,
    stop: async () => {
      try {
        return await running.stop();
      } finally {
        await cleanUp();
      }
    },
  };
}
