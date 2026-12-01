import { tracingChannel } from 'node:diagnostics_channel';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { object, string } from 'zod';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import type { ToolDefinition } from '../tools/registry.js';
import { closedPortUrl, startFakeLlm, type FakeLlm } from '../../test/fakeLlm.js';
import {
  createLlmClient,
  LlmError,
  type ChatMessage,
  type LlmChunk,
  type LlmClient,
  type LlmErrorKind,
  MAX_TOOL_ROUNDS,
  type ProposedAction,
  ToolLabelError,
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

const DB = {} as Db;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Execute = ToolDefinition['execute'];

/** A neutral read tool of the tests: `lookup` finds the value of a key. */
function lookupTool(execute: Execute, overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    name: 'lookup',
    description: 'Look up the value stored under a key.',
    parameters: object({ key: string().min(1) }),
    kind: 'read',
    label: (args) => `cherche ${(args as { key: string }).key}`,
    resultLabel: (args) => `a cherché ${(args as { key: string }).key}`,
    execute,
    ...overrides,
  };
}

function found(value: string): Execute {
  return vi.fn<Execute>().mockResolvedValue({ ok: true, value: { found: value } });
}

function streamWithTools(
  definitions: readonly ToolDefinition[],
  callSignal: AbortSignal = signal(),
  target: LlmClient = client,
): Promise<{ chunks: LlmChunk[]; error: unknown }> {
  return consume(
    target.streamChat({
      instructions: INSTRUCTIONS,
      messages: HISTORY,
      signal: callSignal,
      tools: { definitions, db: DB },
    }),
  );
}

/** The body of the i-th request, as the fake recorded it. */
function bodyOf(index: number): Record<string, unknown> {
  return fake.requests[index]?.body as Record<string, unknown>;
}

/** The messages the i-th request sent after the history: the turn of the tools so far. */
function toolTurnOf(index: number): unknown[] {
  return (bodyOf(index)['messages'] as unknown[]).slice(1 + HISTORY.length);
}

describe('streamChat with tools', () => {
  it('runs the tool the model calls, then streams the answer the model gives with its result', async () => {
    const execute = found('vert');
    fake.enqueueStream(
      {
        kind: 'toolCalls',
        calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"couleur"}' }],
      },
      { kind: 'stream', chunks: ['C’est ', 'vert.'] },
    );

    const { chunks, error } = await streamWithTools([lookupTool(execute)]);

    expect(error).toBeUndefined();
    const id = (chunks[0] as { toolCallId: string }).toolCallId;
    expect(id).toMatch(UUID);
    expect(chunks).toEqual([
      { type: 'tool-start', toolCallId: id, label: 'cherche couleur' },
      { type: 'tool-result', toolCallId: id, label: 'a cherché couleur', ok: true },
      ...text('C’est ', 'vert.'),
    ]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith({ key: 'couleur' }, expect.objectContaining({ db: DB }));

    expect(fake.requests).toHaveLength(2);
    expect(bodyOf(0)['tools']).toEqual([
      {
        type: 'function',
        function: expect.objectContaining({
          name: 'lookup',
          description: 'Look up the value stored under a key.',
        }) as unknown,
      },
    ]);
    // The second request carries the call and its result, under the model's own id.
    expect(toolTurnOf(1)).toEqual([
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_a',
            type: 'function',
            function: { name: 'lookup', arguments: '{"key":"couleur"}' },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'call_a',
        content: JSON.stringify({ ok: true, value: { found: 'vert' } }),
      },
    ]);
  });
});

