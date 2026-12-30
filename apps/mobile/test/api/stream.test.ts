import {
  APP_VERSION_HEADER,
  encodeStreamEvent,
  PLATFORM_HEADER,
  type Action,
  type ClientInfo,
  type MemoryEvent,
  type ReplySource,
  type StreamEvent,
} from '@murphy/shared';
import type { fetch as expoFetch } from 'expo/fetch';

import type { Settings } from '../../src/api/client';
import type { ApiFailure } from '../../src/api/errors';
import {
  retryLastReply,
  sendMessage,
  startAppTurn,
  type StreamDeps,
  type StreamEndReason,
  type StreamHandlers,
} from '../../src/api/stream';
import { reminderCard, timerCard } from '../fakeServer';
import { mailShowCard } from '../mailFixtures';
import { recipeSummary } from '../recipesFixtures';
import { manualTimers, type ManualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';
const ID = '0b6c1a3e-5f2d-4c8a-9e7b-1d2f3a4b5c6d';
const USER_ID = '40411e6d-fa34-4a15-b5ae-8d33a00f5ab6';
const ASSISTANT_ID = '43531d85-3bde-4d34-9ed3-94eb257af57a';
const MESSAGES_URL = `${BASE}/conversations/${ID}/messages`;
const SSE_TYPE = 'text/event-stream; charset=utf-8';
const JSON_TYPE = 'application/json; charset=utf-8';

const start: StreamEvent = {
  type: 'start',
  userMessageId: USER_ID,
  assistantMessageId: ASSISTANT_ID,
};
const done: StreamEvent = { type: 'done', messageId: ASSISTANT_ID };
const PING = ': ping\n\n';

function delta(text: string): StreamEvent {
  return { type: 'delta', text };
}

function sse(...events: StreamEvent[]): string {
  return events.map((event) => encodeStreamEvent(event)).join('');
}

/** The full answer to a first message, with accents and an emoji split across chunks later. */
const NOMINAL = sse(start, delta('Bonjour ! '), delta('Crêpes, café et 🥞 au menu.'), done, {
  type: 'title',
  title: 'Petit-déjeuner',
});

/** An action Murphy proposed, waiting for the owner. */
const ACTION: Action = {
  id: ID,
  tool: 'agenda_add',
  state: 'pending',
  proposal: { title: 'Ajouter un rendez-vous', detail: 'Mardi 10 h 00.' },
  args: { day: 'mardi' },
};

type Recorded =
  | ['start', Parameters<StreamHandlers['onStart']>[0]]
  | ['delta', string]
  | ['done', string]
  | ['title', string]
  | ['error', { code: string; message: string }]
  | ['tool-start', { toolCallId: string; tool?: string; label: string; detail?: string }]
  | ['tool-result', { toolCallId: string; tool?: string; label: string; state?: string }]
  | ['tool-result', Parameters<NonNullable<StreamHandlers['onToolResult']>>[0]]
  | ['action-proposed', Action]
  | ['action-decided', Action]
  | ['sources', ReplySource[]]
  | ['memory', MemoryEvent]
  | ['failure', ApiFailure]
  | ['end', StreamEndReason];

const NOMINAL_EVENTS: Recorded[] = [
  ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
  ['delta', 'Bonjour ! '],
  ['delta', 'Crêpes, café et 🥞 au menu.'],
  ['done', ASSISTANT_ID],
  ['title', 'Petit-déjeuner'],
  ['end', 'done'],
];

interface Recorder {
  handlers: StreamHandlers;
  events: Recorded[];
  ended: Promise<StreamEndReason>;
}

/** Records every handler call; `afterEach` runs right after each one, from inside the handler. */
function recorder(afterEach: (event: Recorded) => void = () => undefined): Recorder {
  const events: Recorded[] = [];
  let resolveEnded!: (reason: StreamEndReason) => void;
  const ended = new Promise<StreamEndReason>((resolve) => {
    resolveEnded = resolve;
  });
  const record = (event: Recorded) => {
    events.push(event);
    afterEach(event);
  };
  const handlers: StreamHandlers = {
    onStart: (ids) => {
      record(['start', ids]);
    },
    onDelta: (text) => {
      record(['delta', text]);
    },
    onDone: (messageId) => {
      record(['done', messageId]);
    },
    onTitle: (title) => {
      record(['title', title]);
    },
    onError: (error) => {
      record(['error', error]);
    },
    onFailure: (failure) => {
      record(['failure', failure]);
    },
    onEnd: (reason) => {
      // Resolved first: `afterEach` may throw.
      resolveEnded(reason);
      record(['end', reason]);
    },
  };
  return { handlers, events, ended };
}

/** A response body the test feeds by hand, like the network would. */
interface FakeBody {
  stream: ReadableStream<Uint8Array>;
  push(chunk: string | Uint8Array): void;
  close(): void;
  /** The connection breaks: the pending read rejects. */
  fail(): void;
  /** Whether the reader cancelled the stream. */
  cancelled(): boolean;
}

function fakeBody(): FakeBody {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      cancelled = true;
    },
  });
  // Once the stream is cancelled or errored, the network has nobody left to talk to: ignore.
  const quietly = (action: () => void) => {
    try {
      action();
    } catch {
      /* stream already closed */
    }
  };
  return {
    stream,
    push: (chunk) => {
      quietly(() => {
        controller.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);
      });
    },
    close: () => {
      quietly(() => {
        controller.close();
      });
    },
    fail: () => {
      quietly(() => {
        controller.error(new TypeError('network connection lost'));
      });
    },
    cancelled: () => cancelled,
  };
}

interface Call {
  url: string;
  init: RequestInit;
}

/**
 * An SSE answer. When `call` is given, aborting its request errors the body, as expo/fetch does;
 * without it, only the reader can end the stream.
 */
function sseResponse(body: FakeBody, call?: Call, contentType = SSE_TYPE): Response {
  call?.init.signal?.addEventListener('abort', () => {
    body.fail();
  });
  return new Response(body.stream, { status: 200, headers: { 'content-type': contentType } });
}

/** An SSE answer whose whole body is already there. */
function sseText(text: string, call?: Call): Response {
  const body = fakeBody();
  body.push(text);
  body.close();
  return sseResponse(body, call);
}

function json(body: unknown, status: number, contentType = JSON_TYPE): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': contentType } });
}

function envelope(status: number, code: string, text: string): Response {
  return json({ error: { code, message: text } }, status);
}

const conflict = () => envelope(409, 'conflict', 'Une réponse est déjà en cours.');

/** A response that never comes: the promise only rejects when the request is aborted. */
function hangUntilAborted({ init }: Call): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    });
  });
}

type Responder = (call: Call, index: number) => Response | Promise<Response>;

interface Harness {
  deps: StreamDeps;
  calls: Call[];
  timers: ManualTimers;
  sleeps: number[];
}

interface SetupOptions {
  settings?: () => Settings;
  clientInfo?: ClientInfo;
  sleep?: (ms: number) => Promise<void>;
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
}

