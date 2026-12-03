import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LogStream } from '../src/app.js';
import { startServer, type RunningServer } from '../src/start.js';
import { SEARCH_CONVERSATIONS_TOOL_NAME } from '../src/tools/searchConversations.js';
import { WEB_SEARCH_TOOL_NAME } from '../src/tools/webSearch.js';
import { startFakeLlm, type FakeLlm, type FakeLlmOptions, type StreamScenario } from './fakeLlm.js';
import { fakePageReader } from './fakePageReader.js';
import { fakeSearxng } from './fakeSearxng.js';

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

/**
 * Words that make the fake model search the earlier conversations for « crêpes », wherever they
 * stand in the message, whatever their case: ASCII only, typed as is by the flows.
 */
export const E2E_CONVERSATION_SEARCH_TRIGGER = 'cherche dans nos discussions';
const CONVERSATION_SEARCH_ARGUMENTS = JSON.stringify({ query: 'crêpes' });
const CONVERSATION_SEARCH_REPLY_CHUNKS = ['On en avait parlé : ', 'une recette de crêpes [1].'];
/** Murphy's reply once the search found an earlier conversation: it cites the first excerpt. */
export const E2E_CONVERSATION_SEARCH_REPLY = CONVERSATION_SEARCH_REPLY_CHUNKS.join('');
/** Murphy's reply when the search found nothing: it cites nothing. */
export const E2E_CONVERSATION_NOT_FOUND_REPLY = 'Je ne retrouve pas cette discussion.';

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

/**
 * The result of the tool the request ends with, if the fake model called `name` just before;
 * `undefined` otherwise.
 */
function endingResultOf(body: unknown, name: string): unknown {
  const messages = messagesOf(body);
  const call = messages.at(-2) as { tool_calls?: unknown } | undefined;
  const result = messages.at(-1) as { content?: unknown } | undefined;
  if (roleOf(result) !== 'tool' || roleOf(call) !== 'assistant') return undefined;
  const calls = Array.isArray(call?.tool_calls) ? (call.tool_calls as unknown[]) : [];
  const called = calls.some(
    (toolCall) => (toolCall as { function?: { name?: unknown } } | null)?.function?.name === name,
  );
  if (!called) return undefined;
  try {
    return typeof result?.content === 'string' ? (JSON.parse(result.content) as unknown) : null;
  } catch {
    return null;
  }
}

/** Whether a result of `search_conversations` holds an excerpt at least. */
function foundExcerpts(result: unknown): boolean {
  const { value } = (typeof result === 'object' && result !== null ? result : {}) as {
    value?: { excerpts?: unknown };
  };
  return Array.isArray(value?.excerpts) && value.excerpts.length > 0;
}

/** Whether the last message is the owner's, and holds `trigger`, whatever its case. */
function asksFor(body: unknown, trigger: string): boolean {
  return (
    roleOf(messagesOf(body).at(-1)) === 'user' && lastUserText(body).toLowerCase().includes(trigger)
  );
}

/**
 * The answer of the fake model to a reply's request: after the results of a web search, a text
 * citing the first source; after a search in the conversations, a text citing the first excerpt,
 * or saying nothing was found; to a message asking for a search, a call to `web_search` or to
 * `search_conversations`; otherwise `E2E_REPLY`.
 */
function e2eReply(body: unknown): StreamScenario {
  if (endingResultOf(body, WEB_SEARCH_TOOL_NAME) !== undefined) {
    return { kind: 'stream', chunks: SEARCH_REPLY_CHUNKS, chunkDelayMs: CHUNK_DELAY_MS };
  }
  const conversations = endingResultOf(body, SEARCH_CONVERSATIONS_TOOL_NAME);
  if (conversations !== undefined) {
    return foundExcerpts(conversations)
      ? { kind: 'stream', chunks: CONVERSATION_SEARCH_REPLY_CHUNKS, chunkDelayMs: CHUNK_DELAY_MS }
      : { kind: 'stream', chunks: [E2E_CONVERSATION_NOT_FOUND_REPLY] };
  }
  if (asksFor(body, E2E_SEARCH_TRIGGER)) {
    return {
      kind: 'toolCalls',
      calls: [{ name: WEB_SEARCH_TOOL_NAME, arguments: SEARCH_ARGUMENTS }],
    };
  }
  if (asksFor(body, E2E_CONVERSATION_SEARCH_TRIGGER)) {
    return {
      kind: 'toolCalls',
      calls: [{ name: SEARCH_CONVERSATIONS_TOOL_NAME, arguments: CONVERSATION_SEARCH_ARGUMENTS }],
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
 * `E2E_SEARCH_REPLY`; one holding `E2E_CONVERSATION_SEARCH_TRIGGER` searches the earlier
 * conversations for « crêpes », then gets `E2E_CONVERSATION_SEARCH_REPLY`, or
 * `E2E_CONVERSATION_NOT_FOUND_REPLY` when nothing was found) and titles each conversation, and to a fake SearXNG and a fake page
 * reader. Its environment is built here, never read from `process.env`:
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
        ACCESS_TOKEN: E2E_ACCESS_TOKEN,
        PORT: String(port),
        HOST: host,
        DB_PATH: join(dataDir, 'murphy.sqlite'),
        LOG_LEVEL: 'warn',
      },
      // The web comes from fakes too: the flows never reach SearXNG nor any web page.
      {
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