describe('streamChat with tools: rounds and failures', () => {
  function toolCall(id: string, key: string) {
    return { id, name: 'lookup', arguments: JSON.stringify({ key }) };
  }

  function idsOf(chunks: LlmChunk[]): string[] {
    return chunks.flatMap((chunk) => ('toolCallId' in chunk ? [chunk.toolCallId] : []));
  }

  it('declares no tool at all when none is given', async () => {
    await streamWithTools([]);

    expect(fake.requests).toHaveLength(1);
    expect(bodyOf(0)).toEqual({
      model: MODEL,
      stream: true,
      messages: [{ role: 'system', content: INSTRUCTIONS }, ...HISTORY],
    });
  });

  it('fails with the programming error, not an LLM error, for two tools of the same name', async () => {
    const { chunks, error } = await streamWithTools([
      lookupTool(found('a')),
      lookupTool(found('b')),
    ]);

    expect(chunks).toEqual([]);
    expect(error).not.toBeInstanceOf(LlmError);
    expect(error).toEqual(new Error('Duplicate tool name: lookup'));
    expect(fake.requests).toHaveLength(0);
  });

  it('validates the arguments once, from what the model sent: a transforming schema works', async () => {
    const execute = found('trois');
    const label = vi.fn((args: unknown) => `cherche ${String((args as { key: number }).key)}`);
    const measure = lookupTool(execute, {
      parameters: object({ key: string().transform((key) => key.length) }),
      label,
    });
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [toolCall('call_a', 'abc')] },
      { kind: 'stream', chunks: ['Trois.'] },
    );

    const { chunks, error } = await streamWithTools([measure]);

    expect(error).toBeUndefined();
    expect(execute).toHaveBeenCalledWith({ key: 3 }, expect.objectContaining({ db: DB }));
    expect(label).toHaveBeenCalledWith({ key: 3 });
    expect(chunks.at(0)).toMatchObject({ type: 'tool-start', label: 'cherche 3' });
    expect(chunks.at(1)).toMatchObject({ type: 'tool-result', ok: true });
  });

  it('shows nothing for a call whose schema throws, and tells the model the tool failed', async () => {
    const execute = found('vert');
    const fragile = lookupTool(execute, {
      parameters: object({ key: string() }).refine(() => {
        throw new Error(PRIVATE_TEXT);
      }),
    });
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [toolCall('call_a', 'cle')] },
      { kind: 'stream', chunks: ['Désolé.'] },
    );

    const { chunks, error } = await streamWithTools([fragile]);

    expect(error).toBeUndefined();
    expect(chunks).toEqual(text('Désolé.'));
    expect(execute).not.toHaveBeenCalled();
    expect(toolTurnOf(1)[1]).toEqual({
      role: 'tool',
      tool_call_id: 'call_a',
      content: JSON.stringify({ ok: false, error: 'Tool failed' }),
    });
  });

  it.each([
    { builder: 'label', before: [] },
    { builder: 'resultLabel', before: ['tool-start'] },
  ] as const)(
    'fails with a programming error, not an LLM error, when $builder throws',
    async ({ builder, before }) => {
      const broken = lookupTool(found('vert'), {
        [builder]: () => {
          throw new Error(PRIVATE_TEXT);
        },
      });
      fake.enqueueStream(
        { kind: 'toolCalls', calls: [toolCall('call_a', 'cle')] },
        { kind: 'stream', chunks: ['Vert.'] },
      );

      const { chunks, error } = await streamWithTools([broken]);

      expect(chunks.map((chunk) => chunk.type)).toEqual(before);
      expect(error).not.toBeInstanceOf(LlmError);
      expect(error).toBeInstanceOf(ToolLabelError);
      expect(String(error)).toBe(`ToolLabelError: Tool ${builder} failed: lookup`);
      // A server bug, logged as such: the label's own error, maybe built on the owner's data, stays out.
      expect(inspect(error, { depth: 10, showHidden: true })).not.toContain(PRIVATE_TEXT);
      expect(fake.requests).toHaveLength(1);
    },
  );

  it('runs two calls of one round one after the other, in order, each under its own id, each bubble while it runs', async () => {
    const order: string[] = [];
    const execute = vi.fn<Execute>(async (args) => {
      const { key } = args as { key: string };
      order.push(`start ${key}`);
      await Promise.resolve();
      order.push(`end ${key}`);
      return { ok: true, value: key.toUpperCase() };
    });
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [toolCall('call_a', 'un'), toolCall('call_b', 'deux')] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks, error } = await streamWithTools([lookupTool(execute)]);

    expect(error).toBeUndefined();
    expect(order).toEqual(['start un', 'end un', 'start deux', 'end deux']);
    const [first, second] = new Set(idsOf(chunks));
    expect(first).toMatch(UUID);
    expect(second).toMatch(UUID);
    expect(first).not.toBe(second);
    // A bubble starts when its tool starts running, not when the model announces the call.
    expect(chunks).toEqual([
      { type: 'tool-start', toolCallId: first, label: 'cherche un' },
      { type: 'tool-result', toolCallId: first, label: 'a cherché un', ok: true },
      { type: 'tool-start', toolCallId: second, label: 'cherche deux' },
      { type: 'tool-result', toolCallId: second, label: 'a cherché deux', ok: true },
      ...text('Fini.'),
    ]);
    expect(fake.requests).toHaveLength(2);
    expect(toolTurnOf(1).slice(1)).toEqual([
      { role: 'tool', tool_call_id: 'call_a', content: JSON.stringify({ ok: true, value: 'UN' }) },
      {
        role: 'tool',
        tool_call_id: 'call_b',
        content: JSON.stringify({ ok: true, value: 'DEUX' }),
      },
    ]);
  });

  it('runs two rounds in a row, each result going back to the model', async () => {
    const execute = vi
      .fn<Execute>()
      .mockResolvedValueOnce({ ok: true, value: 'premier' })
      .mockResolvedValueOnce({ ok: true, value: 'second' });
    fake.enqueueStream(
      { kind: 'toolCalls', chunks: ['Je cherche. '], calls: [toolCall('call_a', 'un')] },
      { kind: 'toolCalls', calls: [toolCall('call_b', 'deux')] },
      { kind: 'stream', chunks: ['Trouvé.'] },
    );

    const { chunks, error } = await streamWithTools([lookupTool(execute)]);

    expect(error).toBeUndefined();
    const [first, second] = idsOf(chunks).filter((_, index) => index % 2 === 0);
    expect(chunks).toEqual([
      ...text('Je cherche. '),
      { type: 'tool-start', toolCallId: first, label: 'cherche un' },
      { type: 'tool-result', toolCallId: first, label: 'a cherché un', ok: true },
      { type: 'tool-start', toolCallId: second, label: 'cherche deux' },
      { type: 'tool-result', toolCallId: second, label: 'a cherché deux', ok: true },
      ...text('Trouvé.'),
    ]);
    expect(first).not.toBe(second);
    expect(fake.requests).toHaveLength(3);
    expect(toolTurnOf(2)).toEqual([
      expect.objectContaining({ role: 'assistant', content: 'Je cherche. ' }),
      {
        role: 'tool',
        tool_call_id: 'call_a',
        content: JSON.stringify({ ok: true, value: 'premier' }),
      },
      expect.objectContaining({ role: 'assistant', content: null }),
      {
        role: 'tool',
        tool_call_id: 'call_b',
        content: JSON.stringify({ ok: true, value: 'second' }),
      },
    ]);
    expect(bodyOf(2)['tools']).toBeDefined();
  });

  it('sends a failed result to the model as the result of the call, and the reply goes on', async () => {
    const execute = vi.fn<Execute>().mockResolvedValue({ ok: false, error: 'Key not found' });
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [toolCall('call_a', 'absente')] },
      { kind: 'stream', chunks: ['Je n’ai pas trouvé, désolé.'] },
    );

    const { chunks, error } = await streamWithTools([lookupTool(execute)]);

    expect(error).toBeUndefined();
    const [id] = idsOf(chunks);
    expect(chunks).toEqual([
      { type: 'tool-start', toolCallId: id, label: 'cherche absente' },
      { type: 'tool-result', toolCallId: id, label: 'a cherché absente', ok: false },
      ...text('Je n’ai pas trouvé, désolé.'),
    ]);
    expect(toolTurnOf(1)[1]).toEqual({
      role: 'tool',
      tool_call_id: 'call_a',
      content: JSON.stringify({ ok: false, error: 'Key not found' }),
    });
  });

  it('treats a tool that throws as a failure, without sending its message to the model', async () => {
    const execute = vi.fn<Execute>().mockRejectedValue(new Error(PRIVATE_TEXT));
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [toolCall('call_a', 'cle')] },
      { kind: 'stream', chunks: ['Une erreur est survenue.'] },
    );

    const { chunks, error } = await streamWithTools([lookupTool(execute)]);

    expect(error).toBeUndefined();
    expect(chunks.at(1)).toMatchObject({ type: 'tool-result', ok: false });
    expect(chunks.at(-1)).toEqual({ type: 'text', text: 'Une erreur est survenue.' });
    expect(toolTurnOf(1)[1]).toEqual({
      role: 'tool',
      tool_call_id: 'call_a',
      content: JSON.stringify({ ok: false, error: 'Tool failed' }),
    });
    // The history holds the private text once; the tool's message never adds it again.
    const sent = JSON.stringify(bodyOf(1));
    expect(sent.split(PRIVATE_TEXT)).toHaveLength(2);
  });

  it.each([
    { case: 'arguments the schema rejects', name: 'lookup', arguments: '{"key":42}' },
    { case: 'arguments that are not JSON', name: 'lookup', arguments: '{"key":' },
    { case: 'a tool that does not exist', name: 'erase', arguments: '{"key":"x"}' },
  ])(
    'runs nothing and shows nothing for $case: the model gets an error as the result',
    async ({ name, arguments: args }) => {
      const execute = found('vert');
      const label = vi.fn(() => 'cherche');
      const resultLabel = vi.fn(() => 'a cherché');
      fake.enqueueStream(
        { kind: 'toolCalls', calls: [{ id: 'call_a', name, arguments: args }] },
        { kind: 'stream', chunks: ['Je reformule.'] },
      );

      const { chunks, error } = await streamWithTools([
        lookupTool(execute, { label, resultLabel }),
      ]);

      expect(error).toBeUndefined();
      expect(chunks).toEqual(text('Je reformule.'));
      expect(execute).not.toHaveBeenCalled();
      expect(label).not.toHaveBeenCalled();
      expect(resultLabel).not.toHaveBeenCalled();
      expect(fake.requests).toHaveLength(2);
      expect(toolTurnOf(1)[1]).toMatchObject({ role: 'tool', tool_call_id: 'call_a' });
    },
  );

  it('never runs a write tool, shows nothing for it, and tells the model it needs a confirmation', async () => {
    const execute = found('effacé');
    const erase = lookupTool(execute, {
      name: 'erase',
      kind: 'write',
      proposal: () => ({ title: 'Effacer', detail: 'Effacer la clé' }),
    });
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'erase', arguments: '{"key":"x"}' }] },
      { kind: 'stream', chunks: ['Je ne peux pas encore.'] },
    );

    const { chunks, error } = await streamWithTools([erase]);

    expect(error).toBeUndefined();
    expect(chunks).toEqual(text('Je ne peux pas encore.'));
    expect(execute).not.toHaveBeenCalled();
    expect(toolTurnOf(1)[1]).toEqual({
      role: 'tool',
      tool_call_id: 'call_a',
      content: JSON.stringify({ ok: false, error: 'Confirmation required' }),
    });
  });

  it('maps a reply that only called tools, without any text, to empty', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [toolCall('call_a', 'cle')] },
      { kind: 'stream', chunks: [] },
    );

    const { chunks, error } = await streamWithTools([lookupTool(found('vert'))]);

    expect(chunks.map((chunk) => chunk.type)).toEqual(['tool-start', 'tool-result']);
    expectLlmError(error, 'empty');
  });

  it('maps a model error after a tool round as before, after the tool ran', async () => {
    const execute = found('vert');
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [toolCall('call_a', 'cle')] },
      {
        kind: 'error',
        status: 500,
        body: { error: { message: `cannot process: ${PRIVATE_TEXT}`, type: 'server_error' } },
      },
    );

    const { chunks, error } = await streamWithTools([lookupTool(execute)]);

    expect(chunks.map((chunk) => chunk.type)).toEqual(['tool-start', 'tool-result']);
    expectLlmError(error, 'http', 500);
    expectNoPrivateData(error, fake.baseUrl);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe('streamChat with tools: limit of rounds', () => {
  it(`stops declaring the tools after ${String(MAX_TOOL_ROUNDS)} rounds: the model answers without them`, async () => {
    // A model that calls the tool for as long as the request offers it.
    const looping = await startFakeLlm({
      whenEmpty: {
        stream: (body) =>
          (body as { tools?: unknown }).tools === undefined
            ? { kind: 'stream', chunks: ['Voici ce que j’ai.'] }
            : { kind: 'toolCalls', calls: [{ name: 'lookup', arguments: '{"key":"encore"}' }] },
      },
    });
    try {
      const execute = found('vert');

      const { chunks, error } = await streamWithTools(
        [lookupTool(execute)],
        signal(),
        createLlmClient(configFor(looping.baseUrl)),
      );

      expect(error).toBeUndefined();
      expect(MAX_TOOL_ROUNDS).toBe(8);
      expect(execute).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS);
      expect(chunks.filter((chunk) => chunk.type === 'tool-start')).toHaveLength(MAX_TOOL_ROUNDS);
      expect(chunks.filter((chunk) => chunk.type === 'tool-result')).toHaveLength(MAX_TOOL_ROUNDS);
      expect(chunks.at(-1)).toEqual({ type: 'text', text: 'Voici ce que j’ai.' });
      expect(looping.requests).toHaveLength(MAX_TOOL_ROUNDS + 1);
      const bodies = looping.requests.map((request) => request.body as Record<string, unknown>);
      for (const body of bodies.slice(0, MAX_TOOL_ROUNDS)) expect(body['tools']).toBeDefined();
      const last = bodies.at(-1) ?? {};
      expect(last).not.toHaveProperty('tools');
      expect(last).not.toHaveProperty('tool_choice');
    } finally {
      await looping.close();
    }
  });

  it('ends the reply when the model still calls a tool once the tools are withdrawn', async () => {
    const looping = await startFakeLlm({
      whenEmpty: {
        stream: () => ({
          kind: 'toolCalls',
          calls: [{ name: 'lookup', arguments: '{"key":"encore"}' }],
        }),
      },
    });
    try {
      const execute = found('vert');

      const { error } = await streamWithTools(
        [lookupTool(execute)],
        signal(),
        createLlmClient(configFor(looping.baseUrl)),
      );

      expectLlmError(error, 'empty');
      expect(execute).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS);
      expect(looping.requests).toHaveLength(MAX_TOOL_ROUNDS + 1);
    } finally {
      await looping.close();
    }
  });
});