function setup(respond: Responder, options: SetupOptions = {}): Harness {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  const timers = manualTimers();
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    if (init.signal?.aborted === true) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    return respond(call, calls.length - 1);
  };
  const deps: StreamDeps = {
    getSettings: options.settings ?? (() => ({ serverUrl: BASE, accessToken: TOKEN })),
    fetch: fakeFetch,
    sleep: (ms) => {
      sleeps.push(ms);
      return options.sleep === undefined ? Promise.resolve() : options.sleep(ms);
    },
    timers,
    ...(options.clientInfo === undefined ? {} : { clientInfo: options.clientInfo }),
    ...(options.connectTimeoutMs === undefined
      ? {}
      : { connectTimeoutMs: options.connectTimeoutMs }),
    ...(options.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: options.idleTimeoutMs }),
  };
  return { deps, calls, timers, sleeps };
}

/** Lets every pending promise chain run (stream reads go through several of them). */
function flush(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/**
 * Waits for the end, then checks that `onEnd` came exactly once and last, even a little later,
 * and that no timer is left behind.
 */
async function expectEnd(rec: Recorder, harness: Harness, expected: Recorded[]): Promise<void> {
  await rec.ended;
  await flush();
  await flush();
  expect(rec.events).toEqual(expected);
  expect(rec.events.filter(([name]) => name === 'end')).toHaveLength(1);
  expect(harness.timers.pending()).toBe(0);
}

function send(harness: Harness, rec: Recorder, content = 'Une recette de crêpes ?') {
  return sendMessage(harness.deps, ID, content, rec.handlers);
}

async function waitForCalls(harness: Harness, count: number): Promise<void> {
  for (let i = 0; i < 50 && harness.calls.length < count; i += 1) await flush();
  expect(harness.calls).toHaveLength(count);
}

const unauthorizedEnd: Recorded[] = [
  ['failure', { kind: 'unauthorized' }],
  ['end', 'error'],
];

describe('sendMessage : séquence nominale', () => {
  it('transmet start, les deltas, done et title, puis onEnd("done")', async () => {
    const harness = setup((call) => sseText(NOMINAL, call));
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, NOMINAL_EVENTS);
  });

  it('envoie POST sur /conversations/:id/messages, avec le code d’accès et le contenu en JSON', async () => {
    const harness = setup((call) => sseText(NOMINAL, call));
    const rec = recorder();
    send(harness, rec, 'Bonjour 🥞');
    await rec.ended;
    expect(harness.calls).toHaveLength(1);
    const [call] = harness.calls;
    expect(call?.url).toBe(MESSAGES_URL);
    expect(call?.init.method).toBe('POST');
    const headers = new Headers(call?.init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(call?.init.body as string)).toEqual({ content: 'Bonjour 🥞' });
  });

  it('envoie les identifiants des photos avec le texte, dans l’ordre donné', async () => {
    const harness = setup((call) => sseText(NOMINAL, call));
    const rec = recorder();
    const photos = ['5d1f8c2a-3b4e-4f6a-8b7c-9d0e1f2a3b4c', '0f1e2d3c-4b5a-4987-8765-43210fedcba9'];
    sendMessage(harness.deps, ID, '', rec.handlers, photos);
    await rec.ended;
    expect(JSON.parse(harness.calls[0]?.init.body as string)).toEqual({ content: '', photos });
  });

  it('envoie les identifiants des documents après ceux des photos, dans l’ordre donné', async () => {
    const harness = setup((call) => sseText(NOMINAL, call));
    const rec = recorder();
    const photos = ['5d1f8c2a-3b4e-4f6a-8b7c-9d0e1f2a3b4c'];
    const documents = [
      '0f1e2d3c-4b5a-4987-8765-43210fedcba9',
      '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d',
    ];
    sendMessage(harness.deps, ID, 'Lis', rec.handlers, photos, documents);
    await rec.ended;
    expect(JSON.parse(harness.calls[0]?.init.body as string)).toEqual({
      content: 'Lis',
      photos,
      documents,
    });
  });

  it('envoie `spoken: true` pour un message dit à voix haute, rien sinon', async () => {
    const harness = setup((call) => sseText(NOMINAL, call));
    const rec = recorder();
    sendMessage(harness.deps, ID, 'Quelle heure ?', rec.handlers, [], [], { spoken: true });
    await rec.ended;
    expect(JSON.parse(harness.calls[0]?.init.body as string)).toEqual({
      content: 'Quelle heure ?',
      spoken: true,
    });

    const written = recorder();
    sendMessage(harness.deps, ID, 'Salut', written.handlers, [], [], { spoken: false });
    await written.ended;
    expect(JSON.parse(harness.calls[1]?.init.body as string)).toEqual({ content: 'Salut' });
  });

  it('envoie des documents sans photo', async () => {
    const harness = setup((call) => sseText(NOMINAL, call));
    const rec = recorder();
    const documents = ['0f1e2d3c-4b5a-4987-8765-43210fedcba9'];
    sendMessage(harness.deps, ID, '', rec.handlers, [], documents);
    await rec.ended;
    expect(JSON.parse(harness.calls[0]?.init.body as string)).toEqual({ content: '', documents });
  });

  it('refuse de suivre les redirections', async () => {
    const harness = setup((call) => sseText(NOMINAL, call));
    const rec = recorder();
    send(harness, rec);
    await rec.ended;
    expect(harness.calls[0]?.init.redirect).toBe('error');
  });

  it('encode l’identifiant et garde le chemin d’une adresse de base qui en a un', async () => {
    const harness = setup((call) => sseText(NOMINAL, call), {
      settings: () => ({ serverUrl: 'http://h:3000/murphy', accessToken: TOKEN }),
    });
    const rec = recorder();
    sendMessage(harness.deps, 'a/b?c', 'Salut', rec.handlers);
    await rec.ended;
    expect(harness.calls[0]?.url).toBe('http://h:3000/murphy/conversations/a%2Fb%3Fc/messages');
  });

  it('accepte le type SSE sans charset et en majuscules', async () => {
    const harness = setup((call) => {
      const body = fakeBody();
      body.push(NOMINAL);
      body.close();
      return sseResponse(body, call, 'TEXT/EVENT-STREAM');
    });
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, NOMINAL_EVENTS);
  });

  it('accepte expo/fetch tel quel (vérifié par tsc)', () => {
    const inject = (expo: typeof expoFetch): StreamDeps['fetch'] => expo;
    expect(inject).toBeInstanceOf(Function);
  });
});

