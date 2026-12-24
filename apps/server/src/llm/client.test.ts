import { tracingChannel } from 'node:diagnostics_channel';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { MAX_LIST_ITEM_LENGTH, MAX_TOOL_CALLS_PER_REPLY } from '@murphy/shared';
import type { ToolSet } from 'ai';
import { object, string } from 'zod';
import type { Config } from '../config.js';
import { createDb, type Db } from '../db/client.js';
import { migrationsFolder } from '../../test/helpers.js';
import { ACTION_PROPOSED } from '../tools/proposeAction.js';
import { createListsTool } from '../tools/lists.js';
import type {
  ReplyActions,
  ToolDefinition,
  ToolLabels,
  ToolResultCard,
} from '../tools/registry.js';
import { ReplySources } from '../tools/sources.js';
import { ReplyMemory } from '../memory/replyMemory.js';
import {
  closedPortUrl,
  startFakeLlm,
  type FakeLlm,
  type ToolCallScenario,
} from '../../test/fakeLlm.js';
import {
  createLlmClient,
  LlmError,
  type ChatMessage,
  type LlmChunk,
  type LlmClient,
  type LlmErrorKind,
  MAX_TOOL_ROUNDS,
  NO_THINKING,
  ToolLabelError,
} from './client.js';

/**
 * A seam on the SDK tools of a call: `toSdkTools` turns every failure into a result, so only a test
 * that changes the tools afterwards can make the SDK report a tool error.
 */
const sdkTools = vi.hoisted(() => ({
  change: undefined as ((tools: ToolSet) => ToolSet) | undefined,
}));

vi.mock('../tools/registry.js', async (importOriginal) => {
  const registry = await importOriginal<typeof import('../tools/registry.js')>();
  return {
    ...registry,
    toSdkTools: (...args: Parameters<typeof registry.toSdkTools>): ToolSet => {
      const tools = registry.toSdkTools(...args);
      return sdkTools.change?.(tools) ?? tools;
    },
  };
});

afterEach(() => {
  sdkTools.change = undefined;
});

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

  it('sends the photos of a message as JPEG images in base64, beside its text', async () => {
    const photo = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const dataUrl = `data:image/jpeg;base64,${photo.toString('base64')}`;
    await consume(
      client.streamChat({
        instructions: INSTRUCTIONS,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', image: photo, mediaType: 'image/jpeg' },
              { type: 'text', text: 'Regarde.' },
            ],
          },
          { role: 'assistant', content: 'Joli.' },
          { role: 'user', content: [{ type: 'image', image: photo, mediaType: 'image/jpeg' }] },
        ],
        signal: signal(),
      }),
    );

    const { messages } = fake.requests[0]?.body as { messages: unknown[] };
    expect(messages.slice(1)).toEqual([
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: dataUrl } },
          { type: 'text', text: 'Regarde.' },
        ],
      },
      { role: 'assistant', content: 'Joli.' },
      { role: 'user', content: [{ type: 'image_url', image_url: { url: dataUrl } }] },
    ]);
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
const CONVERSATION_ID = '7c4a5bd6-3f1e-4c9a-9b0e-2d8f6a1e5c33';

/** The memory card of a reply of the tests: empty, its events dropped. */
function replyMemory(): ReplyMemory {
  return new ReplyMemory({
    messageId: '0b9e6f1a-2c3d-4e5f-8a7b-6c5d4e3f2a1b',
    facts: [],
    emit: () => undefined,
  });
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Execute = ToolDefinition['execute'];

/** A neutral read tool of the tests: `lookup` finds the value of a key. */
function lookupTool(execute: Execute, overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    name: 'lookup',
    description: 'Look up the value stored under a key.',
    parameters: object({ key: string().min(1) }),
    kind: 'read',
    labels: [(args) => lookupLabels((args as { key: string }).key)],
    execute,
    ...overrides,
  };
}

function lookupLabels(key: string): ToolLabels {
  return {
    running: `cherche ${key}`,
    done: `a cherché ${key}`,
    failed: `n'a pas pu chercher ${key}`,
  };
}

function found(value: string): Execute {
  return vi.fn<Execute>().mockResolvedValue({ ok: true, value: { found: value } });
}

/** The actions of a reply of the tests: none passed on. */
const REPLY_ACTIONS: ReplyActions = {
  messageId: '0b9e6f1a-2c3d-4e5f-8a7b-6c5d4e3f2a1b',
  proposed: () => undefined,
  client: {},
  previousTools: [],
  toolsUsed: () => [],
};