describe('streamChat with tools: interruption', () => {
  /** A tool that runs until its signal aborts, then reports it saw the abort. */
  function waitingTool(): { execute: ReturnType<typeof vi.fn<Execute>>; seen: AbortSignal[] } {
    const seen: AbortSignal[] = [];
    const execute = vi.fn<Execute>(
      (_args, context) =>
        new Promise((resolve) => {
          seen.push(context.signal);
          context.signal.addEventListener(
            'abort',
            () => {
              resolve({ ok: false, error: 'Interrupted' });
            },
            { once: true },
          );
        }),
    );
    return { execute, seen };
  }

  it('maps an abort during a tool call to aborted: the tool gets the abort, no request follows', async () => {
    const { execute, seen } = waitingTool();
    fake.enqueueStream({
      kind: 'toolCalls',
      calls: [{ name: 'lookup', arguments: '{"key":"x"}' }],
    });
    const controller = new AbortController();

    const pending = streamWithTools([lookupTool(execute)], controller.signal);
    await vi.waitFor(() => {
      expect(execute).toHaveBeenCalled();
    });
    controller.abort(new Error(PRIVATE_TEXT));
    const { chunks, error } = await pending;

    expect(chunks.map((chunk) => chunk.type)).toEqual(['tool-start']);
    expectLlmError(error, 'aborted');
    expectNoPrivateData(error, fake.baseUrl);
    expect(seen[0]?.aborted).toBe(true);
    expect(fake.requests).toHaveLength(1);
  });

  it('maps an abort during a tool that ignores it to aborted, without waiting for the tool', async () => {
    const execute = vi.fn<Execute>(() => new Promise<never>(() => undefined));
    fake.enqueueStream({
      kind: 'toolCalls',
      calls: [{ name: 'lookup', arguments: '{"key":"x"}' }],
    });
    const controller = new AbortController();

    const pending = streamWithTools([lookupTool(execute)], controller.signal);
    await vi.waitFor(() => {
      expect(execute).toHaveBeenCalled();
    });
    controller.abort();
    const { error } = await pending;

    expectLlmError(error, 'aborted');
    expect(fake.requests).toHaveLength(1);
  });

  it('shows no bubble for a call of the round that never runs: the abort came during the one before', async () => {
    const { execute } = waitingTool();
    fake.enqueueStream({
      kind: 'toolCalls',
      calls: [
        { name: 'lookup', arguments: '{"key":"un"}' },
        { name: 'lookup', arguments: '{"key":"deux"}' },
      ],
    });
    const controller = new AbortController();

    const pending = streamWithTools([lookupTool(execute)], controller.signal);
    await vi.waitFor(() => {
      expect(execute).toHaveBeenCalled();
    });
    controller.abort();
    const { chunks, error } = await pending;

    expect(chunks).toEqual([
      {
        type: 'tool-start',
        toolCallId: expect.stringMatching(UUID) as unknown,
        label: 'cherche un',
      },
    ]);
    expectLlmError(error, 'aborted');
    expect(execute).toHaveBeenCalledOnce();
  });

  it('aborts the running tool when the consumer stops iterating', async () => {
    const { execute, seen } = waitingTool();
    fake.enqueueStream({
      kind: 'toolCalls',
      calls: [{ name: 'lookup', arguments: '{"key":"x"}' }],
    });

    for await (const chunk of client.streamChat({
      instructions: INSTRUCTIONS,
      messages: HISTORY,
      signal: signal(),
      tools: { definitions: [lookupTool(execute)], db: DB },
    })) {
      expect(chunk.type).toBe('tool-start');
      await vi.waitFor(() => {
        expect(execute).toHaveBeenCalled();
      });
      break;
    }

    expect(seen[0]?.aborted).toBe(true);
    expect(fake.requests).toHaveLength(1);
  });
});