describe('retryLastReply', () => {
  it('envoie POST sur /messages/retry sans corps et transmet le flux', async () => {
    const harness = setup((call) => sseText(NOMINAL, call));
    const rec = recorder();
    retryLastReply(harness.deps, ID, rec.handlers);
    await expectEnd(rec, harness, NOMINAL_EVENTS);
    const [call] = harness.calls;
    expect(call?.url).toBe(`${MESSAGES_URL}/retry`);
    expect(call?.init.method).toBe('POST');
    expect(call?.init.body).toBeUndefined();
    const headers = new Headers(call?.init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(headers.has('content-type')).toBe(false);
    expect(call?.init.redirect).toBe('error');
  });

  it('encode l’identifiant de la conversation', async () => {
    const harness = setup((call) => sseText(NOMINAL, call));
    const rec = recorder();
    retryLastReply(harness.deps, 'a/b', rec.handlers);
    await rec.ended;
    expect(harness.calls[0]?.url).toBe(`${BASE}/conversations/a%2Fb/messages/retry`);
  });
});

describe('ce que l’appli dit d’elle-même', () => {
  const ANDROID: ClientInfo = { appVersion: '0.4.0', platform: 'android 15' };

  function headersOf(harness: Harness): Headers {
    return new Headers(harness.calls[0]?.init.headers);
  }

  it('envoie sa version et son système avec un message', async () => {
    const harness = setup((call) => sseText(NOMINAL, call), { clientInfo: ANDROID });
    const rec = recorder();
    send(harness, rec);
    await rec.ended;

    expect(headersOf(harness).get(APP_VERSION_HEADER)).toBe('0.4.0');
    expect(headersOf(harness).get(PLATFORM_HEADER)).toBe('android 15');
    expect(headersOf(harness).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('et avec un nouvel essai de la réponse', async () => {
    const harness = setup((call) => sseText(NOMINAL, call), { clientInfo: ANDROID });
    const rec = recorder();
    retryLastReply(harness.deps, ID, rec.handlers);
    await rec.ended;

    expect(headersOf(harness).get(APP_VERSION_HEADER)).toBe('0.4.0');
    expect(headersOf(harness).get(PLATFORM_HEADER)).toBe('android 15');
  });

  it('n’envoie pas une valeur invalide, ni rien quand elle ne sait rien', async () => {
    const invalid = setup((call) => sseText(NOMINAL, call), {
      clientInfo: { appVersion: '0.4\n0', platform: 'android 15' },
    });
    const rec = recorder();
    send(invalid, rec);
    await rec.ended;
    expect(headersOf(invalid).has(APP_VERSION_HEADER)).toBe(false);
    expect(headersOf(invalid).get(PLATFORM_HEADER)).toBe('android 15');

    const silent = setup((call) => sseText(NOMINAL, call));
    const again = recorder();
    send(silent, again);
    await again.ended;
    expect(headersOf(silent).has(APP_VERSION_HEADER)).toBe(false);
    expect(headersOf(silent).has(PLATFORM_HEADER)).toBe(false);
  });
});

describe('découpage du flux', () => {
  /** Runs the nominal stream cut into chunks of `size` bytes and returns what the handlers saw. */
  async function runInChunks(text: string, size: number): Promise<Recorded[]> {
    const bytes = new TextEncoder().encode(text);
    const harness = setup((call) => {
      const body = fakeBody();
      for (let offset = 0; offset < bytes.length; offset += size) {
        body.push(bytes.slice(offset, offset + size));
      }
      body.close();
      return sseResponse(body, call);
    });
    const rec = recorder();
    send(harness, rec);
    await rec.ended;
    expect(harness.timers.pending()).toBe(0);
    return rec.events;
  }

  it('donne les mêmes événements pour des morceaux de 1 octet jusqu’au flux entier, même au milieu d’un caractère UTF-8', async () => {
    const length = new TextEncoder().encode(NOMINAL).length;
    for (let size = 1; size <= length; size += 1) {
      expect(await runInChunks(NOMINAL, size)).toEqual(NOMINAL_EVENTS);
    }
  });

  it('accepte les fins de ligne CRLF, même coupées entre CR et LF', async () => {
    const crlf = NOMINAL.replaceAll('\n', '\r\n');
    for (const size of [1, 2, 3, 5, 8, 13, crlf.length]) {
      expect(await runInChunks(crlf, size)).toEqual(NOMINAL_EVENTS);
    }
  });

  it('ignore les pings et les types d’événement inconnus', async () => {
    const text =
      PING +
      sse(start) +
      PING +
      'event: future\ndata: {"type":"future","value":1}\n\n' +
      sse(delta('Salut'), done) +
      PING;
    const harness = setup((call) => sseText(text, call));
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['delta', 'Salut'],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('ignore les événements d’outil quand le consommateur ne connaît pas ces gestionnaires', async () => {
    const toolStart: StreamEvent = {
      type: 'tool-start',
      toolCallId: ID,
      label: 'Murphy regarde la météo à Villebidon…',
    };
    const decided: StreamEvent = { type: 'action-decided', action: ACTION };
    const text = sse(start, toolStart, delta('Salut.'), decided, done);
    const harness = setup((call) => sseText(text, call));
    const rec = recorder();
    // Aucun gestionnaire d'outil fourni : la discussion d'avant la tâche 9 doit continuer sans erreur.
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['delta', 'Salut.'],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('ignore les sources quand le consommateur ne connaît pas leur gestionnaire', async () => {
    const sources: StreamEvent = {
      type: 'sources',
      sources: [{ number: 1, url: 'https://meteo.test/', title: 'Prévisions', site: 'meteo.test' }],
    };
    const text = sse(start, sources, delta('Doux [1].'), done);
    const harness = setup((call) => sseText(text, call));
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['delta', 'Doux [1].'],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('transmet la liste complète des sources au gestionnaire fourni', async () => {
    const first = {
      number: 1,
      url: 'https://meteo.test/',
      title: 'Prévisions',
      site: 'meteo.test',
    };
    const second = { number: 2, url: 'https://café.test/', title: 'Le temps', site: 'café.test' };
    const text = sse(
      start,
      { type: 'sources', sources: [first] },
      { type: 'sources', sources: [first, second] },
      done,
    );
    const harness = setup((call) => sseText(text, call));
    const rec = recorder();
    rec.handlers.onSources = (list) => {
      rec.events.push(['sources', list]);
    };
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['sources', [first]],
      ['sources', [first, second]],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('passe l’événement mémoire sans erreur quand le consommateur ne connaît pas son gestionnaire', async () => {
    const memory: StreamEvent = {
      type: 'memory',
      event: { id: ID, kind: 'saved', factId: ID, text: 'Habite à Annecy', undone: false },
    };
    const text = sse(start, memory, delta('Noté.'), done);
    const harness = setup((call) => sseText(text, call));
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['delta', 'Noté.'],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('transmet chaque événement mémoire au gestionnaire fourni, dans l’ordre', async () => {
    const forgotten = {
      id: ID,
      kind: 'forgotten' as const,
      factId: ID,
      text: 'Lit surtout le soir',
      undone: false,
      reason: 'make_room' as const,
      replacedBy: USER_ID,
    };
    const saved = {
      id: ASSISTANT_ID,
      kind: 'saved' as const,
      factId: USER_ID,
      text: 'Joue au tennis le jeudi',
      undone: false,
    };
    const text = sse(
      start,
      { type: 'memory', event: forgotten },
      { type: 'memory', event: saved },
      delta('Noté.'),
      done,
    );
    const harness = setup((call) => sseText(text, call));
    const rec = recorder();
    rec.handlers.onMemory = (event) => {
      rec.events.push(['memory', event]);
    };
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['memory', forgotten],
      ['memory', saved],
      ['delta', 'Noté.'],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('transmet toutes les sources, une discussion citée comprise', async () => {
    const page = { number: 1, url: 'https://meteo.test/', title: 'Prévisions', site: 'meteo.test' };
    const discussion = {
      kind: 'conversation' as const,
      number: 2,
      conversationId: ID,
      messageId: ID,
      title: 'Recette du far breton',
      date: '2026-11-12T18:30:00.000Z',
    };
    const text = sse(start, { type: 'sources', sources: [page, discussion] }, done);
    const harness = setup((call) => sseText(text, call));
    const rec = recorder();
    rec.handlers.onSources = (list) => {
      rec.events.push(['sources', list]);
    };
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['sources', [page, discussion]],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('transmet le nom de l’outil et l’issue de son résultat', async () => {
    const SECOND = '5e1f0c2a-7b3d-4c8e-9a6f-000000000002';
    const text = sse(
      start,
      { type: 'tool-start', toolCallId: ID, tool: 'web_search', label: 'cherche « crêpes »' },
      {
        type: 'tool-result',
        toolCallId: ID,
        tool: 'web_search',
        label: 'n’a pas pu chercher « crêpes »',
        state: 'failed',
      },
      {
        type: 'tool-result',
        toolCallId: SECOND,
        tool: 'datetime',
        label: 'a regardé l’heure',
        state: 'done',
      },
      done,
    );
    const harness = setup((call) => sseText(text, call));
    const rec = recorder();
    rec.handlers.onToolStart = (event) => {
      rec.events.push(['tool-start', event]);
    };
    rec.handlers.onToolResult = (event) => {
      rec.events.push(['tool-result', event]);
    };
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['tool-start', { toolCallId: ID, tool: 'web_search', label: 'cherche « crêpes »' }],
      [
        'tool-result',
        {
          toolCallId: ID,
          tool: 'web_search',
          label: 'n’a pas pu chercher « crêpes »',
          state: 'failed',
        },
      ],
      [
        'tool-result',
        { toolCallId: SECOND, tool: 'datetime', label: 'a regardé l’heure', state: 'done' },
      ],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('transmet la ligne des arguments d’un outil d’un service (detail, #480)', async () => {
    const TOOL = 'notes_de_test__notes_search';
    const text = sse(
      start,
      {
        type: 'tool-start',
        toolCallId: ID,
        tool: TOOL,
        label: 'utilise notes_search (Notes de test)',
        detail: 'query : vélo',
      },
      {
        type: 'tool-result',
        toolCallId: ID,
        tool: TOOL,
        label: 'a utilisé notes_search · Notes de test',
        state: 'done',
        detail: 'query : vélo',
      },
      done,
    );
    const harness = setup((call) => sseText(text, call));
    const rec = recorder();
    rec.handlers.onToolStart = (event) => {
      rec.events.push(['tool-start', event]);
    };
    rec.handlers.onToolResult = (event) => {
      rec.events.push(['tool-result', event]);
    };
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      [
        'tool-start',
        {
          toolCallId: ID,
          tool: TOOL,
          label: 'utilise notes_search (Notes de test)',
          detail: 'query : vélo',
        },
      ],
      [
        'tool-result',
        {
          toolCallId: ID,
          tool: TOOL,
          label: 'a utilisé notes_search · Notes de test',
          state: 'done',
          detail: 'query : vélo',
        },
      ],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('transmet les cartes d’un rappel et d’un minuteur avec leur résultat (#283)', async () => {
    const SECOND = '5e1f0c2a-7b3d-4c8e-9a6f-000000000002';
    const reminder = reminderCard();
    const timer = timerCard();
    const text = sse(
      start,
      { type: 'tool-result', toolCallId: ID, tool: 'reminders', label: 'a créé', reminder },
      { type: 'tool-result', toolCallId: SECOND, tool: 'timers', label: 'a lancé', timer },
      done,
    );
    const harness = setup((call) => sseText(text, call));
    const rec = recorder();
    rec.handlers.onToolResult = (event) => {
      rec.events.push(['tool-result', event]);
    };
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['tool-result', { toolCallId: ID, tool: 'reminders', label: 'a créé', reminder }],
      ['tool-result', { toolCallId: SECOND, tool: 'timers', label: 'a lancé', timer }],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('transmet la carte des mails avec son résultat (#441)', async () => {
    const mail = mailShowCard();
    const text = sse(
      start,
      { type: 'tool-result', toolCallId: ID, tool: 'gmail_show', label: 'a montré', mail },
      done,
    );
    const harness = setup((call) => sseText(text, call));
    const rec = recorder();
    rec.handlers.onToolResult = (event) => {
      rec.events.push(['tool-result', event]);
    };
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['tool-result', { toolCallId: ID, tool: 'gmail_show', label: 'a montré', mail }],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('transmet la carte du carnet de recettes avec son résultat (#587)', async () => {
    const recipe = { action: 'found' as const, recipes: [recipeSummary(1)] };
    const text = sse(
      start,
      { type: 'tool-result', toolCallId: ID, tool: 'recipes', label: 'a cherché', recipe },
      done,
    );
    const harness = setup((call) => sseText(text, call));
    const rec = recorder();
    rec.handlers.onToolResult = (event) => {
      rec.events.push(['tool-result', event]);
    };
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['tool-result', { toolCallId: ID, tool: 'recipes', label: 'a cherché', recipe }],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('transmet la carte de la semaine des repas avec son résultat (#602)', async () => {
    const meal = {
      action: 'shopping' as const,
      start: '2027-01-04',
      from: '2027-01-04',
      meals: 5,
      needs: 9,
    };
    const text = sse(
      start,
      { type: 'tool-result', toolCallId: ID, tool: 'meals', label: 'a compté', meal },
      done,
    );
    const harness = setup((call) => sseText(text, call));
    const rec = recorder();
    rec.handlers.onToolResult = (event) => {
      rec.events.push(['tool-result', event]);
    };
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['tool-result', { toolCallId: ID, tool: 'meals', label: 'a compté', meal }],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('transmet les événements d’outil au gestionnaire fourni', async () => {
    const toolStart: StreamEvent = {
      type: 'tool-start',
      toolCallId: ID,
      label: 'Murphy regarde la météo à Villebidon…',
    };
    const toolResult: StreamEvent = { type: 'tool-result', toolCallId: ID, label: 'a regardé' };
    const proposed: StreamEvent = { type: 'action-proposed', action: ACTION };
    const confirmed: Action = { ...ACTION, state: 'done', result: { label: 'Rendez-vous ajouté' } };
    const decided: StreamEvent = { type: 'action-decided', action: confirmed };
    const text = sse(start, toolStart, toolResult, proposed, decided, delta('Voilà.'), done);
    const harness = setup((call) => sseText(text, call));
    const rec = recorder();
    rec.handlers.onToolStart = (event) => {
      rec.events.push(['tool-start', event]);
    };
    rec.handlers.onToolResult = (event) => {
      rec.events.push(['tool-result', event]);
    };
    rec.handlers.onActionProposed = (event) => {
      rec.events.push(['action-proposed', event]);
    };
    rec.handlers.onActionDecided = (event) => {
      rec.events.push(['action-decided', event]);
    };
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['tool-start', { toolCallId: ID, label: 'Murphy regarde la météo à Villebidon…' }],
      ['tool-result', { toolCallId: ID, label: 'a regardé' }],
      ['action-proposed', ACTION],
      ['action-decided', confirmed],
      ['delta', 'Voilà.'],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('lit un dernier bloc qui n’est pas suivi d’une ligne vide', async () => {
    const text = sse(start, done) + 'event: title\ndata: {"type":"title","title":"Crêpes"}\n';
    const harness = setup((call) => sseText(text, call));
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['done', ASSISTANT_ID],
      ['title', 'Crêpes'],
      ['end', 'done'],
    ]);
  });

  it.each([
    ['du JSON coupé', 'data: {"type":"delta","te'],
    ['un événement connu incomplet', 'data: {"type":"start","userMessageId":"40411e6d"}'],
  ])('abandonne un dernier événement tronqué (%s) : cut, sans erreur', async (_name, truncated) => {
    const harness = setup((call) => sseText(sse(start, delta('Je ')) + truncated, call));
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['delta', 'Je '],
      ['end', 'cut'],
    ]);
  });

  it('abandonne un dernier événement tronqué au milieu d’un caractère UTF-8', async () => {
    const bytes = new TextEncoder().encode(sse(start) + 'data: {"type":"delta","text":"é');
    const harness = setup((call) => {
      const body = fakeBody();
      // The stream ends after the first byte of « é ».
      body.push(bytes.slice(0, bytes.length - 1));
      body.close();
      return sseResponse(body, call);
    });
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['end', 'cut'],
    ]);
  });

  it('vide le décodeur à la fin : un octet UTF-8 incomplet après le JSON rend le dernier bloc illisible', async () => {
    const harness = setup((call) => {
      const body = fakeBody();
      body.push(sse(start) + 'data: {"type":"delta","text":"Je "}');
      // First byte of « é », never completed.
      body.push(new Uint8Array([0xc3]));
      body.close();
      return sseResponse(body, call);
    });
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['end', 'cut'],
    ]);
  });
});

describe('erreurs dans le flux', () => {
  it.each([
    ['llm_error', 'Murphy a rencontré un problème. Réessaie.'],
    ['llm_timeout', 'Murphy ne répond pas. Réessaie.'],
    ['interrupted', 'La réponse a été interrompue.'],
    ['internal', 'Erreur interne du serveur.'],
    ['invalid_request', 'Requête invalide.'],
    ['not_found', 'Conversation introuvable.'],
    ['unauthorized', "Code d'accès incorrect."],
  ] as const)('transmet le code %s tel quel', async (code, message) => {
    const harness = setup((call) => sseText(sse(start, { type: 'error', code, message }), call));
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['error', { code, message }],
      ['end', 'error'],
    ]);
  });

  it('transmet un error après des deltas, puis onEnd("error"), et abandonne la requête', async () => {
    const body = fakeBody();
    const harness = setup((call) => sseResponse(body, call));
    const rec = recorder();
    send(harness, rec);
    body.push(
      sse(start, delta('Je '), {
        type: 'error',
        code: 'interrupted',
        message: 'La réponse a été interrompue.',
      }) + sse(delta('ignoré')),
    );
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['delta', 'Je '],
      ['error', { code: 'interrupted', message: 'La réponse a été interrompue.' }],
      ['end', 'error'],
    ]);
    expect(harness.calls[0]?.init.signal?.aborted).toBe(true);
  });

  it.each([
    ['du JSON invalide', 'data: {pas du json\n\n'],
    ['un événement connu mal formé', 'data: {"type":"start","userMessageId":"x"}\n\n'],
  ])(
    'abandonne sur un bloc illisible (%s) : internal « Réponse illisible du serveur. »',
    async (_name, block) => {
      const body = fakeBody();
      const harness = setup((call) => sseResponse(body, call));
      const rec = recorder();
      send(harness, rec);
      body.push(sse(start) + block + sse(delta('ignoré')));
      await expectEnd(rec, harness, [
        ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
        ['error', { code: 'internal', message: 'Réponse illisible du serveur.' }],
        ['end', 'error'],
      ]);
      expect(harness.calls[0]?.init.signal?.aborted).toBe(true);
    },
  );

  it.each([
    ['un bloc illisible', 'data: {pas du json\n\n'],
    ['un error', sse({ type: 'error', code: 'internal', message: 'Erreur interne du serveur.' })],
  ])('après done, %s n’est pas une erreur : onEnd("done")', async (_name, block) => {
    const body = fakeBody();
    const harness = setup((call) => sseResponse(body, call));
    const rec = recorder();
    send(harness, rec);
    body.push(sse(start, delta('Fini.'), done) + block);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['delta', 'Fini.'],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
    expect(harness.calls[0]?.init.signal?.aborted).toBe(true);
  });
});

describe('fin du flux', () => {
  it('une fermeture avant done donne cut', async () => {
    const harness = setup((call) => sseText(sse(start, delta('Je ')), call));
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['delta', 'Je '],
      ['end', 'cut'],
    ]);
  });

  it('une fermeture sans aucun événement donne cut', async () => {
    const harness = setup((call) => sseText('', call));
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [['end', 'cut']]);
  });

  it('une fermeture après done, sans title, donne done', async () => {
    const harness = setup((call) => sseText(sse(start, delta('Fini.'), done), call));
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['delta', 'Fini.'],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('une coupure du réseau avant done donne cut', async () => {
    const body = fakeBody();
    const harness = setup((call) => sseResponse(body, call));
    const rec = recorder();
    send(harness, rec);
    body.push(sse(start, delta('Je ')));
    await flush();
    body.fail();
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['delta', 'Je '],
      ['end', 'cut'],
    ]);
  });

  it('une coupure du réseau après done donne done', async () => {
    const body = fakeBody();
    const harness = setup((call) => sseResponse(body, call));
    const rec = recorder();
    send(harness, rec);
    body.push(sse(start, done));
    await flush();
    body.fail();
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });
});

describe('stop()', () => {
  it('avant la réponse du serveur : abandonne la requête et donne stopped', async () => {
    const harness = setup(hangUntilAborted);
    const rec = recorder();
    const stream = send(harness, rec);
    await waitForCalls(harness, 1);
    stream.stop();
    await expectEnd(rec, harness, [['end', 'stopped']]);
    expect(harness.calls[0]?.init.signal?.aborted).toBe(true);
  });

  it('appelé tout de suite : aucune requête ne part, et donne stopped', async () => {
    const harness = setup((call) => sseText(NOMINAL, call));
    const rec = recorder();
    send(harness, rec).stop();
    await expectEnd(rec, harness, [['end', 'stopped']]);
    expect(harness.calls).toHaveLength(0);
  });

  it('avant start, flux ouvert : donne stopped, et un start tardif est ignoré', async () => {
    const body = fakeBody();
    const harness = setup((call) => sseResponse(body, call));
    const rec = recorder();
    const stream = send(harness, rec);
    await waitForCalls(harness, 1);
    await flush();
    stream.stop();
    body.push(sse(start));
    await expectEnd(rec, harness, [['end', 'stopped']]);
  });

  it('pendant le flux : donne stopped, annule la lecture, et ignore les morceaux tardifs', async () => {
    const body = fakeBody();
    // Not tied to the request: only the client's own cancel can end this stream.
    const harness = setup(() => sseResponse(body));
    const rec = recorder();
    const stream = send(harness, rec);
    body.push(sse(start, delta('Je ')));
    for (let i = 0; i < 50 && rec.events.length < 2; i += 1) await flush();
    stream.stop();
    body.push(sse(delta('tard'), done));
    // The cancel crosses the Response's own stream before reaching the source.
    await flush();
    expect(body.cancelled()).toBe(true);
    body.push(sse(delta('encore plus tard')));
    body.close();
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['delta', 'Je '],
      ['end', 'stopped'],
    ]);
    expect(body.cancelled()).toBe(true);
    expect(harness.calls[0]?.init.signal?.aborted).toBe(true);
  });

  it('ignore un morceau que le lecteur livre encore après l’annulation', async () => {
    const chunks = [new TextEncoder().encode(sse(start))];
    let late: () => void = () => undefined;
    // A reader that does not honour its own cancel: a late chunk still comes out.
    const reader = {
      read: () =>
        new Promise<ReadableStreamReadResult<Uint8Array>>((resolve) => {
          const value = chunks.shift();
          if (value !== undefined) {
            resolve({ done: false, value });
          } else {
            late = () => {
              resolve({ done: false, value: new TextEncoder().encode(sse(delta('tard'))) });
            };
          }
        }),
      cancel: () => Promise.resolve(),
    };
    const response = {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': SSE_TYPE }),
      body: { getReader: () => reader },
    } as unknown as Response;
    const harness = setup(() => response);
    const rec = recorder();
    const stream = send(harness, rec);
    for (let i = 0; i < 50 && rec.events.length < 1; i += 1) await flush();
    stream.stop();
    late();
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['end', 'stopped'],
    ]);
  });

  it('après done, en attendant le titre : donne done', async () => {
    const body = fakeBody();
    const harness = setup((call) => sseResponse(body, call));
    const rec = recorder();
    const stream = send(harness, rec);
    body.push(sse(start, done));
    for (let i = 0; i < 50 && rec.events.length < 2; i += 1) await flush();
    stream.stop();
    body.push(sse({ type: 'title', title: 'Trop tard' }));
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('après la fin : sans effet', async () => {
    const harness = setup((call) => sseText(NOMINAL, call));
    const rec = recorder();
    const stream = send(harness, rec);
    await rec.ended;
    stream.stop();
    await expectEnd(rec, harness, NOMINAL_EVENTS);
  });

  it('depuis un gestionnaire : les événements suivants du même morceau ne sont pas transmis', async () => {
    const harness = setup((call) => sseText(NOMINAL, call));
    let stop: () => void = () => undefined;
    const rec = recorder(([name]) => {
      if (name === 'delta') stop();
    });
    const stream = send(harness, rec);
    stop = () => {
      stream.stop();
    };
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['delta', 'Bonjour ! '],
      ['end', 'stopped'],
    ]);
  });

  it('une réponse qui arrive malgré l’abandon est ignorée, sans délai laissé en route', async () => {
    let answer: (response: Response) => void = () => undefined;
    // This fetch ignores the abort: the answer still comes after the stop.
    const harness = setup(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const rec = recorder();
    const stream = send(harness, rec);
    await waitForCalls(harness, 1);
    stream.stop();
    answer(sseText(NOMINAL));
    await expectEnd(rec, harness, [['end', 'stopped']]);
  });

  it('pendant la lecture du corps d’une 409 : ni attente, ni deuxième requête', async () => {
    const body = fakeBody();
    const harness = setup(
      () => new Response(body.stream, { status: 409, headers: { 'content-type': JSON_TYPE } }),
    );
    const rec = recorder();
    const stream = send(harness, rec);
    await waitForCalls(harness, 1);
    await flush();
    stream.stop();
    body.push(
      JSON.stringify({ error: { code: 'conflict', message: 'Une réponse est déjà en cours.' } }),
    );
    body.close();
    await expectEnd(rec, harness, [['end', 'stopped']]);
    expect(harness.sleeps).toEqual([]);
    expect(harness.calls).toHaveLength(1);
  });

  it('pendant l’attente après une 409 : aucune deuxième requête', async () => {
    let wake: () => void = () => undefined;
    const harness = setup(conflict, {
      sleep: () =>
        new Promise((resolve) => {
          wake = resolve;
        }),
    });
    const rec = recorder();
    const stream = send(harness, rec);
    for (let i = 0; i < 50 && harness.sleeps.length === 0; i += 1) await flush();
    expect(harness.sleeps).toEqual([300]);
    stream.stop();
    wake();
    await expectEnd(rec, harness, [['end', 'stopped']]);
    expect(harness.calls).toHaveLength(1);
  });
});

describe('réponses 409', () => {
  it('une 409 puis un succès : deux requêtes identiques, 300 ms d’attente, puis le flux', async () => {
    const harness = setup((call, index) => (index === 0 ? conflict() : sseText(NOMINAL, call)));
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, NOMINAL_EVENTS);
    expect(harness.sleeps).toEqual([300]);
    expect(harness.calls).toHaveLength(2);
    expect(harness.calls[1]?.url).toBe(MESSAGES_URL);
    expect(harness.calls[1]?.init.body).toBe(harness.calls[0]?.init.body);
  });

  it('deux 409 de suite : l’erreur du serveur, sans troisième requête', async () => {
    const harness = setup(conflict);
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      [
        'failure',
        {
          kind: 'server',
          status: 409,
          code: 'conflict',
          message: 'Une réponse est déjà en cours.',
        },
      ],
      ['end', 'error'],
    ]);
    expect(harness.calls).toHaveLength(2);
    expect(harness.sleeps).toEqual([300]);
  });

  it('une 409 sur une reprise est aussi retentée', async () => {
    const harness = setup((call, index) =>
      index === 0 ? envelope(409, 'conflict', 'Rien à réessayer.') : sseText(NOMINAL, call),
    );
    const rec = recorder();
    retryLastReply(harness.deps, ID, rec.handlers);
    await expectEnd(rec, harness, NOMINAL_EVENTS);
    expect(harness.calls.map((call) => call.url)).toEqual([
      `${MESSAGES_URL}/retry`,
      `${MESSAGES_URL}/retry`,
    ]);
  });

  it('une 409 sans l’enveloppe d’erreur est aussi retentée', async () => {
    const harness = setup((call, index) =>
      index === 0 ? new Response('', { status: 409 }) : sseText(NOMINAL, call),
    );
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, NOMINAL_EVENTS);
  });

  it('la deuxième tentative a son propre délai de connexion, et aucun délai ne court pendant l’attente', async () => {
    let wake: () => void = () => undefined;
    const harness = setup((call, index) => (index === 0 ? conflict() : hangUntilAborted(call)), {
      sleep: () =>
        new Promise((resolve) => {
          wake = resolve;
        }),
    });
    const rec = recorder();
    send(harness, rec);
    for (let i = 0; i < 50 && harness.sleeps.length === 0; i += 1) await flush();
    expect(harness.timers.pending()).toBe(0);
    wake();
    await waitForCalls(harness, 2);
    harness.timers.advance(14_999);
    await flush();
    expect(rec.events).toEqual([]);
    harness.timers.advance(1);
    await expectEnd(rec, harness, [
      ['failure', { kind: 'offline' }],
      ['end', 'error'],
    ]);
  });
});

describe('réponses avant le flux', () => {
  it('une 401 donne unauthorized', async () => {
    const harness = setup(() => envelope(401, 'unauthorized', "Code d'accès incorrect."));
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, unauthorizedEnd);
  });

  it('une 401 sans corps donne unauthorized', async () => {
    const harness = setup(() => new Response(null, { status: 401 }));
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, unauthorizedEnd);
  });

  it('une 404 avec l’enveloppe donne not_found', async () => {
    const harness = setup(() => envelope(404, 'not_found', 'Conversation introuvable.'));
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['failure', { kind: 'not_found' }],
      ['end', 'error'],
    ]);
  });

  it('une 400 donne server avec le message français, sans jamais le code d’accès', async () => {
    const harness = setup(() => envelope(400, 'invalid_request', `Requête invalide ${TOKEN}`));
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      [
        'failure',
        { kind: 'server', status: 400, code: 'invalid_request', message: 'Requête invalide ••••' },
      ],
      ['end', 'error'],
    ]);
  });

  it('une 503 sans l’enveloppe (arrêt du serveur) donne offline', async () => {
    const harness = setup(() =>
      json({ error: 'Service Unavailable', message: 'Service Unavailable', statusCode: 503 }, 503),
    );
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['failure', { kind: 'offline' }],
      ['end', 'error'],
    ]);
  });

  it('un succès qui n’est pas du SSE donne invalid-response', async () => {
    const harness = setup(() => json({ ok: true }, 200));
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['failure', { kind: 'invalid-response' }],
      ['end', 'error'],
    ]);
  });

  it('un succès SSE sans corps donne invalid-response', async () => {
    const harness = setup(
      () => new Response(null, { status: 200, headers: { 'content-type': SSE_TYPE } }),
    );
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['failure', { kind: 'invalid-response' }],
      ['end', 'error'],
    ]);
  });

  it('un statut d’échec avec le type SSE suit les règles des erreurs', async () => {
    const harness = setup(
      () => new Response(sse(start), { status: 500, headers: { 'content-type': SSE_TYPE } }),
    );
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['failure', { kind: 'offline' }],
      ['end', 'error'],
    ]);
  });

  it('une erreur réseau donne offline', async () => {
    const harness = setup(() => {
      throw new TypeError(`Network request failed ${TOKEN}`);
    });
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['failure', { kind: 'offline' }],
      ['end', 'error'],
    ]);
  });

  it('une coupure pendant la lecture d’une réponse d’erreur donne offline', async () => {
    const body = fakeBody();
    const harness = setup(
      () => new Response(body.stream, { status: 400, headers: { 'content-type': JSON_TYPE } }),
    );
    const rec = recorder();
    send(harness, rec);
    await waitForCalls(harness, 1);
    await flush();
    body.fail();
    await expectEnd(rec, harness, [
      ['failure', { kind: 'offline' }],
      ['end', 'error'],
    ]);
  });

  it('des réglages illisibles donnent offline, sans requête', async () => {
    const harness = setup((call) => sseText(NOMINAL, call), {
      settings: () => {
        throw new Error(`stockage illisible ${TOKEN}`);
      },
    });
    const rec = recorder();
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['failure', { kind: 'offline' }],
      ['end', 'error'],
    ]);
    expect(harness.calls).toHaveLength(0);
  });

  it('n’appelle aucun gestionnaire pendant l’appel lui-même', () => {
    const harness = setup((call) => sseText(NOMINAL, call), {
      settings: () => {
        throw new Error('stockage illisible');
      },
    });
    const rec = recorder();
    send(harness, rec);
    expect(rec.events).toEqual([]);
  });
});