function streamWithTools(
  definitions: readonly ToolDefinition[],
  callSignal: AbortSignal = signal(),
  target: LlmClient = client,
  sources: ReplySources = new ReplySources(),
  memory: ReplyMemory = replyMemory(),
  { db = DB, actions = REPLY_ACTIONS }: { db?: Db; actions?: ReplyActions } = {},
): Promise<{ chunks: LlmChunk[]; error: unknown }> {
  return consume(
    target.streamChat({
      instructions: INSTRUCTIONS,
      messages: HISTORY,
      signal: callSignal,
      tools: { definitions, db, conversationId: CONVERSATION_ID, sources, memory, actions },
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
      { type: 'tool-start', toolCallId: id, tool: 'lookup', label: 'cherche couleur' },
      {
        type: 'tool-result',
        toolCallId: id,
        tool: 'lookup',
        label: 'a cherché couleur',
        state: 'done',
      },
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

describe('streamChat without reasoning (#523)', () => {
  it('turns the reasoning off by the field of the chat template', () => {
    expect(NO_THINKING).toEqual({ chat_template_kwargs: { enable_thinking: false } });
  });

  it('adds the extra body fields to the streaming request, as they are', async () => {
    await consume(
      client.streamChat({
        instructions: INSTRUCTIONS,
        messages: HISTORY,
        signal: signal(),
        extraBody: NO_THINKING,
      }),
    );

    expect(fake.requests[0]?.body).toEqual({
      model: MODEL,
      stream: true,
      messages: [{ role: 'system', content: INSTRUCTIONS }, ...HISTORY],
      chat_template_kwargs: { enable_thinking: false },
    });
  });

  it('adds them to every round of the tools', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ name: 'lookup', arguments: '{"key":"couleur"}' }] },
      { kind: 'stream', chunks: ['Vert.'] },
    );

    await consume(
      client.streamChat({
        instructions: INSTRUCTIONS,
        messages: HISTORY,
        signal: signal(),
        extraBody: NO_THINKING,
        tools: {
          definitions: [lookupTool(found('vert'))],
          db: DB,
          conversationId: CONVERSATION_ID,
          sources: new ReplySources(),
          memory: replyMemory(),
          actions: REPLY_ACTIONS,
        },
      }),
    );

    expect(fake.requests).toHaveLength(2);
    expect(bodyOf(0)['chat_template_kwargs']).toEqual({ enable_thinking: false });
    expect(bodyOf(1)['chat_template_kwargs']).toEqual({ enable_thinking: false });
  });

  it('sends none of them without extra body fields', async () => {
    await streamHistory();

    expect(bodyOf(0)).not.toHaveProperty('chat_template_kwargs');
  });
});

