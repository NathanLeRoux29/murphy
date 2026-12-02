import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LogStream } from '../src/app.js';
import { startServer, type RunningServer } from '../src/start.js';
import { startFakeLlm, type FakeLlm, type FakeLlmOptions } from './fakeLlm.js';
import { fakeWeather } from './fakeWeather.js';

/** The access code the end-to-end flows type in Réglages: a test value, never a real code. */
export const E2E_ACCESS_TOKEN = 'code-de-test-bout-en-bout';

const REPLY_CHUNKS = ['Bonjour, ', 'ici Murphy. ', 'Ceci est une réponse de test.'];
/** Murphy's reply to every message: what the flows wait for on screen. */
export const E2E_REPLY = REPLY_CHUNKS.join('');
/** Slow enough for the reply to be seen streaming on the phone. */
const CHUNK_DELAY_MS = 150;
const TITLE_WORDS = 3;

/** The text of the last user message of a chat completion request, or '' if there is none. */
function lastUserText(body: unknown): string {
  const { messages } = (typeof body === 'object' && body !== null ? body : {}) as {
    messages?: unknown;
  };
  if (!Array.isArray(messages)) return '';
  const last: unknown = (messages as unknown[]).findLast(
    (message) =>
      typeof message === 'object' &&
      message !== null &&
      (message as { role?: unknown }).role === 'user',
  );
  // The server sends the title prompt as plain text.
  const { content } = (last ?? {}) as { content?: unknown };
  return typeof content === 'string' ? content : '';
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
 * `E2E_REPLY` and titles each conversation, and to a fake weather service. Its environment is
 * built here, never read from `process.env`: no real model address or key can reach it, and
 * without `SEARXNG_URL` nor injected services there is no web search, so no page reader. The
 * database lives in a temporary folder, removed on `stop`, or at once if the server cannot start.
 */
export async function startE2eServer({
  port = 3000,
  host = '127.0.0.1',
  loggerStream,
  startFake = startFakeLlm,
}: E2eServerOptions = {}): Promise<E2eServer> {
  const fake = await startFake({
    whenEmpty: {
      stream: () => ({ kind: 'stream', chunks: REPLY_CHUNKS, chunkDelayMs: CHUNK_DELAY_MS }),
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
      // The weather comes from a fake service too: the flows never reach Open-Meteo.
      { weather: fakeWeather().service, ...(loggerStream === undefined ? {} : { loggerStream }) },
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