describe('streamChat with tools: confirmation of a write tool', () => {
  function idsOf(chunks: LlmChunk[]): string[] {
    return chunks.flatMap((chunk) => ('toolCallId' in chunk ? [chunk.toolCallId] : []));
  }

  const NOTE_CALL = { id: 'call_a', name: 'note', arguments: '{"key":"rendez-vous"}' };

  /** A write tool of the tests: it notes a key, once the owner agreed. */
  function noteTool(execute: Execute, overrides: Partial<ToolDefinition> = {}): ToolDefinition {
    return lookupTool(execute, {
      name: 'note',
      kind: 'write',
      label: (args) => `note ${(args as { key: string }).key}`,
      resultLabel: (args) => `a noté ${(args as { key: string }).key}`,
      proposal: (args) => ({
        title: 'Noter',
        detail: `Noter ${(args as { key: string }).key}`,
      }),
      ...overrides,
    });
  }

  type Confirm = (action: ProposedAction, signal: AbortSignal) => Promise<boolean>;

  function streamConfirming(
    definitions: readonly ToolDefinition[],
    confirm: Confirm,
    callSignal: AbortSignal = signal(),
  ): Promise<{ chunks: LlmChunk[]; error: unknown }> {
    return consume(
      client.streamChat({
        instructions: INSTRUCTIONS,
        messages: HISTORY,
        signal: callSignal,
        tools: { definitions, db: DB, confirm },
      }),
    );
  }

  /** A decision the test gives when it wants; it records what it was asked. */
  function pendingDecision() {
    let decide: (approved: boolean) => void = () => undefined;
    const asked: { action: ProposedAction; signal: AbortSignal }[] = [];
    const confirm = vi.fn<Confirm>(
      (action, actionSignal) =>
        new Promise<boolean>((resolve) => {
          asked.push({ action, signal: actionSignal });
          decide = resolve;
        }),
    );
    return {
      confirm,
      asked,
      decide: (approved: boolean) => {
        decide(approved);
      },
    };
  }

  it('proposes the action, waits for the decision, then runs the tool once approved', async () => {
    const execute = found('noté');
    const decision = pendingDecision();
    fake.enqueueStream(
      { kind: 'toolCalls', chunks: ['Je le note. '], calls: [NOTE_CALL] },
      { kind: 'stream', chunks: ['C’est noté.'] },
    );

    const pending = streamConfirming([noteTool(execute)], decision.confirm);
    await vi.waitFor(() => {
      expect(decision.asked).toHaveLength(1);
    });
    // Nothing runs while the owner decides.
    expect(execute).not.toHaveBeenCalled();
    expect(fake.requests).toHaveLength(1);
    decision.decide(true);
    const { chunks, error } = await pending;

    expect(error).toBeUndefined();
    const { actionId } = decision.asked[0]?.action ?? { actionId: '' };
    expect(actionId).toMatch(UUID);
    expect(decision.asked[0]?.action).toEqual({
      actionId,
      title: 'Noter',
      detail: 'Noter rendez-vous',
    });
    const [toolCallId] = idsOf(chunks);
    expect(toolCallId).toMatch(UUID);
    expect(toolCallId).not.toBe(actionId);
    expect(chunks).toEqual([
      ...text('Je le note. '),
      { type: 'action-proposed', actionId, title: 'Noter', detail: 'Noter rendez-vous' },
      { type: 'action-decided', actionId, approved: true },
      { type: 'tool-start', toolCallId, label: 'note rendez-vous' },
      { type: 'tool-result', toolCallId, label: 'a noté rendez-vous', ok: true },
      ...text('C’est noté.'),
    ]);
    expect(execute).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledWith(
      { key: 'rendez-vous' },
      expect.objectContaining({ db: DB }),
    );
    expect(toolTurnOf(1)[1]).toEqual({
      role: 'tool',
      tool_call_id: 'call_a',
      content: JSON.stringify({ ok: true, value: { found: 'noté' } }),
    });
  });

  it('never runs a refused tool: the model gets the refusal and goes on', async () => {
    const execute = found('noté');
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [NOTE_CALL] },
      { kind: 'stream', chunks: ['D’accord, je ne note rien.'] },
    );

    const { chunks, error } = await streamConfirming([noteTool(execute)], () =>
      Promise.resolve(false),
    );

    expect(error).toBeUndefined();
    const actionId = (chunks[0] as { actionId: string }).actionId;
    expect(chunks).toEqual([
      { type: 'action-proposed', actionId, title: 'Noter', detail: 'Noter rendez-vous' },
      { type: 'action-decided', actionId, approved: false },
      ...text('D’accord, je ne note rien.'),
    ]);
    expect(execute).not.toHaveBeenCalled();
    expect(toolTurnOf(1)[1]).toEqual({
      role: 'tool',
      tool_call_id: 'call_a',
      content: JSON.stringify({ ok: false, error: 'Refused by the user' }),
    });
  });

  it('builds the proposal from the validated arguments only', async () => {
    const proposal = vi.fn((args: unknown) => ({
      title: 'Noter',
      detail: `${String((args as { key: number }).key)} lettres`,
    }));
    const note = noteTool(found('noté'), {
      parameters: object({ key: string().transform((key) => key.length) }),
      proposal,
    });
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [NOTE_CALL] },
      { kind: 'stream', chunks: ['Noté.'] },
    );

    const { chunks } = await streamConfirming([note], () => Promise.resolve(true));

    expect(proposal).toHaveBeenCalledWith({ key: 11 });
    expect(chunks[0]).toMatchObject({ type: 'action-proposed', detail: '11 lettres' });
  });

  it.each([
    { case: 'arguments the schema rejects', arguments: '{"key":42}' },
    { case: 'arguments that are not JSON', arguments: '{"key":' },
  ])('proposes nothing for $case', async ({ arguments: args }) => {
    const confirm = vi.fn<Confirm>(() => Promise.resolve(true));
    const proposal = vi.fn(() => ({ title: 'Noter', detail: 'Noter' }));
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ ...NOTE_CALL, arguments: args }] },
      { kind: 'stream', chunks: ['Je reformule.'] },
    );

    const { chunks } = await streamConfirming([noteTool(found('noté'), { proposal })], confirm);

    expect(chunks).toEqual(text('Je reformule.'));
    expect(confirm).not.toHaveBeenCalled();
    expect(proposal).not.toHaveBeenCalled();
  });

  it('fails with a programming error, not an LLM error, when the proposal throws', async () => {
    const confirm = vi.fn<Confirm>(() => Promise.resolve(true));
    const execute = found('noté');
    const broken = noteTool(execute, {
      proposal: () => {
        throw new Error(PRIVATE_TEXT);
      },
    });
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [NOTE_CALL] },
      { kind: 'stream', chunks: ['Noté.'] },
    );

    const { chunks, error } = await streamConfirming([broken], confirm);

    expect(chunks).toEqual([]);
    expect(error).toBeInstanceOf(ToolLabelError);
    expect(String(error)).toBe('ToolLabelError: Tool proposal failed: note');
    expect(inspect(error, { depth: 10, showHidden: true })).not.toContain(PRIVATE_TEXT);
    expect(confirm).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(fake.requests).toHaveLength(1);
  });

  it('fails with a programming error for a write tool without a proposal, which the registry refuses', async () => {
    const execute = found('noté');
    const bare = noteTool(execute);
    delete bare.proposal;
    fake.enqueueStream({ kind: 'toolCalls', calls: [NOTE_CALL] });

    const { error } = await streamConfirming([bare], () => Promise.resolve(true));

    expect(String(error)).toBe('ToolLabelError: Tool proposal failed: note');
    expect(execute).not.toHaveBeenCalled();
    expect(fake.requests).toHaveLength(1);
  });

  it('never runs the tool when the reply is aborted while the owner decides', async () => {
    const execute = found('noté');
    const decision = pendingDecision();
    fake.enqueueStream({ kind: 'toolCalls', calls: [NOTE_CALL] });
    const controller = new AbortController();

    const pending = streamConfirming([noteTool(execute)], decision.confirm, controller.signal);
    await vi.waitFor(() => {
      expect(decision.asked).toHaveLength(1);
    });
    controller.abort();
    const { chunks, error } = await pending;
    // Too late: the reply is over.
    decision.decide(true);
    await Promise.resolve();

    expectLlmError(error, 'aborted');
    // Who shows the card closes it: the end of the reply decides for it.
    expect(chunks.map((chunk) => chunk.type)).toEqual(['action-proposed']);
    expect(decision.asked[0]?.signal.aborted).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    expect(fake.requests).toHaveLength(1);
  });

  it('never waits for a decision that ignores the abort of the reply', async () => {
    const confirm = vi.fn<Confirm>(() => new Promise<never>(() => undefined));
    fake.enqueueStream({ kind: 'toolCalls', calls: [NOTE_CALL] });
    const controller = new AbortController();

    const pending = streamConfirming([noteTool(found('noté'))], confirm, controller.signal);
    await vi.waitFor(() => {
      expect(confirm).toHaveBeenCalled();
    });
    controller.abort();

    expectLlmError((await pending).error, 'aborted');
  });

  it('aborts the wait for the decision when the consumer stops iterating', async () => {
    const decision = pendingDecision();
    fake.enqueueStream({ kind: 'toolCalls', calls: [NOTE_CALL] });

    for await (const chunk of client.streamChat({
      instructions: INSTRUCTIONS,
      messages: HISTORY,
      signal: signal(),
      tools: { definitions: [noteTool(found('noté'))], db: DB, confirm: decision.confirm },
    })) {
      expect(chunk.type).toBe('action-proposed');
      await vi.waitFor(() => {
        expect(decision.asked).toHaveLength(1);
      });
      break;
    }

    expect(decision.asked[0]?.signal.aborted).toBe(true);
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