describe('streamChat with tools: the sources of the reply', () => {
  it('gives every call of the reply the same sources: those of the caller', async () => {
    const execute = vi.fn<Execute>().mockResolvedValue({ ok: true, value: {} });
    fake.enqueueStream(
      {
        kind: 'toolCalls',
        calls: [
          { id: 'call_a', name: 'lookup', arguments: '{"key":"a"}' },
          { id: 'call_b', name: 'lookup', arguments: '{"key":"b"}' },
        ],
      },
      { kind: 'toolCalls', calls: [{ id: 'call_c', name: 'lookup', arguments: '{"key":"c"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );
    const sources = new ReplySources();

    const { error } = await streamWithTools([lookupTool(execute)], signal(), client, sources);

    expect(error).toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(3);
    for (const [, context] of execute.mock.calls) expect(context.sources).toBe(sources);
  });

  it("gives every call the reply's database and conversation", async () => {
    const execute = vi.fn<Execute>().mockResolvedValue({ ok: true, value: {} });
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"a"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { error } = await streamWithTools([lookupTool(execute)]);

    expect(error).toBeUndefined();
    expect(execute.mock.calls[0]?.[1]).toMatchObject({ db: DB, conversationId: CONVERSATION_ID });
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
    const wording = vi.fn((args: unknown) => lookupLabels(String((args as { key: number }).key)));
    const measure = lookupTool(execute, {
      parameters: object({ key: string().transform((key) => key.length) }),
      labels: [wording],
    });
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [toolCall('call_a', 'abc')] },
      { kind: 'stream', chunks: ['Trois.'] },
    );

    const { chunks, error } = await streamWithTools([measure]);

    expect(error).toBeUndefined();
    expect(execute).toHaveBeenCalledWith({ key: 3 }, expect.objectContaining({ db: DB }));
    // The labels, the failure one included, only ever get the validated arguments, with the
    // database and the conversation of the reply (to name what the arguments point at).
    expect(wording).toHaveBeenCalledWith(
      { key: 3 },
      {
        db: DB,
        conversationId: CONVERSATION_ID,
        sources: expect.any(ReplySources) as unknown,
      },
    );
    expect(chunks.at(0)).toMatchObject({ type: 'tool-start', label: 'cherche 3' });
    expect(chunks.at(1)).toMatchObject({
      type: 'tool-result',
      label: 'a cherché 3',
      state: 'done',
    });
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

  it('fails with a programming error, not an LLM error, when the labels throw', async () => {
    const broken = lookupTool(found('vert'), {
      labels: [
        () => {
          throw new Error(PRIVATE_TEXT);
        },
      ],
    });
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [toolCall('call_a', 'cle')] },
      { kind: 'stream', chunks: ['Vert.'] },
    );

    const { chunks, error } = await streamWithTools([broken]);

    // Built once, at the start of the call: nothing was shown of it.
    expect(chunks).toEqual([]);
    expect(error).not.toBeInstanceOf(LlmError);
    expect(error).toBeInstanceOf(ToolLabelError);
    expect(String(error)).toBe('ToolLabelError: Tool labels failed: lookup');
    // A server bug, logged as such: the label's own error, maybe built on the owner's data, stays out.
    expect(inspect(error, { depth: 10, showHidden: true })).not.toContain(PRIVATE_TEXT);
    expect(fake.requests).toHaveLength(1);
  });

  it('runs two calls of one round one after the other, in order, each under its own id', async () => {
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
    expect(chunks).toEqual([
      { type: 'tool-start', toolCallId: first, tool: 'lookup', label: 'cherche un' },
      { type: 'tool-start', toolCallId: second, tool: 'lookup', label: 'cherche deux' },
      {
        type: 'tool-result',
        toolCallId: first,
        tool: 'lookup',
        label: 'a cherché un',
        state: 'done',
      },
      {
        type: 'tool-result',
        toolCallId: second,
        tool: 'lookup',
        label: 'a cherché deux',
        state: 'done',
      },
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
      { type: 'tool-start', toolCallId: first, tool: 'lookup', label: 'cherche un' },
      {
        type: 'tool-result',
        toolCallId: first,
        tool: 'lookup',
        label: 'a cherché un',
        state: 'done',
      },
      { type: 'tool-start', toolCallId: second, tool: 'lookup', label: 'cherche deux' },
      {
        type: 'tool-result',
        toolCallId: second,
        tool: 'lookup',
        label: 'a cherché deux',
        state: 'done',
      },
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

  it('sends a refusal of the tool to the model as the result of the call: the bubble is done', async () => {
    const execute = vi.fn<Execute>().mockResolvedValue({ ok: false, error: 'Key not found' });
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [toolCall('call_a', 'absente')] },
      { kind: 'stream', chunks: ['Je n’ai pas trouvé, désolé.'] },
    );

    const { chunks, error } = await streamWithTools([lookupTool(execute)]);

    expect(error).toBeUndefined();
    const [id] = idsOf(chunks);
    expect(chunks).toEqual([
      { type: 'tool-start', toolCallId: id, tool: 'lookup', label: 'cherche absente' },
      {
        type: 'tool-result',
        toolCallId: id,
        tool: 'lookup',
        label: 'a cherché absente',
        state: 'done',
      },
      ...text('Je n’ai pas trouvé, désolé.'),
    ]);
    expect(toolTurnOf(1)[1]).toEqual({
      role: 'tool',
      tool_call_id: 'call_a',
      content: JSON.stringify({ ok: false, error: 'Key not found' }),
    });
  });

  it('shows a breakdown of the service as a failed call, and the model never sees the flag', async () => {
    const execute = vi
      .fn<Execute>()
      .mockResolvedValue({ ok: false, error: 'Service unavailable.', outage: true });
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [toolCall('call_a', 'cle')] },
      { kind: 'stream', chunks: ['Le service est en panne.'] },
    );

    const { chunks, error } = await streamWithTools([lookupTool(execute)]);

    expect(error).toBeUndefined();
    const [id] = idsOf(chunks);
    expect(chunks).toEqual([
      { type: 'tool-start', toolCallId: id, tool: 'lookup', label: 'cherche cle' },
      {
        type: 'tool-result',
        toolCallId: id,
        tool: 'lookup',
        label: "n'a pas pu chercher cle",
        state: 'failed',
      },
      ...text('Le service est en panne.'),
    ]);
    expect(toolTurnOf(1)[1]).toEqual({
      role: 'tool',
      tool_call_id: 'call_a',
      content: JSON.stringify({ ok: false, error: 'Service unavailable.' }),
    });
  });

  it('shows a tool error of the SDK as a failed call', async () => {
    sdkTools.change = (tools) => ({
      ...tools,
      lookup: {
        ...tools['lookup'],
        execute: () => Promise.reject(new Error(PRIVATE_TEXT)),
      } as ToolSet[string],
    });
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [toolCall('call_a', 'cle')] },
      { kind: 'stream', chunks: ['Une erreur est survenue.'] },
    );

    const { chunks, error } = await streamWithTools([lookupTool(found('vert'))]);

    expect(error).toBeUndefined();
    const [id] = idsOf(chunks);
    expect(chunks).toEqual([
      { type: 'tool-start', toolCallId: id, tool: 'lookup', label: 'cherche cle' },
      {
        type: 'tool-result',
        toolCallId: id,
        tool: 'lookup',
        label: "n'a pas pu chercher cle",
        state: 'failed',
      },
      ...text('Une erreur est survenue.'),
    ]);
  });

  it('treats a tool that throws as a failure, without sending its message to the model', async () => {
    const execute = vi.fn<Execute>().mockRejectedValue(new Error(PRIVATE_TEXT));
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [toolCall('call_a', 'cle')] },
      { kind: 'stream', chunks: ['Une erreur est survenue.'] },
    );

    const { chunks, error } = await streamWithTools([lookupTool(execute)]);

    expect(error).toBeUndefined();
    expect(chunks.at(1)).toMatchObject({
      type: 'tool-result',
      label: "n'a pas pu chercher cle",
      state: 'failed',
    });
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
      const wording = vi.fn(() => lookupLabels('x'));
      fake.enqueueStream(
        { kind: 'toolCalls', calls: [{ id: 'call_a', name, arguments: args }] },
        { kind: 'stream', chunks: ['Je reformule.'] },
      );

      const { chunks, error } = await streamWithTools([lookupTool(execute, { labels: [wording] })]);

      expect(error).toBeUndefined();
      expect(chunks).toEqual(text('Je reformule.'));
      expect(execute).not.toHaveBeenCalled();
      expect(wording).not.toHaveBeenCalled();
      expect(fake.requests).toHaveLength(2);
      expect(toolTurnOf(1)[1]).toMatchObject({ role: 'tool', tool_call_id: 'call_a' });
    },
  );

  it('never runs a write tool: it proposes the action, shows no bubble, and tells the model nothing is done', async () => {
    const execute = found('effacé');
    const erase = lookupTool(execute, {
      name: 'erase',
      kind: 'write',
      proposal: () => ({ title: 'Effacer', detail: 'Effacer la clé' }),
    });
    const action = {
      id: '5b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e',
      tool: 'erase',
      state: 'pending' as const,
      proposal: { title: 'Effacer', detail: 'Effacer la clé' },
      args: { key: 'x' },
    };
    const propose = vi.fn(() => ({ ...action, messageId: 'm', conversationId: 'c' }));
    const proposed = vi.fn();
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'erase', arguments: '{"key":"x"}' }] },
      { kind: 'stream', chunks: ['Je te le propose.'] },
    );

    const { chunks, error } = await streamWithTools(
      [erase],
      signal(),
      client,
      new ReplySources(),
      replyMemory(),
      {
        // `byMessage`: the one-action rule is checked before anything else.
        db: { actions: { propose, byMessage: () => new Map() } } as unknown as Db,
        actions: { ...REPLY_ACTIONS, proposed },
      },
    );

    expect(error).toBeUndefined();
    expect(chunks).toEqual(text('Je te le propose.'));
    expect(execute).not.toHaveBeenCalled();
    expect(propose).toHaveBeenCalledWith({
      messageId: REPLY_ACTIONS.messageId,
      tool: 'erase',
      args: { key: 'x' },
      proposal: action.proposal,
    });
    expect(proposed).toHaveBeenCalledWith(action);
    expect(toolTurnOf(1)[1]).toEqual({
      role: 'tool',
      tool_call_id: 'call_a',
      content: JSON.stringify({ ok: true, value: ACTION_PROPOSED }),
    });
  });

  it('runs a tool without bubble, shows nothing for it, and gives the model its result', async () => {
    const execute = found('noté');
    const wording = vi.fn(() => lookupLabels('x'));
    const note = lookupTool(execute, { name: 'note', bubble: false, labels: [wording] });
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'note', arguments: '{"key":"x"}' }] },
      { kind: 'stream', chunks: ['C’est noté.'] },
    );

    const { chunks, error } = await streamWithTools([note]);

    expect(error).toBeUndefined();
    expect(chunks).toEqual(text('C’est noté.'));
    expect(execute).toHaveBeenCalledOnce();
    expect(wording).not.toHaveBeenCalled();
    expect(toolTurnOf(1)[1]).toEqual({
      role: 'tool',
      tool_call_id: 'call_a',
      content: JSON.stringify({ ok: true, value: { found: 'noté' } }),
    });
  });

  it("runs the tools against the reply's memory card", async () => {
    const execute = found('vert');
    const memory = replyMemory();
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [toolCall('call_a', 'cle')] },
      { kind: 'stream', chunks: ['Vert.'] },
    );

    await streamWithTools([lookupTool(execute)], signal(), client, new ReplySources(), memory);

    expect(execute).toHaveBeenCalledWith(
      { key: 'cle' },
      expect.objectContaining({ memory, conversationId: CONVERSATION_ID }),
    );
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