describe('délais', () => {
  it('sans en-têtes au bout de 15 s : abandon et offline', async () => {
    const harness = setup(hangUntilAborted);
    const rec = recorder();
    send(harness, rec);
    await waitForCalls(harness, 1);
    harness.timers.advance(14_999);
    await flush();
    expect(rec.events).toEqual([]);
    harness.timers.advance(1);
    await expectEnd(rec, harness, [
      ['failure', { kind: 'offline' }],
      ['end', 'error'],
    ]);
    expect(harness.calls[0]?.init.signal?.aborted).toBe(true);
  });

  it('le délai de connexion se règle avec connectTimeoutMs', async () => {
    const harness = setup(hangUntilAborted, { connectTimeoutMs: 1000 });
    const rec = recorder();
    send(harness, rec);
    await waitForCalls(harness, 1);
    harness.timers.advance(999);
    await flush();
    expect(rec.events).toEqual([]);
    harness.timers.advance(1);
    await expectEnd(rec, harness, [
      ['failure', { kind: 'offline' }],
      ['end', 'error'],
    ]);
  });

  it('le délai de connexion couvre la lecture du corps d’une réponse d’erreur', async () => {
    const body = fakeBody();
    const harness = setup(
      () => new Response(body.stream, { status: 400, headers: { 'content-type': JSON_TYPE } }),
    );
    const rec = recorder();
    send(harness, rec);
    await waitForCalls(harness, 1);
    await flush();
    harness.timers.advance(15_000);
    await expectEnd(rec, harness, [
      ['failure', { kind: 'offline' }],
      ['end', 'error'],
    ]);
  });

  it('le délai de connexion s’arrête quand le flux s’ouvre', async () => {
    const body = fakeBody();
    const harness = setup((call) => sseResponse(body, call));
    const rec = recorder();
    send(harness, rec);
    body.push(sse(start));
    for (let i = 0; i < 50 && rec.events.length < 1; i += 1) await flush();
    harness.timers.advance(15_000);
    await flush();
    expect(rec.events).toEqual([
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
    ]);
    expect(harness.timers.pending()).toBe(1);
  });

  it('rien pendant 45 s : abandon et cut', async () => {
    const body = fakeBody();
    const harness = setup((call) => sseResponse(body, call));
    const rec = recorder();
    send(harness, rec);
    body.push(sse(start));
    for (let i = 0; i < 50 && rec.events.length < 1; i += 1) await flush();
    harness.timers.advance(44_999);
    await flush();
    expect(rec.events).toHaveLength(1);
    harness.timers.advance(1);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['end', 'cut'],
    ]);
    expect(harness.calls[0]?.init.signal?.aborted).toBe(true);
  });

  it('le délai d’inactivité court dès l’ouverture du flux, avant tout octet', async () => {
    const body = fakeBody();
    const harness = setup((call) => sseResponse(body, call));
    const rec = recorder();
    send(harness, rec);
    await waitForCalls(harness, 1);
    await flush();
    harness.timers.advance(45_000);
    await expectEnd(rec, harness, [['end', 'cut']]);
  });

  it('chaque morceau reçu, ping compris, relance le délai d’inactivité', async () => {
    const body = fakeBody();
    const harness = setup((call) => sseResponse(body, call));
    const rec = recorder();
    send(harness, rec);
    body.push(sse(start));
    for (let i = 0; i < 50 && rec.events.length < 1; i += 1) await flush();
    harness.timers.advance(40_000);
    body.push(PING);
    await flush();
    harness.timers.advance(44_999);
    await flush();
    expect(rec.events).toHaveLength(1);
    harness.timers.advance(1);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['end', 'cut'],
    ]);
  });

  it('une inactivité après done donne done', async () => {
    const body = fakeBody();
    const harness = setup((call) => sseResponse(body, call));
    const rec = recorder();
    send(harness, rec);
    body.push(sse(start, done));
    for (let i = 0; i < 50 && rec.events.length < 2; i += 1) await flush();
    harness.timers.advance(45_000);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['done', ASSISTANT_ID],
      ['end', 'done'],
    ]);
  });

  it('le délai d’inactivité se règle avec idleTimeoutMs', async () => {
    const body = fakeBody();
    const harness = setup((call) => sseResponse(body, call), { idleTimeoutMs: 2000 });
    const rec = recorder();
    send(harness, rec);
    body.push(sse(start));
    for (let i = 0; i < 50 && rec.events.length < 1; i += 1) await flush();
    harness.timers.advance(1999);
    await flush();
    expect(rec.events).toHaveLength(1);
    harness.timers.advance(1);
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['end', 'cut'],
    ]);
  });
});

