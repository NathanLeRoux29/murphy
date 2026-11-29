import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LogStream } from '../src/app.js';
import { startServer, type RunningServer } from '../src/start.js';
import { startFakeLlm } from './fakeLlm.js';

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
  const { content } = (last ?? {}) as { content?: unknown };
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part: unknown) =>
      typeof part === 'object' && part !== null && 'text' in part && typeof part.text === 'string'
        ? part.text
        : '',
    )
    .join('');
}

/** « Sujet : » and the first words of the message: a title each flow can find in the menu. */
function titleFor(body: unknown): string {
  const words = lastUserText(body).trim().split(/\s+/).slice(0, TITLE_WORDS);
  return `Sujet : ${words.join(' ')}`;
}

export interface E2eServerOptions {
  port?: number;
  host?: string;
  loggerStream?: LogStream;
}

export interface E2eServer extends RunningServer {
  /** The temporary folder of the database, removed by `stop`. */
  dataDir: string;
}

/**
 * The real server, wired to an in-process fake model that answers every message with
 * `E2E_REPLY` and titles each conversation. Its environment is built here, never read from
 * `process.env`: no real model address or key can reach it. The database lives in a temporary
 * folder, removed on `stop`.
 */
export async function startE2eServer({
  port = 3000,
  host = '0.0.0.0',
  loggerStream,
}: E2eServerOptions = {}): Promise<E2eServer> {
  const fake = await startFakeLlm({
    whenEmpty: {
      stream: () => ({ kind: 'stream', chunks: REPLY_CHUNKS, chunkDelayMs: CHUNK_DELAY_MS }),
      json: (body) => ({ kind: 'json', content: titleFor(body) }),
    },
  });
  const dataDir = mkdtempSync(join(tmpdir(), 'murphy-e2e-'));
  const cleanUp = async (): Promise<void> => {
    await fake.close();
    rmSync(dataDir, { recursive: true, force: true });
  };
  let running: RunningServer;
  try {
    running = await startServer(
      {
        LLM_BASE_URL: fake.baseUrl,
        LLM_API_KEY: 'faux-modele-sans-cle',
        LLM_MODEL: 'faux-modele',
        ACCESS_TOKEN: E2E_ACCESS_TOKEN,
        PORT: String(port),
        HOST: host,
        DB_PATH: join(dataDir, 'murphy.sqlite'),
        LOG_LEVEL: 'warn',
      },
      loggerStream === undefined ? {} : { loggerStream },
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