describe('streamChat with tools: the card a result carries for the app', () => {
  const CARD = {
    action: 'added',
    list: { id: '22222222-3333-4444-8555-666666666666', name: 'Courses' },
    items: [{ id: '33333333-4444-4555-8666-777777777777', text: 'Du lait', checked: false }],
  };

  it('rides the tool-result chunk of a tool whose result is a card', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks } = await streamWithTools([
      lookupTool(vi.fn<Execute>().mockResolvedValue({ ok: true, value: CARD }), {
        resultCard: 'list',
      }),
    ]);

    expect(chunks[1]).toEqual({
      type: 'tool-result',
      toolCallId: (chunks[0] as { toolCallId: string }).toolCallId,
      tool: 'lookup',
      label: 'a cherché cle',
      state: 'done',
      list: CARD,
    });
  });

  it('rides the card of a reminder the same way, under `reminder`', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );
    const reminderCard = {
      action: 'created',
      reminder: {
        id: '44444444-5555-4666-8777-888888888888',
        text: 'Sortir les poubelles',
        dueAt: '2026-12-14T08:00:00.000Z',
        timeZone: 'Europe/Paris',
        repeat: { kind: 'weekly', weekdays: [1] },
        seriesTime: '08:00',
      },
    };

    const { chunks } = await streamWithTools([
      lookupTool(
        vi.fn<Execute>().mockResolvedValue({
          ok: true,
          value: {
            action: 'created',
            reminder: {
              ...reminderCard.reminder,
              text: undefined,
              untrustedText: reminderCard.reminder.text,
            },
          },
        }),
        { resultCard: 'reminder' },
      ),
    ]);

    expect(chunks[1]).toEqual({
      type: 'tool-result',
      toolCallId: (chunks[0] as { toolCallId: string }).toolCallId,
      tool: 'lookup',
      label: 'a cherché cle',
      state: 'done',
      reminder: reminderCard,
    });
  });

  it('rides the card of a timer the same way, under `timer`', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks } = await streamWithTools([
      lookupTool(
        vi.fn<Execute>().mockResolvedValue({
          ok: true,
          value: {
            action: 'launched',
            timer: {
              id: '44444444-5555-4666-8777-888888888888',
              untrustedLabel: 'Pâtes',
              endsAt: '2026-12-14T08:12:00.000Z',
              durationMs: 720_000,
            },
          },
        }),
        { resultCard: 'timer' },
      ),
    ]);

    expect(chunks[1]).toEqual({
      type: 'tool-result',
      toolCallId: (chunks[0] as { toolCallId: string }).toolCallId,
      tool: 'lookup',
      label: 'a cherché cle',
      state: 'done',
      timer: {
        action: 'launched',
        timer: {
          id: '44444444-5555-4666-8777-888888888888',
          label: 'Pâtes',
          endsAt: '2026-12-14T08:12:00.000Z',
          durationMs: 720_000,
        },
      },
    });
  });

  it('rides no card for a kind of card it does not know, never a timer by default', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks } = await streamWithTools([
      lookupTool(
        vi.fn<Execute>().mockResolvedValue({
          ok: true,
          value: {
            action: 'launched',
            timer: {
              id: '44444444-5555-4666-8777-888888888888',
              untrustedLabel: 'Pâtes',
              endsAt: '2026-12-14T08:12:00.000Z',
              durationMs: 720_000,
            },
          },
        }),
        // A kind the types forbid, as a faulty registry would give it.
        { resultCard: 'unknown' as unknown as ToolResultCard },
      ),
    ]);

    expect(chunks[1]).not.toHaveProperty('timer');
  });

  it("builds a wording with the reply's sources: what the earlier calls of the reply were given", async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"m-1"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );
    const sources = new ReplySources();
    sources.mails.add({ id: 'm-1', threadId: 't-1', subject: 'Devis cuisine' });

    const { chunks } = await streamWithTools(
      [
        lookupTool(found('vert'), {
          labels: [
            (args, context) =>
              lookupLabels(
                context?.sources?.mails.subjectOf({ messageId: (args as { key: string }).key }) ??
                  '?',
              ),
          ],
        }),
      ],
      signal(),
      client,
      sources,
    );

    expect(chunks[0]).toMatchObject({ type: 'tool-start', label: 'cherche Devis cuisine' });
  });

  it('rides the card of the mails the same way, under `mail`, the untrusted keys made plain', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );
    const mail = {
      id: 'm-devis-1',
      threadId: 't-devis',
      from: 'Menuiserie Exemple',
      date: '2026-12-16T09:30:00.000Z',
      subject: 'Devis cuisine',
      unread: false,
      attachment: true,
      summary: 'Le devis de la cuisine.',
      url: 'https://mail.google.com/mail/?authuser=proprietaire%40exemple.test#all/t-devis',
    };

    const { chunks } = await streamWithTools([
      lookupTool(
        vi.fn<Execute>().mockResolvedValue({
          ok: true,
          value: {
            mails: [
              {
                ...mail,
                from: undefined,
                subject: undefined,
                untrustedFrom: mail.from,
                untrustedSubject: mail.subject,
              },
            ],
          },
        }),
        { resultCard: 'mail' },
      ),
    ]);

    expect(chunks[1]).toEqual({
      type: 'tool-result',
      toolCallId: (chunks[0] as { toolCallId: string }).toolCallId,
      tool: 'lookup',
      label: 'a cherché cle',
      state: 'done',
      mail: { mails: [mail] },
    });
  });

  it('fails the bubble of a card tool that refuses, like the lists', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks } = await streamWithTools([
      lookupTool(vi.fn<Execute>().mockResolvedValue({ ok: false, error: 'No such reminder.' }), {
        resultCard: 'reminder',
      }),
    ]);

    expect(chunks[1]).toEqual({
      type: 'tool-result',
      toolCallId: (chunks[0] as { toolCallId: string }).toolCallId,
      tool: 'lookup',
      label: "n'a pas pu chercher cle",
      state: 'failed',
    });
  });

  it('ends done, with its own wording, a card refused because all it asked already stands (#538)', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks } = await streamWithTools([
      lookupTool(
        vi.fn<Execute>().mockResolvedValue({ ok: false, error: 'Already there.', unchanged: true }),
        {
          resultCard: 'list',
          labels: [
            (args) => ({
              ...lookupLabels((args as { key: string }).key),
              unchanged: 'avait déjà cle',
            }),
          ],
        },
      ),
    ]);

    expect(chunks[1]).toEqual({
      type: 'tool-result',
      toolCallId: (chunks[0] as { toolCallId: string }).toolCallId,
      tool: 'lookup',
      label: 'avait déjà cle',
      state: 'done',
    });
  });

  it('fails a card refused as unchanged when its wording says nothing of it', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks } = await streamWithTools([
      lookupTool(
        vi.fn<Execute>().mockResolvedValue({ ok: false, error: 'Already there.', unchanged: true }),
        { resultCard: 'list' },
      ),
    ]);

    expect(chunks[1]).toMatchObject({ label: "n'a pas pu chercher cle", state: 'failed' });
  });

  it('rides nothing when the value does not hold together, the bubble staying whole', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks } = await streamWithTools([
      lookupTool(vi.fn<Execute>().mockResolvedValue({ ok: true, value: { action: 'added' } }), {
        resultCard: 'list',
      }),
    ]);

    expect(chunks[1]).not.toHaveProperty('list');
  });

  it('rides nothing on a tool without a card, whatever its value says', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks } = await streamWithTools([lookupTool(found(JSON.stringify(CARD)))]);

    expect(chunks[1]).not.toHaveProperty('list');
  });

  it('rides nothing on a failure, whatever the tool declares', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks } = await streamWithTools([
      lookupTool(vi.fn<Execute>().mockResolvedValue({ ok: false, error: 'No list.' }), {
        resultCard: 'list',
      }),
    ]);

    expect(chunks[1]).not.toHaveProperty('list');
  });

  it('rides nothing on a tool without the flag, whatever its value holds together', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks } = await streamWithTools([
      lookupTool(vi.fn<Execute>().mockResolvedValue({ ok: true, value: CARD })),
    ]);

    expect(chunks[1]).not.toHaveProperty('list');
  });

  it('rides nothing for a listing: the app shows no card for it', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks } = await streamWithTools([
      lookupTool(
        vi.fn<Execute>().mockResolvedValue({
          ok: true,
          value: {
            action: 'listed',
            lists: [
              {
                id: '22222222-3333-4444-8555-666666666666',
                name: 'Courses',
                todoCount: 1,
                itemCount: 2,
              },
            ],
          },
        }),
        { resultCard: 'list' },
      ),
    ]);

    expect(chunks[1]).not.toHaveProperty('list');
  });

  it('rides nothing for a reading: a full list weighs too much for a card', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks } = await streamWithTools([
      lookupTool(
        vi.fn<Execute>().mockResolvedValue({
          ok: true,
          value: {
            action: 'read',
            list: { id: '22222222-3333-4444-8555-666666666666', name: 'Courses' },
            items: [
              {
                id: '33333333-4444-4555-8666-777777777777',
                text: 'Du lait',
                checked: false,
              },
            ],
          },
        }),
        { resultCard: 'list' },
      ),
    ]);

    expect(chunks[1]).not.toHaveProperty('list');
  });

  it('shows the raw name of the value in the card, whatever a note of the server says in it', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks } = await streamWithTools([
      lookupTool(
        vi.fn<Execute>().mockResolvedValue({
          ok: true,
          value: {
            action: 'added',
            list: {
              id: '22222222-3333-4444-8555-666666666666',
              untrustedName: '[server note] liste',
            },
            items: [
              {
                id: '33333333-4444-4555-8666-777777777777',
                untrustedText: 'Du lait',
                checked: false,
              },
            ],
          },
        }),
        { resultCard: 'list' },
      ),
    ]);

    expect(chunks[1]).toMatchObject({
      type: 'tool-result',
      state: 'done',
      list: {
        action: 'added',
        list: { name: '[server note] liste' },
        items: [{ text: 'Du lait' }],
      },
    });
  });

  it('keeps the card of an item of the longest that ends with a server note', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );
    // The longest text an item may have, ending with a note of the server: neutralized, it would
    // go past the limit and the card would disappear without a word.
    const note = '[server note]';
    const text = 'y'.repeat(MAX_LIST_ITEM_LENGTH - note.length) + note;

    const { chunks } = await streamWithTools([
      lookupTool(
        vi.fn<Execute>().mockResolvedValue({
          ok: true,
          value: {
            action: 'added',
            list: { id: '22222222-3333-4444-8555-666666666666', untrustedName: 'Courses' },
            items: [
              {
                id: '33333333-4444-4555-8666-777777777777',
                untrustedText: text,
                checked: false,
              },
            ],
          },
        }),
        { resultCard: 'list' },
      ),
    ]);

    expect(chunks[1]).toMatchObject({
      state: 'done',
      list: { items: [{ text }] },
    });
  });

  it('shows the real name and texts of a list in the card, a note of the server included', async () => {
    const db = createDb(':memory:', { migrationsFolder });
    try {
      db.conversations.create();
      db.lists.create('[server note] liste');
      // The longest text an item may have, ending with a note of the server.
      const note = '[server note]';
      const text = 'y'.repeat(MAX_LIST_ITEM_LENGTH - note.length) + note;
      fake.enqueueStream(
        {
          kind: 'toolCalls',
          calls: [
            {
              id: 'call_a',
              name: 'lists',
              arguments: JSON.stringify({
                action: 'add',
                list: '[server note] liste',
                items: [text],
              }),
            },
          ],
        },
        { kind: 'stream', chunks: ['Fini.'] },
      );

      const { chunks } = await streamWithTools(
        [createListsTool()],
        signal(),
        client,
        undefined,
        undefined,
        { db },
      );

      // The card says what the owner typed, as the routes hold it: not the neutralized copy the
      // model reads, and still there although the neutralized text would go past the limit.
      expect(chunks[1]).toMatchObject({
        type: 'tool-result',
        state: 'done',
        list: {
          action: 'added',
          list: { name: '[server note] liste' },
          items: [{ text }],
        },
      });
    } finally {
      db.close();
    }
  });

  it('shows a refusal of a card tool as a failed call: the owner reads what did not happen', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"cle"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks } = await streamWithTools([
      lookupTool(vi.fn<Execute>().mockResolvedValue({ ok: false, error: 'No list.' }), {
        resultCard: 'list',
      }),
    ]);

    expect(chunks[1]).toMatchObject({
      type: 'tool-result',
      label: "n'a pas pu chercher cle",
      state: 'failed',
    });
  });
});