/**
 * A bug in a handler must not leave the request open, a timer pending or a promise rejected
 * without a handler: Jest fails a test on an unhandled rejection.
 */
describe('gestionnaires qui lèvent une erreur', () => {
  /** Throws from inside the handler named `name`, right after it is recorded. */
  function throwingOn(name: Recorded[0]) {
    return ([recorded]: Recorded) => {
      if (recorded === name) throw new Error(`bogue dans le gestionnaire ${name}`);
    };
  }

  it.each([
    [
      'start',
      [['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }]] as Recorded[],
    ],
    [
      'delta',
      [
        ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
        ['delta', 'Je '],
      ] as Recorded[],
    ],
  ] as const)(
    'un gestionnaire de %s qui lève donne cut une seule fois, requête abandonnée, sans délai en attente',
    async (name, before) => {
      const body = fakeBody();
      const harness = setup((call) => sseResponse(body, call));
      const rec = recorder(throwingOn(name));
      send(harness, rec);
      body.push(sse(start, delta('Je '), delta('ignoré')));
      await expectEnd(rec, harness, [...before, ['end', 'cut']]);
      expect(harness.calls[0]?.init.signal?.aborted).toBe(true);
    },
  );

  it('un onFailure qui lève donne quand même onEnd("error")', async () => {
    const harness = setup(() => {
      throw new TypeError('Network request failed');
    });
    const rec = recorder(throwingOn('failure'));
    send(harness, rec);
    await expectEnd(rec, harness, [
      ['failure', { kind: 'offline' }],
      ['end', 'error'],
    ]);
  });

  it('un onError qui lève donne quand même onEnd("error"), requête abandonnée', async () => {
    const body = fakeBody();
    const harness = setup((call) => sseResponse(body, call));
    const rec = recorder(throwingOn('error'));
    send(harness, rec);
    body.push(sse(start, { type: 'error', code: 'llm_error', message: 'Échec.' }));
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['error', { code: 'llm_error', message: 'Échec.' }],
      ['end', 'error'],
    ]);
    expect(harness.calls[0]?.init.signal?.aborted).toBe(true);
  });

  it('un onEnd qui lève ne laisse aucune promesse rejetée', async () => {
    const harness = setup((call) => sseText(NOMINAL, call));
    const rec = recorder(throwingOn('end'));
    send(harness, rec);
    await expectEnd(rec, harness, NOMINAL_EVENTS);
  });

  it('un onEnd qui lève après un onStart qui lève ne laisse aucune promesse rejetée', async () => {
    const body = fakeBody();
    const harness = setup((call) => sseResponse(body, call));
    const rec = recorder((event) => {
      if (event[0] === 'start' || event[0] === 'end') throw new Error('bogue');
    });
    send(harness, rec);
    body.push(sse(start));
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['end', 'cut'],
    ]);
  });

  it('un onFailure qui lève sur le délai de connexion ne fait pas lever la minuterie', async () => {
    const harness = setup(hangUntilAborted);
    const rec = recorder(throwingOn('failure'));
    send(harness, rec);
    await waitForCalls(harness, 1);
    expect(() => {
      harness.timers.advance(15_000);
    }).not.toThrow();
    await expectEnd(rec, harness, [
      ['failure', { kind: 'offline' }],
      ['end', 'error'],
    ]);
    expect(harness.calls[0]?.init.signal?.aborted).toBe(true);
  });

  it('un onEnd qui lève sur le délai d’inactivité ne fait pas lever la minuterie', async () => {
    const body = fakeBody();
    const harness = setup((call) => sseResponse(body, call));
    const rec = recorder(throwingOn('end'));
    send(harness, rec);
    body.push(sse(start));
    for (let i = 0; i < 50 && rec.events.length < 1; i += 1) await flush();
    expect(() => {
      harness.timers.advance(45_000);
    }).not.toThrow();
    await expectEnd(rec, harness, [
      ['start', { userMessageId: USER_ID, assistantMessageId: ASSISTANT_ID }],
      ['end', 'cut'],
    ]);
    expect(harness.calls[0]?.init.signal?.aborted).toBe(true);
  });
});

