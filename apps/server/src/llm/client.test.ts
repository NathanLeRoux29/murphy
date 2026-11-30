import { tracingChannel } from 'node:diagnostics_channel';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { Config } from '../config.js';
import { closedPortUrl, startFakeLlm, type FakeLlm } from '../../test/fakeLlm.js';
import {
  createLlmClient,
  LlmError,
  type ChatMessage,
  type LlmChunk,
  type LlmClient,
  type LlmErrorKind,
} from './client.js';

const API_KEY = 'cle-de-test-murphy';
const MODEL = 'modele-de-test';
const INSTRUCTIONS = 'Tu es un assistant de test.';
const PRIVATE_TEXT = 'tarte-au-citron-de-mamie';
const HISTORY: ChatMessage[] = [
  { role: 'user', content: 'Bonjour' },
  { role: 'assistant', content: 'Bonjour ! Que puis-je faire ?' },
  { role: 'user', content: `Garde ma recette : ${PRIVATE_TEXT}` },
];

let fake: FakeLlm;
let client: LlmClient;
let outputSpies: MockInstance[];

function configFor(baseUrl: string): Config['llm'] {
  return { baseUrl, apiKey: API_KEY, model: MODEL, idleTimeoutMs: 60_000 };
}

beforeEach(async () => {
  fake = await startFakeLlm();
  client = createLlmClient(configFor(fake.baseUrl));
  outputSpies = [
    vi.spyOn(console, 'error').mockImplementation(() => undefined),
    vi.spyOn(console, 'warn').mockImplementation(() => undefined),
    vi.spyOn(console, 'log').mockImplementation(() => undefined),
    vi.spyOn(console, 'info').mockImplementation(() => undefined),
    vi.spyOn(console, 'debug').mockImplementation(() => undefined),
    vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined),
  ];
});

afterEach(async () => {
  const calls = outputSpies.map((spy) => spy.mock.calls.length);
  vi.restoreAllMocks();
  await fake.close();
  // The SDK must stay silent in every scenario: its errors carry the URL and the messages.
  expect(calls).toEqual([0, 0, 0, 0, 0, 0]);
});

function signal(): AbortSignal {
  return new AbortController().signal;
}

/** Iterates to the end and returns what was received, plus what was thrown. */
async function consume(
  iterable: AsyncIterable<LlmChunk>,
): Promise<{ chunks: LlmChunk[]; error: unknown }> {
  const chunks: LlmChunk[] = [];
  try {
    for await (const chunk of iterable) chunks.push(chunk);
  } catch (error) {
    return { chunks, error };
  }
  return { chunks, error: undefined };
}