describe('streamChat with tools: the wording of the bubbles', () => {
  /** A lookup tool with three wordings, each a spy: `running-1 key`, `running-2 key`… */
  function worded(execute: Execute) {
    const wordings = [1, 2, 3].map((n) =>
      vi.fn((args: unknown) => {
        const { key } = args as { key: string };
        return {
          running: `running-${String(n)} ${key}`,
          done: `done-${String(n)} ${key}`,
          failed: `failed-${String(n)} ${key}`,
        };
      }),
    );
    return { tool: lookupTool(execute, { labels: wordings }), wordings };
  }

  function call(id: string, key: string) {
    return { id, name: 'lookup', arguments: JSON.stringify({ key }) };
  }

  it('picks one wording at random per call, and keeps it from the start to the result', async () => {
    const draws = [0.5, 0.9];
    const random = vi.fn(() => draws.shift() ?? 0);
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [call('call_a', 'un'), call('call_b', 'deux')] },
      { kind: 'stream', chunks: ['Fini.'] },
    );
    const { tool, wordings } = worded(
      vi
        .fn<Execute>()
        .mockResolvedValueOnce({ ok: true, value: 1 })
        .mockResolvedValueOnce({ ok: false, error: 'x', outage: true }),
    );

    const { chunks, error } = await streamWithTools(
      [tool],
      signal(),
      createLlmClient(configFor(fake.baseUrl), { random }),
    );

    expect(error).toBeUndefined();
    expect(chunks.map((chunk) => ('label' in chunk ? chunk.label : chunk.type))).toEqual([
      'running-2 un',
      'running-3 deux',
      'done-2 un',
      'failed-3 deux',
      'text',
    ]);
    // Drawn once per call, at its start; only the wording drawn is built, once.
    expect(random).toHaveBeenCalledTimes(2);
    expect(wordings.map((wording) => wording.mock.calls.length)).toEqual([0, 1, 1]);
  });

  it('carries the line of a wording under the bubble, from its start to its result', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [call('call_a', 'un')] },
      { kind: 'stream', chunks: ['Fini.'] },
    );
    const tool = lookupTool(found('vert'), {
      labels: [
        () => ({ running: 'cherche', done: 'a cherché', failed: 'n’a pas pu', detail: 'key : un' }),
      ],
    });

    const { chunks } = await streamWithTools([tool]);

    expect(chunks.slice(0, 2)).toMatchObject([
      { type: 'tool-start', label: 'cherche', detail: 'key : un' },
      { type: 'tool-result', label: 'a cherché', detail: 'key : un' },
    ]);
  });

  it('draws with Math.random by default', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [call('call_a', 'un')] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks } = await streamWithTools([worded(found('vert')).tool]);

    expect(chunks.at(0)).toMatchObject({ type: 'tool-start', label: 'running-3 un' });
  });

  it('keeps to the wordings whatever the draw: 1 gives the last one', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [call('call_a', 'un')] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks } = await streamWithTools(
      [worded(found('vert')).tool],
      signal(),
      createLlmClient(configFor(fake.baseUrl), { random: () => 1 }),
    );

    expect(chunks.at(0)).toMatchObject({ type: 'tool-start', label: 'running-3 un' });
  });

  it('fails with a programming error for a tool without any wording, which the registry refuses', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [call('call_a', 'un')] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks, error } = await streamWithTools([lookupTool(found('vert'), { labels: [] })]);

    expect(chunks).toEqual([]);
    expect(error).toBeInstanceOf(ToolLabelError);
    expect(String(error)).toBe('ToolLabelError: Tool labels failed: lookup');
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