describe('startAppTurn', () => {
  it('envoie le motif du tour, sans texte, et transmet le flux sans message du propriétaire', async () => {
    const turnStart: StreamEvent = { type: 'start', assistantMessageId: ASSISTANT_ID };
    const harness = setup((call) => sseText(sse(turnStart, delta('Bravo.'), done), call));
    const rec = recorder();
    startAppTurn(harness.deps, ID, { reason: 'week-review' }, rec.handlers);
    await rec.ended;
    const [call] = harness.calls;
    expect(call?.url).toBe(`${BASE}/conversations/${ID}/training-turn`);
    expect(call?.init.method).toBe('POST');
    expect(call?.init.body).toBe(JSON.stringify({ reason: 'week-review' }));
    expect(rec.events[0]).toEqual(['start', { assistantMessageId: ASSISTANT_ID }]);
  });

  it('lance le briefing du matin sur sa route, sans corps : le jour est celui de la discussion (#386)', async () => {
    const turnStart: StreamEvent = { type: 'start', assistantMessageId: ASSISTANT_ID };
    const harness = setup((call) => sseText(sse(turnStart, delta('**Agenda**'), done), call));
    const rec = recorder();
    startAppTurn(harness.deps, ID, { reason: 'briefing' }, rec.handlers);
    await rec.ended;
    const [call] = harness.calls;
    expect(call?.url).toBe(`${BASE}/conversations/${ID}/briefing-turn`);
    expect(call?.init.method).toBe('POST');
    expect(call?.init.body).toBeUndefined();
    expect(rec.events[0]).toEqual(['start', { assistantMessageId: ASSISTANT_ID }]);
  });

  it('lance le tour des mails importants sur sa route, sans corps : le lot est celui de la discussion (#443)', async () => {
    const turnStart: StreamEvent = { type: 'start', assistantMessageId: ASSISTANT_ID };
    const harness = setup((call) => sseText(sse(turnStart, delta('La banque'), done), call));
    const rec = recorder();
    startAppTurn(harness.deps, ID, { reason: 'mail' }, rec.handlers);
    await rec.ended;
    const [call] = harness.calls;
    expect(call?.url).toBe(`${BASE}/conversations/${ID}/mail-turn`);
    expect(call?.init.method).toBe('POST');
    expect(call?.init.body).toBeUndefined();
    expect(rec.events[0]).toEqual(['start', { assistantMessageId: ASSISTANT_ID }]);
  });

  it('lance la suite d’une carte d’un service sur sa route, avec la carte seule (#499)', async () => {
    const turnStart: StreamEvent = { type: 'start', assistantMessageId: ASSISTANT_ID };
    const harness = setup((call) => sseText(sse(turnStart, delta('C’est fait'), done), call));
    const rec = recorder();
    startAppTurn(
      harness.deps,
      ID,
      { reason: 'action-decided', actionId: ASSISTANT_ID },
      rec.handlers,
    );
    await rec.ended;
    const [call] = harness.calls;
    expect(call?.url).toBe(`${BASE}/conversations/${ID}/action-turn`);
    expect(call?.init.method).toBe('POST');
    expect(call?.init.body).toBe(JSON.stringify({ actionId: ASSISTANT_ID }));
    expect(rec.events[0]).toEqual(['start', { assistantMessageId: ASSISTANT_ID }]);
  });
});