function streamHistory(
  target: LlmClient = client,
  instructions = INSTRUCTIONS,
): Promise<{ chunks: LlmChunk[]; error: unknown }> {
  return consume(target.streamChat({ instructions, messages: HISTORY, signal: signal() }));
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

function text(...parts: string[]): LlmChunk[] {
  return parts.map((part) => ({ type: 'text', text: part }));
}

function expectLlmError(error: unknown, kind: LlmErrorKind, status?: number): void {
  expect(error).toBeInstanceOf(LlmError);
  const llmError = error as LlmError;
  expect(llmError.kind).toBe(kind);
  expect(llmError.status).toBe(status);
  expect(llmError.message).toBe(`LLM ${kind}`);
}

/** The error must expose nothing that came from the SDK, the model or the configuration. */
function expectNoPrivateData(error: unknown, baseUrl: string): void {
  expect(error).toBeInstanceOf(LlmError);
  const llmError = error as LlmError;
  const { hostname, port } = new URL(baseUrl);

  const json = JSON.stringify(llmError);
  const views = [
    json,
    inspect(llmError, { depth: 10, showHidden: true }),
    llmError.stack ?? '',
    String(llmError),
  ];
  for (const view of views) {
    expect(view).not.toContain(PRIVATE_TEXT);
    expect(view).not.toContain(API_KEY);
    expect(view).not.toContain(hostname);
    expect(view).not.toContain(baseUrl);
  }
  // A stack trace is full of numbers, so the bare port is only searched outside of it.
  expect(json).not.toContain(`:${port}`);
  expect(llmError.message).not.toContain(`:${port}`);

  // No property may hold the SDK error (or any other object).
  expect(llmError.cause).toBeUndefined();
  for (const key of Reflect.ownKeys(llmError)) {
    const value: unknown = Reflect.get(llmError, key);
    expect(['string', 'number', 'undefined']).toContain(typeof value);
  }
}

function waitForRequest(): Promise<void> {
  return vi.waitFor(() => {
    expect(fake.requests).toHaveLength(1);
  });
}

function waitForRequestAborted(): Promise<void> {
  return vi.waitFor(() => {
    expect(fake.requests[0]?.aborted).toBe(true);
  });
}

describe('LlmError', () => {
  it('carries a kind, an optional status and a fixed message', () => {
    const error = new LlmError('http', 503);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('LlmError');
    expect(error.kind).toBe('http');
    expect(error.status).toBe(503);
    expect(error.message).toBe('LLM http');
    expect(new LlmError('empty').status).toBeUndefined();
  });
});

describe('streamChat', () => {
  it('yields the text chunks in order', async () => {
    fake.enqueueStream({ kind: 'stream', chunks: ['Bon', 'jour', ' !'] });

    const { chunks, error } = await streamHistory();

    expect(error).toBeUndefined();
    expect(chunks).toEqual(text('Bon', 'jour', ' !'));
  });

  it('sends the configured model, the instructions, then the history, as one streaming request', async () => {
    await streamHistory();

    expect(fake.requests).toHaveLength(1);
    const request = fake.requests[0];
    expect(request?.method).toBe('POST');
    expect(request?.url).toMatch(/\/chat\/completions$/);
    expect(request?.stream).toBe(true);
    expect(request?.body).toEqual({
      model: MODEL,
      stream: true,
      messages: [{ role: 'system', content: INSTRUCTIONS }, ...HISTORY],
    });
  });

  it('sends the instructions given for this call, not a fixed prompt', async () => {
    await streamHistory(client, 'Tu es direct et efficace.');

    const request = fake.requests[0];
    expect(request?.body).toEqual({
      model: MODEL,
      stream: true,
      messages: [{ role: 'system', content: 'Tu es direct et efficace.' }, ...HISTORY],
    });
  });

  it('sends the API key in the authorization header', async () => {
    await streamHistory();

    expect(fake.requests[0]?.headers.authorization).toBe(`Bearer ${API_KEY}`);
  });

  it('never yields an empty chunk when the model sends empty deltas (the SDK already drops them)', async () => {
    fake.enqueueStream({ kind: 'stream', chunks: ['', 'Bon', '', 'jour', ''] });

    const { chunks, error } = await streamHistory();

    expect(error).toBeUndefined();
    expect(chunks).toEqual(text('Bon', 'jour'));
  });

  it('yields an activity per reasoning chunk, then the text', async () => {
    fake.enqueueStream({ kind: 'reasoning', reasoning: ['Je', ' réfléchis'], chunks: ['Voilà'] });

    const { chunks, error } = await streamHistory();

    expect(error).toBeUndefined();
    expect(chunks).toEqual([{ type: 'activity' }, { type: 'activity' }, ...text('Voilà')]);
  });

  it('maps a 500 to http with the status, after a single request', async () => {
    fake.enqueueStream({ kind: 'error', status: 500 });

    const { chunks, error } = await streamHistory();

    expect(chunks).toEqual([]);
    expectLlmError(error, 'http', 500);
    expect(fake.requests).toHaveLength(1);
  });

  it.each([400, 401, 404, 429, 503])('maps a %i to http with the status', async (status) => {
    fake.enqueueStream({ kind: 'error', status });

    const { error } = await streamHistory();

    expectLlmError(error, 'http', status);
    expect(fake.requests).toHaveLength(1);
  });

  it('delivers the first chunks of a cut connection, then fails with network', async () => {
    fake.enqueueStream({ kind: 'cut', chunks: ['Bon', 'jour'] });

    const { chunks, error } = await streamHistory();

    expect(chunks).toEqual(text('Bon', 'jour'));
    expectLlmError(error, 'network');
  });

  it('maps a connection cut before any chunk to network', async () => {
    fake.enqueueStream({ kind: 'cut', chunks: [] });

    const { chunks, error } = await streamHistory();

    expect(chunks).toEqual([]);
    expectLlmError(error, 'network');
  });

  it('ends normally when a truncated stream delivered text', async () => {
    fake.enqueueStream({ kind: 'truncated', chunks: ['Bon', 'jour'] });

    const { chunks, error } = await streamHistory();

    expect(error).toBeUndefined();
    expect(chunks).toEqual(text('Bon', 'jour'));
  });

  it('maps a truncated stream without text to empty', async () => {
    fake.enqueueStream({ kind: 'truncated', chunks: [] });

    const { chunks, error } = await streamHistory();

    expect(chunks).toEqual([]);
    expectLlmError(error, 'empty');
  });

  it.each([{ chunks: [] }, { chunks: [''] }])(
    'maps a complete stream without text ($chunks) to empty',
    async ({ chunks: sent }) => {
      fake.enqueueStream({ kind: 'stream', chunks: sent });

      const { chunks, error } = await streamHistory();

      expect(chunks).toEqual([]);
      expectLlmError(error, 'empty');
    },
  );

  it('yields whitespace chunks as they come, then maps a whitespace-only reply to empty', async () => {
    fake.enqueueStream({ kind: 'stream', chunks: [' ', '\n'] });

    const { chunks, error } = await streamHistory();

    expect(chunks).toEqual(text(' ', '\n'));
    expectLlmError(error, 'empty');
  });

  it('ends normally when text follows leading whitespace', async () => {
    fake.enqueueStream({ kind: 'stream', chunks: ['  ', 'ok'] });

    const { chunks, error } = await streamHistory();

    expect(error).toBeUndefined();
    expect(chunks).toEqual(text('  ', 'ok'));
  });

  it('maps reasoning without any text to empty', async () => {
    fake.enqueueStream({ kind: 'reasoning', reasoning: ['Hum'], chunks: [] });

    const { chunks, error } = await streamHistory();

    expect(chunks).toEqual([{ type: 'activity' }]);
    expectLlmError(error, 'empty');
  });

  it('maps an abort during a hang to aborted and cancels the request', async () => {
    fake.enqueueStream({ kind: 'hang' });
    const controller = new AbortController();

    const pending = consume(
      client.streamChat({
        instructions: INSTRUCTIONS,
        messages: HISTORY,
        signal: controller.signal,
      }),
    );
    await waitForRequest();
    controller.abort();
    const { chunks, error } = await pending;

    expect(chunks).toEqual([]);
    expectLlmError(error, 'aborted');
    await waitForRequestAborted();
  });

  it('maps an abort after some text to aborted and cancels the request', async () => {
    fake.enqueueStream({ kind: 'stall', chunks: ['Bon', 'jour'] });
    const controller = new AbortController();

    const iterator = client
      .streamChat({ instructions: INSTRUCTIONS, messages: HISTORY, signal: controller.signal })
      [Symbol.asyncIterator]();
    expect(await iterator.next()).toEqual({ done: false, value: { type: 'text', text: 'Bon' } });
    expect(await iterator.next()).toEqual({ done: false, value: { type: 'text', text: 'jour' } });
    controller.abort();

    expectLlmError(await rejection(iterator.next()), 'aborted');
    await waitForRequestAborted();
  });

  it('maps an abort with a custom reason to aborted', async () => {
    fake.enqueueStream({ kind: 'hang' });
    const controller = new AbortController();

    const pending = consume(
      client.streamChat({
        instructions: INSTRUCTIONS,
        messages: HISTORY,
        signal: controller.signal,
      }),
    );
    await waitForRequest();
    controller.abort(new Error(PRIVATE_TEXT));
    const { error } = await pending;

    expectLlmError(error, 'aborted');
    expectNoPrivateData(error, fake.baseUrl);
    await waitForRequestAborted();
  });

  it('fails with aborted without calling the model when the signal is already aborted', async () => {
    const { chunks, error } = await consume(
      client.streamChat({
        instructions: INSTRUCTIONS,
        messages: HISTORY,
        signal: AbortSignal.abort(),
      }),
    );

    expect(chunks).toEqual([]);
    expectLlmError(error, 'aborted');
    expect(fake.requests).toHaveLength(0);
  });

  it('cancels the request when the consumer stops iterating', async () => {
    fake.enqueueStream({ kind: 'stall', chunks: ['Bon', 'jour'] });
    const received: LlmChunk[] = [];

    for await (const chunk of client.streamChat({
      instructions: INSTRUCTIONS,
      messages: HISTORY,
      signal: signal(),
    })) {
      received.push(chunk);
      break;
    }

    expect(received).toEqual(text('Bon'));
    await waitForRequestAborted();
  });

  it('cancels the request when the consumer throws while iterating', async () => {
    fake.enqueueStream({ kind: 'stall', chunks: ['Bon', 'jour'] });
    const failure = new Error('consumer failure');

    const thrown = await rejection(
      (async () => {
        for await (const chunk of client.streamChat({
          instructions: INSTRUCTIONS,
          messages: HISTORY,
          signal: signal(),
        })) {
          expect(chunk).toEqual({ type: 'text', text: 'Bon' });
          throw failure;
        }
      })(),
    );

    expect(thrown).toBe(failure);
    await waitForRequestAborted();
  });

  it('does not flag a completed request as aborted', async () => {
    fake.enqueueStream({ kind: 'stream', chunks: ['Bon', 'jour'] });

    const first = await streamHistory();
    // A second round trip leaves the fake time to see the first connection close, if it did.
    const second = await streamHistory();

    expect(first.error).toBeUndefined();
    expect(first.chunks).toEqual(text('Bon', 'jour'));
    expect(second.error).toBeUndefined();
    expect(fake.requests.map((request) => request.aborted)).toEqual([false, false]);
  });

  it('refuses a redirect: network error, and nothing is sent to the redirect target', async () => {
    const target = await startFakeLlm();
    try {
      fake.enqueueStream({ kind: 'redirect', location: `${target.baseUrl}/chat/completions` });

      const { chunks, error } = await streamHistory();

      expect(chunks).toEqual([]);
      expectLlmError(error, 'network');
      expectNoPrivateData(error, target.baseUrl);
      expect(fake.requests).toHaveLength(1);
      expect(target.requests).toHaveLength(0);
    } finally {
      await target.close();
    }
  });

  it('maps an unreachable model to network', async () => {
    const unreachable = createLlmClient(configFor(await closedPortUrl()));

    const { chunks, error } = await streamHistory(unreachable);

    expect(chunks).toEqual([]);
    expectLlmError(error, 'network');
  });

  it('keeps the message, the key and the model URL out of a 500 error', async () => {
    fake.enqueueStream({
      kind: 'error',
      status: 500,
      body: { error: { message: `cannot process: ${PRIVATE_TEXT}`, type: 'server_error' } },
    });

    const { error } = await streamHistory();

    expectLlmError(error, 'http', 500);
    expectNoPrivateData(error, fake.baseUrl);
  });

  it('keeps the message, the key and the model URL out of an unreachable-model error', async () => {
    const baseUrl = await closedPortUrl();

    const { error } = await streamHistory(createLlmClient(configFor(baseUrl)));

    expectLlmError(error, 'network');
    expectNoPrivateData(error, baseUrl);
  });
});

describe('complete', () => {
  const input = { instructions: 'Donne un titre.', prompt: `Titre pour : ${PRIVATE_TEXT}` };

  it('returns the text of the response', async () => {
    fake.enqueueJson({ kind: 'json', content: 'Recette de tarte' });

    await expect(client.complete({ ...input, signal: signal() })).resolves.toBe('Recette de tarte');
  });

  it('sends the configured model, the instructions, then the prompt, as one complete request', async () => {
    await client.complete({ ...input, signal: signal() });

    expect(fake.requests).toHaveLength(1);
    const request = fake.requests[0];
    expect(request?.method).toBe('POST');
    expect(request?.url).toMatch(/\/chat\/completions$/);
    expect(request?.stream).toBe(false);
    expect(request?.headers.authorization).toBe(`Bearer ${API_KEY}`);
    expect(request?.body).toEqual({
      model: MODEL,
      messages: [
        { role: 'system', content: input.instructions },
        { role: 'user', content: input.prompt },
      ],
    });
  });

  it('returns an empty text when the model answers without text', async () => {
    fake.enqueueJson({ kind: 'toolCall', name: 'lookup', arguments: '{}' });

    await expect(client.complete({ ...input, signal: signal() })).resolves.toBe('');
  });

  it('maps a 500 to http with the status, after a single request', async () => {
    fake.enqueueJson({ kind: 'error', status: 500 });

    const error = await rejection(client.complete({ ...input, signal: signal() }));

    expectLlmError(error, 'http', 500);
    expect(fake.requests).toHaveLength(1);
  });

  it('maps a response that is not a completion to network', async () => {
    fake.enqueueJson({ kind: 'error', status: 200, body: { id: 'x', choices: [] } });

    const error = await rejection(client.complete({ ...input, signal: signal() }));

    expectLlmError(error, 'network');
    expect(fake.requests).toHaveLength(1);
  });

  it('maps an abort during a hang to aborted and cancels the request', async () => {
    fake.enqueueJson({ kind: 'hang' });
    const controller = new AbortController();

    const pending = rejection(client.complete({ ...input, signal: controller.signal }));
    await waitForRequest();
    controller.abort();

    expectLlmError(await pending, 'aborted');
    await waitForRequestAborted();
  });

  it('maps an abort with a custom reason to aborted', async () => {
    fake.enqueueJson({ kind: 'hang' });
    const controller = new AbortController();

    const pending = rejection(client.complete({ ...input, signal: controller.signal }));
    await waitForRequest();
    controller.abort(new Error(PRIVATE_TEXT));
    const error = await pending;

    expectLlmError(error, 'aborted');
    expectNoPrivateData(error, fake.baseUrl);
    await waitForRequestAborted();
  });

  it('maps an unreachable model to network', async () => {
    const baseUrl = await closedPortUrl();
    const unreachable = createLlmClient(configFor(baseUrl));

    const error = await rejection(unreachable.complete({ ...input, signal: signal() }));

    expectLlmError(error, 'network');
    expectNoPrivateData(error, baseUrl);
  });

  it('keeps the prompt, the key and the model URL out of a 500 error', async () => {
    fake.enqueueJson({
      kind: 'error',
      status: 500,
      body: { error: { message: `cannot process: ${PRIVATE_TEXT}`, type: 'server_error' } },
    });

    const error = await rejection(client.complete({ ...input, signal: signal() }));

    expectLlmError(error, 'http', 500);
    expectNoPrivateData(error, fake.baseUrl);
  });
});

describe('telemetry', () => {
  it('publishes nothing on the SDK tracing channel', async () => {
    const events: unknown[] = [];
    const record = (event: unknown): void => {
      events.push(event);
    };
    const subscribers = {
      start: record,
      end: record,
      asyncStart: record,
      asyncEnd: record,
      error: record,
    };
    const channel = tracingChannel('ai:telemetry');
    channel.subscribe(subscribers);
    try {
      fake.enqueueStream({ kind: 'stream', chunks: ['ok'] }, { kind: 'error', status: 500 });
      fake.enqueueJson({ kind: 'json', content: 'ok' }, { kind: 'error', status: 500 });

      await streamHistory();
      await streamHistory();
      await client.complete({ instructions: 'a', prompt: 'b', signal: signal() });
      await rejection(client.complete({ instructions: 'a', prompt: 'b', signal: signal() }));

      expect(fake.requests).toHaveLength(4);
      expect(events).toEqual([]);
    } finally {
      channel.unsubscribe(subscribers);
    }
  });
});