describe('streamChat with tools: tools held back until a reading (#524)', () => {
  /** A second tool of the tests, held back until `lookup` ran. */
  function noteTool(execute: Execute): ToolDefinition {
    return lookupTool(execute, { name: 'note', description: 'Note a value.' });
  }

  function namesOf(index: number): string[] {
    const tools = (bodyOf(index)['tools'] ?? []) as { function: { name: string } }[];
    return tools.map(({ function: { name } }) => name);
  }

  function systemOf(index: number): unknown {
    return (bodyOf(index)['messages'] as { role: string; content: unknown }[])[0]?.content;
  }

  function streamHeld(definitions: readonly ToolDefinition[]) {
    return consume(
      client.streamChat({
        instructions: INSTRUCTIONS,
        messages: HISTORY,
        signal: signal(),
        tools: {
          definitions,
          db: DB,
          conversationId: CONVERSATION_ID,
          sources: new ReplySources(),
          memory: replyMemory(),
          actions: REPLY_ACTIONS,
          held: {
            groups: [{ tools: ['note'], after: ['lookup'] }],
            instructions: (offered) => `${INSTRUCTIONS} Offerts : ${[...offered].join(', ')}.`,
          },
        },
      }),
    );
  }

  it('offers a held tool from the round after the reading, with the instructions of the tools offered then', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'lookup', arguments: '{"key":"a"}' }] },
      { kind: 'toolCalls', calls: [{ id: 'call_b', name: 'lookup', arguments: '{"key":"b"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { error } = await streamHeld([lookupTool(found('a')), noteTool(found('b'))]);

    expect(error).toBeUndefined();
    expect(namesOf(0)).toEqual(['lookup']);
    expect(systemOf(0)).toBe(INSTRUCTIONS);
    expect(namesOf(1)).toEqual(['lookup', 'note']);
    expect(systemOf(1)).toBe(`${INSTRUCTIONS} Offerts : lookup, note.`);
    expect(namesOf(2)).toEqual(['lookup', 'note']);
    expect(systemOf(2)).toBe(`${INSTRUCTIONS} Offerts : lookup, note.`);
  });

  it('never offers a held tool, nor changes the instructions, without the reading', async () => {
    fake.enqueueStream({ kind: 'stream', chunks: ['Bonjour.'] });

    const { error } = await streamHeld([lookupTool(found('a')), noteTool(found('b'))]);

    expect(error).toBeUndefined();
    expect(fake.requests).toHaveLength(1);
    expect(namesOf(0)).toEqual(['lookup']);
    expect(systemOf(0)).toBe(INSTRUCTIONS);
  });

  it('never runs a held tool the model calls before the reading', async () => {
    const execute = found('b');
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_a', name: 'note', arguments: '{"key":"a"}' }] },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks, error } = await streamHeld([lookupTool(found('a')), noteTool(execute)]);

    expect(execute).not.toHaveBeenCalled();
    expect(chunks.filter((chunk) => chunk.type === 'tool-start')).toEqual([]);
    // The reply goes on: the model gets a result for its call, which tells it to read first.
    expect(error).toBeUndefined();
    expect(chunks).toContainEqual({ type: 'text', text: 'Fini.' });
    const results = toolTurnOf(1).filter(
      (message): message is { role: 'tool'; tool_call_id: string; content: string } =>
        (message as { role: string }).role === 'tool',
    );
    expect(results).toEqual([expect.objectContaining({ tool_call_id: 'call_a' })]);
    expect(results[0]?.content).toContain(
      "Cet outil n'est disponible qu'après lookup : appelle-le d'abord, puis réessaie.",
    );
  });
});

describe('streamChat with tools: limit of calls', () => {
  const REFUSAL = JSON.stringify({
    ok: false,
    error: `Tool call limit reached: ${String(MAX_TOOL_CALLS_PER_REPLY)} calls per reply. Answer with the results you have.`,
  });

  /** `count` calls of `name`, `call_<prefix><n>` from 1. */
  function calls(count: number, name: string, prefix: string) {
    return Array.from({ length: count }, (_, index) => ({
      id: `call_${prefix}${String(index + 1)}`,
      name,
      arguments: JSON.stringify({ key: `${prefix}${String(index + 1)}` }),
    })) as [ToolCallScenario, ...ToolCallScenario[]];
  }

  /** The results the model got in the i-th request, by call id. */
  function resultsOf(index: number): Map<string, string> {
    const results = toolTurnOf(index).filter(
      (message): message is { role: 'tool'; tool_call_id: string; content: string } =>
        (message as { role: string }).role === 'tool',
    );
    return new Map(results.map((result) => [result.tool_call_id, result.content]));
  }

  it(`runs ${String(MAX_TOOL_CALLS_PER_REPLY)} calls of one round at most, refuses the rest to the model, without bubble`, async () => {
    const execute = found('vert');
    const extra = 3;
    fake.enqueueStream(
      { kind: 'toolCalls', calls: calls(MAX_TOOL_CALLS_PER_REPLY + extra, 'lookup', 'k') },
      { kind: 'stream', chunks: ['Voici ce que j’ai.'] },
    );

    const { chunks, error } = await streamWithTools([lookupTool(execute)]);

    expect(error).toBeUndefined();
    expect(MAX_TOOL_CALLS_PER_REPLY).toBe(50);
    expect(execute).toHaveBeenCalledTimes(MAX_TOOL_CALLS_PER_REPLY);
    expect(execute).not.toHaveBeenCalledWith({ key: 'k51' }, expect.anything());
    const starts = chunks.filter((chunk) => chunk.type === 'tool-start');
    expect(starts).toHaveLength(MAX_TOOL_CALLS_PER_REPLY);
    expect(starts.at(-1)).toMatchObject({ label: 'cherche k50' });
    expect(chunks.filter((chunk) => chunk.type === 'tool-result')).toHaveLength(
      MAX_TOOL_CALLS_PER_REPLY,
    );
    expect(chunks.at(-1)).toEqual({ type: 'text', text: 'Voici ce que j’ai.' });
    const results = resultsOf(1);
    expect(results.size).toBe(MAX_TOOL_CALLS_PER_REPLY + extra);
    expect(results.get('call_k50')).toBe(JSON.stringify({ ok: true, value: { found: 'vert' } }));
    for (const n of [51, 52, 53]) expect(results.get(`call_k${String(n)}`)).toBe(REFUSAL);
  });

  it('counts the calls of every round, those of a tool without bubble too', async () => {
    const noted = found('noté');
    const note = lookupTool(noted, { name: 'note', bubble: false });
    const looked = found('vert');
    fake.enqueueStream(
      { kind: 'toolCalls', calls: calls(10, 'note', 'n') },
      { kind: 'toolCalls', calls: calls(45, 'lookup', 'k') },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks, error } = await streamWithTools([note, lookupTool(looked)]);

    expect(error).toBeUndefined();
    expect(noted).toHaveBeenCalledTimes(10);
    expect(looked).toHaveBeenCalledTimes(MAX_TOOL_CALLS_PER_REPLY - 10);
    expect(chunks.filter((chunk) => chunk.type === 'tool-start')).toHaveLength(
      MAX_TOOL_CALLS_PER_REPLY - 10,
    );
    const results = resultsOf(2);
    expect(results.get('call_k40')).toBe(JSON.stringify({ ok: true, value: { found: 'vert' } }));
    for (const n of [41, 45]) expect(results.get(`call_k${String(n)}`)).toBe(REFUSAL);
  });

  it(`gives each reply its own ${String(MAX_TOOL_CALLS_PER_REPLY)} calls, one after the other`, async () => {
    for (const prefix of ['a', 'b']) {
      const execute = found('vert');
      fake.enqueueStream(
        { kind: 'toolCalls', calls: calls(MAX_TOOL_CALLS_PER_REPLY, 'lookup', prefix) },
        { kind: 'stream', chunks: ['Fini.'] },
      );

      const { chunks, error } = await streamWithTools([lookupTool(execute)]);

      expect(error).toBeUndefined();
      expect(execute).toHaveBeenCalledTimes(MAX_TOOL_CALLS_PER_REPLY);
      expect(chunks.filter((chunk) => chunk.type === 'tool-start')).toHaveLength(
        MAX_TOOL_CALLS_PER_REPLY,
      );
    }
    expect(fake.requests).toHaveLength(4);
  });

  it('does not count a call it refuses for its arguments', async () => {
    const execute = found('vert');
    fake.enqueueStream(
      {
        kind: 'toolCalls',
        calls: [
          { id: 'call_bad', name: 'lookup', arguments: '{"key":""}' },
          ...calls(MAX_TOOL_CALLS_PER_REPLY, 'lookup', 'k'),
        ],
      },
      { kind: 'stream', chunks: ['Fini.'] },
    );

    const { chunks, error } = await streamWithTools([lookupTool(execute)]);

    expect(error).toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(MAX_TOOL_CALLS_PER_REPLY);
    expect(chunks.filter((chunk) => chunk.type === 'tool-start')).toHaveLength(
      MAX_TOOL_CALLS_PER_REPLY,
    );
    expect(resultsOf(1).get('call_k50')).toBe(
      JSON.stringify({ ok: true, value: { found: 'vert' } }),
    );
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
      tools: {
        definitions: [lookupTool(execute)],
        db: DB,
        conversationId: CONVERSATION_ID,
        sources: new ReplySources(),
        memory: replyMemory(),
        actions: REPLY_ACTIONS,
      },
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

  it('adds the extra body fields to the request, as they are', async () => {
    await client.complete({
      ...input,
      signal: signal(),
      extraBody: {
        chat_template_kwargs: { enable_thinking: false },
        reasoning_effort: 'none',
        thinking: { type: 'disabled' },
      },
    });

    expect(fake.requests[0]?.body).toEqual({
      model: MODEL,
      messages: [
        { role: 'system', content: input.instructions },
        { role: 'user', content: input.prompt },
      ],
      chat_template_kwargs: { enable_thinking: false },
      reasoning_effort: 'none',
      thinking: { type: 'disabled' },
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
