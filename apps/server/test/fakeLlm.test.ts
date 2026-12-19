import { connect } from 'node:net';
import { streamText, tool } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createChatModel, QUIET } from '../src/llm/client.js';
import {
  DOCUMENT_TEXT_NOTE,
  SCANNED_IMAGES_NOTE,
  SCANNED_UNREADABLE_NOTE,
} from '../src/llm/documents.js';
import {
  closedPortUrl,
  lastUserDocuments,
  lastUserImages,
  startFakeLlm,
  type FakeLlm,
  type FakeLlmTimers,
} from './fakeLlm.js';

/**
 * Timers handed to the fake. They pass through to the real ones until `hold()` is called; after
 * that every delay of the fake stays pending until the test calls `release()`. Delay tests thus
 * assert order and causality, never wall-clock timing or TCP read boundaries.
 */
class HeldTimer {
  constructor(
    readonly callback: () => void,
    readonly ms: number,
  ) {}
}

class ManualTimers implements FakeLlmTimers {
  private held = false;
  readonly pending: HeldTimer[] = [];

  hold(): void {
    this.held = true;
  }

  setTimeout(callback: () => void, ms: number): unknown {
    if (!this.held) return setTimeout(callback, ms);
    const timer = new HeldTimer(callback, ms);
    this.pending.push(timer);
    return timer;
  }

  clearTimeout(handle: unknown): void {
    if (!(handle instanceof HeldTimer)) {
      clearTimeout(handle as NodeJS.Timeout);
      return;
    }
    const index = this.pending.indexOf(handle);
    if (index >= 0) this.pending.splice(index, 1);
  }

  /** Waits until the fake is blocked on a delay, then lets that delay elapse. */
  async release(): Promise<void> {
    await vi.waitFor(() => {
      expect(this.pending.length).toBeGreaterThan(0);
    });
    this.pending.shift()?.callback();
  }
}

let fake: FakeLlm;
let timers: ManualTimers;

beforeEach(async () => {
  timers = new ManualTimers();
  fake = await startFakeLlm({ timers });
});

afterEach(async () => {
  await fake.close();
});

function post(
  body: unknown,
  init: { signal?: AbortSignal; headers?: Record<string, string> } = {},
) {
  return fetch(`${fake.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...init.headers },
    body: JSON.stringify(body),
    ...(init.signal ? { signal: init.signal } : {}),
  });
}

const streamBody = { model: 'm', stream: true, messages: [{ role: 'user', content: 'salut' }] };
const jsonBody = { model: 'm', messages: [{ role: 'user', content: 'salut' }] };

interface ToolCallDelta {
  index: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface Chunk {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: {
    index: number;
    delta: {
      role?: string;
      content?: string;
      reasoning_content?: string;
      tool_calls?: ToolCallDelta[];
    };
    finish_reason: string | null;
  }[];
}

/** Parses the `data:` lines of an SSE body; `[DONE]` is returned as the string. */
function parseSse(raw: string): (Chunk | '[DONE]')[] {
  return raw
    .split('\n\n')
    .filter((block) => block.length > 0)
    .map((block) => {
      expect(block.startsWith('data: ')).toBe(true);
      const payload = block.slice('data: '.length);
      return payload === '[DONE]' ? '[DONE]' : (JSON.parse(payload) as Chunk);
    });
}

describe('startFakeLlm', () => {
  it('listens on 127.0.0.1 with a /v1 base url', () => {
    expect(fake.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  });

  it('streams chunks in order in OpenAI format and ends with [DONE]', async () => {
    fake.enqueueStream({ kind: 'stream', chunks: ['Bon', 'jour', ' !'] });
    const res = await post(streamBody);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const events = parseSse(await res.text());
    expect(events.at(-1)).toBe('[DONE]');
    const chunks = events.slice(0, -1) as Chunk[];
    // 3 content chunks + 1 final chunk
    expect(chunks).toHaveLength(4);
    expect(chunks.slice(0, 3).map((c) => c.choices[0]?.delta.content)).toEqual([
      'Bon',
      'jour',
      ' !',
    ]);
    for (const chunk of chunks) {
      expect(chunk.object).toBe('chat.completion.chunk');
      expect(chunk.id).toMatch(/^chatcmpl-/);
      expect(typeof chunk.created).toBe('number');
      expect(typeof chunk.model).toBe('string');
      expect(chunk.choices[0]?.index).toBe(0);
    }
    expect(chunks[0]?.choices[0]?.delta.role).toBe('assistant');
    expect(chunks.slice(0, 3).every((c) => c.choices[0]?.finish_reason === null)).toBe(true);
    const last = chunks[3];
    expect(last?.choices[0]?.delta).toEqual({});
    expect(last?.choices[0]?.finish_reason).toBe('stop');
  });

  it('delays chunks without reordering them', async () => {
    fake.enqueueStream({
      kind: 'stream',
      chunks: ['a', 'b'],
      chunkDelayMs: 3,
      firstChunkDelayMs: 3,
    });
    const res = await post(streamBody);
    const events = parseSse(await res.text()).slice(0, 2) as Chunk[];
    expect(events.map((c) => c.choices[0]?.delta.content)).toEqual(['a', 'b']);
  });

  it('records body, headers and stream flag of each request', async () => {
    await post(streamBody, { headers: { authorization: 'Bearer secret-key' } });
    await post(jsonBody);
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[0]?.body).toEqual(streamBody);
    expect(fake.requests[0]?.headers.authorization).toBe('Bearer secret-key');
    expect(fake.requests[0]?.stream).toBe(true);
    expect(fake.requests[1]?.body).toEqual(jsonBody);
    expect(fake.requests[1]?.stream).toBe(false);
    expect(fake.requests[0]?.aborted).toBe(false);
  });

  it('defaults to a stream containing "ok" and a JSON reply "ok"', async () => {
    const streamed = parseSse(await (await post(streamBody)).text());
    expect((streamed[0] as Chunk).choices[0]?.delta.content).toBe('ok');
    expect(streamed.at(-1)).toBe('[DONE]');

    const json = (await (await post(jsonBody)).json()) as {
      object: string;
      choices: { message: { role: string; content: string }; finish_reason: string }[];
      usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
    };
    expect(json.object).toBe('chat.completion');
    expect(json.choices[0]?.message).toEqual({ role: 'assistant', content: 'ok' });
    expect(json.choices[0]?.finish_reason).toBe('stop');
    expect(json.usage.total_tokens).toBe(json.usage.prompt_tokens + json.usage.completion_tokens);
  });

  it('error returns the requested status and body in the stream queue', async () => {
    fake.enqueueStream({ kind: 'error', status: 429, body: { error: { message: 'slow down' } } });
    const res = await post(streamBody);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: { message: 'slow down' } });
  });

  it('error returns the requested status and body in the json queue', async () => {
    fake.enqueueJson({ kind: 'error', status: 503, body: { custom: true } });
    const res = await post(jsonBody);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ custom: true });
  });

  it('error uses a default body', async () => {
    fake.enqueueStream({ kind: 'error', status: 500 });
    const res = await post(streamBody);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { message: 'fake error', type: 'server_error' } });
  });

  it('redirect answers 307 with the location, and a following client re-posts the body there', async () => {
    const target = await startFakeLlm();
    try {
      const location = `${target.baseUrl}/chat/completions`;
      fake.enqueueStream({ kind: 'redirect', location }, { kind: 'redirect', location });

      const manual = await fetch(`${fake.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(streamBody),
        redirect: 'manual',
      });
      expect(manual.status).toBe(307);
      expect(manual.headers.get('location')).toBe(location);
      expect(target.requests).toHaveLength(0);

      const followed = await post(streamBody);
      expect(followed.status).toBe(200);
      await followed.text();
      expect(target.requests).toHaveLength(1);
      expect(target.requests[0]?.body).toEqual(streamBody);
    } finally {
      await target.close();
    }
  });

  it('cut drops the connection after the chunks', async () => {
    fake.enqueueStream({ kind: 'cut', chunks: ['a', 'b'] });
    const res = await post(streamBody);
    const reader = bodyReader(res);
    const decoder = new TextDecoder();
    let received = '';
    await expect(
      (async () => {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          received += decoder.decode(value);
        }
      })(),
    ).rejects.toThrow();
    expect(received).toContain('"content":"b"');
    expect(received).not.toContain('[DONE]');
  });

  it('truncated ends cleanly without finish_reason nor [DONE]', async () => {
    fake.enqueueStream({ kind: 'truncated', chunks: ['a', 'b'] });
    const res = await post(streamBody);
    const events = parseSse(await res.text()) as Chunk[];
    expect(events).toHaveLength(2);
    expect(events.map((c) => c.choices[0]?.delta.content)).toEqual(['a', 'b']);
    expect(events.every((c) => c.choices[0]?.finish_reason === null)).toBe(true);
  });

  it('stall sends the chunks then keeps the connection open', async () => {
    fake.enqueueStream({ kind: 'stall', chunks: ['a'] });
    const controller = new AbortController();
    const res = await post(streamBody, { signal: controller.signal });
    const reader = bodyReader(res);
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('"content":"a"');
    // The next read stays pending until the client gives up.
    const next = reader.read();
    const outcome = await Promise.race([
      next.then(() => 'data'),
      new Promise((resolve) =>
        setImmediate(() => {
          resolve('pending');
        }),
      ),
    ]);
    expect(outcome).toBe('pending');
    next.catch(() => undefined);
    controller.abort();
    await waitForAborted(0);
  });

  it('hang never answers and records aborted when the client gives up', async () => {
    fake.enqueueStream({ kind: 'hang' });
    const controller = new AbortController();
    const pending = post(streamBody, { signal: controller.signal });
    pending.catch(() => undefined);
    await waitForRequests(1);
    expect(fake.requests[0]?.aborted).toBe(false);
    controller.abort();
    await expect(pending).rejects.toThrow();
    await waitForAborted(0);
  });

  it('hang works in the json queue too', async () => {
    fake.enqueueJson({ kind: 'hang' });
    const controller = new AbortController();
    const pending = post(jsonBody, { signal: controller.signal });
    pending.catch(() => undefined);
    await waitForRequests(1);
    controller.abort();
    await waitForAborted(0);
  });

  it('does not flag a completed request as aborted', async () => {
    await (await post(streamBody)).text();
    await (await post(jsonBody)).text();
    expect(fake.requests.map((r) => r.aborted)).toEqual([false, false]);
  });

  it('reasoning sends reasoning chunks before the text', async () => {
    fake.enqueueStream({ kind: 'reasoning', reasoning: ['hm', 'ok'], chunks: ['Réponse'] });
    const events = parseSse(await (await post(streamBody)).text());
    const chunks = events.slice(0, -1) as Chunk[];
    const deltas = chunks.map((c) => c.choices[0]?.delta);
    expect(deltas[0]).toMatchObject({ role: 'assistant', reasoning_content: 'hm' });
    expect(deltas[1]).toMatchObject({ reasoning_content: 'ok' });
    expect(deltas[2]).toMatchObject({ content: 'Réponse' });
    expect(deltas[0]).not.toHaveProperty('content');
    expect(chunks.at(-1)?.choices[0]?.finish_reason).toBe('stop');
    expect(events.at(-1)).toBe('[DONE]');
  });

  it('json returns a complete response', async () => {
    fake.enqueueJson({ kind: 'json', content: 'Un titre' });
    const res = await post(jsonBody);
    expect(res.headers.get('content-type')).toContain('application/json');
    const body = (await res.json()) as { choices: { message: { content: string } }[] };
    expect(body.choices[0]?.message.content).toBe('Un titre');
  });

  it('toolCall returns a tool call with finish_reason tool_calls', async () => {
    fake.enqueueJson({ kind: 'toolCall', name: 'lookup', arguments: '{"q":"x"}' });
    const body = (await (await post(jsonBody)).json()) as {
      choices: {
        message: {
          content: unknown;
          tool_calls: { id: string; type: string; function: { name: string; arguments: string } }[];
        };
        finish_reason: string;
      }[];
    };
    const choice = body.choices[0];
    if (!choice) throw new Error('no choice');
    expect(choice.finish_reason).toBe('tool_calls');
    expect(choice.message.content).toBeNull();
    expect(choice.message.tool_calls).toHaveLength(1);
    expect(choice.message.tool_calls[0]).toMatchObject({
      type: 'function',
      function: { name: 'lookup', arguments: '{"q":"x"}' },
    });
    expect(choice.message.tool_calls[0]?.id).toEqual(expect.any(String));
  });

  it('a json request does not consume the stream queue, and vice versa', async () => {
    fake.enqueueStream({ kind: 'stream', chunks: ['flux'] });
    fake.enqueueJson({ kind: 'json', content: 'complet' });
    const json = (await (await post(jsonBody)).json()) as {
      choices: { message: { content: string } }[];
    };
    expect(json.choices[0]?.message.content).toBe('complet');
    const events = parseSse(await (await post(streamBody)).text());
    expect((events[0] as Chunk).choices[0]?.delta.content).toBe('flux');
  });

  it('consumes the scenarios of a queue in order, then falls back to the default', async () => {
    fake.enqueueStream({ kind: 'stream', chunks: ['un'] }, { kind: 'stream', chunks: ['deux'] });
    const contents: (string | undefined)[] = [];
    for (let i = 0; i < 3; i++) {
      const events = parseSse(await (await post(streamBody)).text());
      contents.push((events[0] as Chunk).choices[0]?.delta.content);
    }
    expect(contents).toEqual(['un', 'deux', 'ok']);
  });

  it('close() also closes pending connections', async () => {
    fake.enqueueStream({ kind: 'hang' }, { kind: 'stall', chunks: ['a'] });
    post(streamBody).catch(() => undefined);
    const stalled = post(streamBody);
    stalled.catch(() => undefined);
    await waitForRequests(2);
    await expect(fake.close()).resolves.toBeUndefined();
  });
});

describe('fake behaviour details', () => {
  const pendingTick = (): Promise<string> =>
    new Promise((resolve) => {
      setImmediate(() => {
        resolve('pending');
      });
    });

  it('serves a stream request first without taking the json scenario', async () => {
    fake.enqueueStream({ kind: 'stream', chunks: ['flux'] });
    fake.enqueueJson({ kind: 'json', content: 'complet' });
    const events = parseSse(await (await post(streamBody)).text());
    expect((events[0] as Chunk).choices[0]?.delta.content).toBe('flux');
    const json = (await (await post(jsonBody)).json()) as {
      choices: { message: { content: string } }[];
    };
    expect(json.choices[0]?.message.content).toBe('complet');
  });

  /**
   * Accumulates the body in the background, so assertions never depend on how TCP splits or
   * coalesces the writes into `read()` calls.
   */
  function collect(res: Response): {
    text: string;
    reader: ReadableStreamDefaultReader<Uint8Array>;
  } {
    const reader = bodyReader(res);
    const received = { text: '', reader };
    const decoder = new TextDecoder();
    void (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        received.text += decoder.decode(value, { stream: true });
      }
    })().catch(() => undefined);
    return received;
  }

  async function waitForText(received: { text: string }, fragment: string): Promise<void> {
    await vi.waitFor(() => {
      expect(received.text).toContain(fragment);
    });
  }

  it('chunkDelayMs holds back the next chunk until its delay elapses', async () => {
    timers.hold();
    fake.enqueueStream({ kind: 'stream', chunks: ['a', 'b'], chunkDelayMs: 20 });
    const received = collect(await post(streamBody));
    await waitForText(received, '"content":"a"');
    // The fake is blocked on the chunk delay: "b" cannot have been written yet.
    expect(timers.pending.map((t) => t.ms)).toEqual([20]);
    await pendingTick();
    expect(received.text).not.toContain('"content":"b"');
    await timers.release();
    await waitForText(received, '"content":"b"');
    await received.reader.cancel();
  });

  it('firstChunkDelayMs: headers arrive while the first chunk is held back', async () => {
    timers.hold();
    fake.enqueueStream({ kind: 'stream', chunks: ['a'], firstChunkDelayMs: 20 });
    const res = await post(streamBody);
    expect(res.status).toBe(200);
    expect(timers.pending.map((t) => t.ms)).toEqual([20]);
    const received = collect(res);
    await pendingTick();
    expect(received.text).toBe('');
    await timers.release();
    await waitForText(received, '"content":"a"');
  });

  it('reasoning with chunkDelayMs sends each chunk only after its delay elapses', async () => {
    timers.hold();
    fake.enqueueStream({
      kind: 'reasoning',
      reasoning: ['r1', 'r2'],
      chunks: ['t'],
      chunkDelayMs: 5,
    });
    const received = collect(await post(streamBody));

    await waitForText(received, '"reasoning_content":"r1"');
    expect(timers.pending.map((t) => t.ms)).toEqual([5]);
    await pendingTick();
    expect(received.text).not.toContain('r2');

    await timers.release();
    await waitForText(received, '"reasoning_content":"r2"');
    expect(timers.pending.map((t) => t.ms)).toEqual([5]);
    await pendingTick();
    expect(received.text).not.toContain('"content":"t"');

    await timers.release();
    await waitForText(received, '"content":"t"');
    await received.reader.cancel();
  });

  it('stall with no chunks still answers 200, unlike hang', async () => {
    fake.enqueueStream({ kind: 'stall', chunks: [] });
    const controller = new AbortController();
    const res = await post(streamBody, { signal: controller.signal });
    expect(res.status).toBe(200);
    controller.abort();
  });

  it('close() clears the delay timer of a long firstChunkDelayMs', async () => {
    const delayMs = 600_000;
    const created: unknown[] = [];
    const cleared: unknown[] = [];
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn: () => void, ms?: number) => {
      const handle = realSetTimeout(fn, ms);
      if (ms === delayMs) created.push(handle);
      return handle;
    });
    vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((handle?: NodeJS.Timeout) => {
      cleared.push(handle);
      realClearTimeout(handle);
    }) as typeof clearTimeout);
    // A fake without options: this test covers the default (global) timers.
    const own = await startFakeLlm();
    try {
      own.enqueueStream({ kind: 'stream', chunks: ['a'], firstChunkDelayMs: delayMs });
      const res = await fetch(`${own.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(streamBody),
      });
      bodyReader(res)
        .read()
        .catch(() => undefined);
      expect(created).toHaveLength(1);
      await own.close();
      await vi.waitFor(() => {
        expect(cleared).toContain(created[0]);
      });
    } finally {
      vi.restoreAllMocks();
      await own.close();
    }
  });

  it('an upload aborted mid-body does not crash and is not served', async () => {
    const { port } = new URL(fake.baseUrl);
    const socket = connect(Number(port), '127.0.0.1');
    await new Promise<void>((resolve) => {
      socket.once('connect', resolve);
    });
    socket.write(
      'POST /v1/chat/completions HTTP/1.1\r\nHost: x\r\ncontent-type: application/json\r\ncontent-length: 1000\r\n\r\n{"stream":',
    );
    socket.destroy();
    // A later request is still served normally.
    const res = await post(jsonBody);
    expect(res.status).toBe(200);
  });

  it('cut leaves aborted false', async () => {
    fake.enqueueStream({ kind: 'cut', chunks: ['a'] });
    const res = await post(streamBody);
    await res.text().catch(() => undefined);
    // Wait for the server side to see the connection close.
    await vi.waitFor(() => {
      expect(fake.requests).toHaveLength(1);
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(fake.requests[0]?.aborted).toBe(false);
  });

  it('close() on a pending hang leaves aborted false, a client abort sets it', async () => {
    fake.enqueueStream({ kind: 'hang' }, { kind: 'hang' });
    const controller = new AbortController();
    const first = post(streamBody, { signal: controller.signal });
    first.catch(() => undefined);
    const second = post(streamBody);
    second.catch(() => undefined);
    await waitForRequests(2);
    controller.abort();
    await waitForAborted(0);
    await fake.close();
    await expect(second).rejects.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
    expect(fake.requests.map((r) => r.aborted)).toEqual([true, false]);
  });

  it('answers 404 on unknown routes without consuming scenarios', async () => {
    fake.enqueueStream({ kind: 'stream', chunks: ['flux'] });
    fake.enqueueJson({ kind: 'json', content: 'complet' });
    const get = await fetch(`${fake.baseUrl}/nope`);
    expect(get.status).toBe(404);
    expect(await get.json()).toHaveProperty('error');
    const other = await fetch(`${fake.baseUrl}/other`, {
      method: 'POST',
      body: JSON.stringify(streamBody),
    });
    expect(other.status).toBe(404);
    const wrongMethod = await fetch(`${fake.baseUrl}/chat/completions`);
    expect(wrongMethod.status).toBe(404);
    expect(fake.requests).toHaveLength(3);
    const events = parseSse(await (await post(streamBody)).text());
    expect((events[0] as Chunk).choices[0]?.delta.content).toBe('flux');
    const json = (await (await post(jsonBody)).json()) as {
      choices: { message: { content: string } }[];
    };
    expect(json.choices[0]?.message.content).toBe('complet');
  });

  it('records method and url', async () => {
    await post(jsonBody);
    await fetch(`${fake.baseUrl}/nope`);
    expect(fake.requests.map((r) => [r.method, r.url])).toEqual([
      ['POST', '/v1/chat/completions'],
      ['GET', '/v1/nope'],
    ]);
  });

  it('uses the default error body in the json queue', async () => {
    fake.enqueueJson({ kind: 'error', status: 500 });
    const res = await post(jsonBody);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { message: 'fake error', type: 'server_error' } });
  });

  it('treats stream: "true" as a non-stream request', async () => {
    fake.enqueueJson({ kind: 'json', content: 'complet' });
    const res = await post({ ...jsonBody, stream: 'true' });
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(fake.requests[0]?.stream).toBe(false);
  });
});

describe('toolCalls stream scenario', () => {
  /** The chunks of a stream body, without the final `[DONE]` (checked to be there). */
  async function streamChunks(res: Response): Promise<Chunk[]> {
    const events = parseSse(await res.text());
    expect(events.at(-1)).toBe('[DONE]');
    return events.slice(0, -1) as Chunk[];
  }

  function toolCallDeltas(chunks: Chunk[]): ToolCallDelta[] {
    return chunks.flatMap((chunk) => chunk.choices[0]?.delta.tool_calls ?? []);
  }

  /** Rebuilds the calls the way a client does: by index, concatenating argument fragments. */
  function assemble(chunks: Chunk[]): { id?: string; name?: string; arguments: string }[] {
    const calls: { id?: string; name?: string; arguments: string }[] = [];
    for (const delta of toolCallDeltas(chunks)) {
      const call = (calls[delta.index] ??= { arguments: '' });
      if (delta.id !== undefined) call.id = delta.id;
      if (delta.function?.name !== undefined) call.name = delta.function.name;
      call.arguments += delta.function?.arguments ?? '';
    }
    return calls;
  }

  it('streams a tool call as OpenAI deltas and ends with finish_reason tool_calls', async () => {
    fake.enqueueStream({
      kind: 'toolCalls',
      calls: [{ name: 'lookup', arguments: '{"q":"une valeur"}' }],
    });
    const res = await post(streamBody);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const chunks = await streamChunks(res);

    expect(chunks[0]?.choices[0]?.delta.role).toBe('assistant');
    expect(chunks.every((c) => c.choices[0]?.delta.content === undefined)).toBe(true);
    for (const chunk of chunks) {
      expect(chunk.object).toBe('chat.completion.chunk');
      expect(chunk.id).toBe(chunks[0]?.id);
    }

    // The first delta of a call carries its id, type and name; the arguments follow in pieces.
    const deltas = toolCallDeltas(chunks);
    expect(deltas[0]).toEqual({
      index: 0,
      id: expect.stringMatching(/^call_/) as unknown,
      type: 'function',
      function: { name: 'lookup', arguments: '' },
    });
    const fragments = deltas.slice(1);
    expect(fragments.length).toBeGreaterThan(1);
    for (const fragment of fragments) {
      expect(fragment).toEqual({
        index: 0,
        function: { arguments: expect.any(String) as unknown },
      });
    }
    expect(fragments.map((f) => f.function?.arguments).join('')).toBe('{"q":"une valeur"}');

    const last = chunks.at(-1);
    expect(last?.choices[0]?.delta).toEqual({});
    expect(last?.choices[0]?.finish_reason).toBe('tool_calls');
    expect(chunks.slice(0, -1).every((c) => c.choices[0]?.finish_reason === null)).toBe(true);
  });

  it('sends the text chunks before the calls', async () => {
    fake.enqueueStream({
      kind: 'toolCalls',
      chunks: ['Je ', 'regarde.'],
      calls: [{ name: 'lookup', arguments: '{}' }],
    });
    const chunks = await streamChunks(await post(streamBody));
    expect(chunks[0]?.choices[0]?.delta).toEqual({ role: 'assistant', content: 'Je ' });
    expect(chunks[1]?.choices[0]?.delta).toEqual({ content: 'regarde.' });
    expect(chunks.slice(2, -1).every((c) => c.choices[0]?.delta.tool_calls !== undefined)).toBe(
      true,
    );
    expect(assemble(chunks)).toMatchObject([{ name: 'lookup', arguments: '{}' }]);
  });

  it('streams several calls one after the other, each with its own index and id', async () => {
    fake.enqueueStream({
      kind: 'toolCalls',
      calls: [
        { name: 'first', arguments: '{"a":1}' },
        { name: 'second', arguments: '{"b":2}' },
      ],
    });
    const chunks = await streamChunks(await post(streamBody));
    const indexes = toolCallDeltas(chunks).map((d) => d.index);
    // All the deltas of the first call come before those of the second.
    expect(indexes).toEqual([...indexes].sort((x, y) => x - y));
    expect(new Set(indexes)).toEqual(new Set([0, 1]));
    const calls = assemble(chunks);
    expect(calls).toMatchObject([
      { name: 'first', arguments: '{"a":1}' },
      { name: 'second', arguments: '{"b":2}' },
    ]);
    expect(calls[0]?.id).not.toBe(calls[1]?.id);
    // One call per chunk, as the real protocol streams them.
    expect(chunks.every((c) => (c.choices[0]?.delta.tool_calls?.length ?? 0) <= 1)).toBe(true);
  });

  it('sends only the first delta of a call whose arguments are empty', async () => {
    fake.enqueueStream({ kind: 'toolCalls', calls: [{ name: 'now', arguments: '' }] });
    const deltas = toolCallDeltas(await streamChunks(await post(streamBody)));
    expect(deltas).toEqual([
      {
        index: 0,
        id: expect.stringMatching(/^call_/) as unknown,
        type: 'function',
        function: { name: 'now', arguments: '' },
      },
    ]);
  });

  it('refuses two calls with the same given id in one scenario', () => {
    // The SDK would silently rename the second call, misleading any test about its result.
    expect(() => {
      fake.enqueueStream({
        kind: 'toolCalls',
        calls: [
          { id: 'call_same', name: 'lookup', arguments: '{}' },
          { id: 'call_same', name: 'lookup', arguments: '{}' },
        ],
      });
    }).toThrow('Duplicate tool call id: call_same');
  });

  it('uses the given call id, and a fresh one otherwise', async () => {
    fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ id: 'call_given', name: 'lookup', arguments: '{}' }] },
      { kind: 'toolCalls', calls: [{ name: 'lookup', arguments: '{}' }] },
      { kind: 'toolCalls', calls: [{ name: 'lookup', arguments: '{}' }] },
    );
    const ids: (string | undefined)[] = [];
    for (let i = 0; i < 3; i++)
      ids.push(assemble(await streamChunks(await post(streamBody)))[0]?.id);
    expect(ids[0]).toBe('call_given');
    expect(ids[1]).toMatch(/^call_/);
    expect(ids[2]).toMatch(/^call_/);
    expect(ids[1]).not.toBe(ids[2]);
  });

  it('plays in series: a tool call, then text for the request that carries the result', async () => {
    fake.enqueueStream(
      {
        kind: 'toolCalls',
        calls: [{ id: 'call_1', name: 'lookup', arguments: '{"q":"x"}' }],
      },
      { kind: 'stream', chunks: ['Voilà.'] },
    );
    const first = assemble(await streamChunks(await post(streamBody)));
    expect(first).toMatchObject([{ id: 'call_1', name: 'lookup' }]);

    const followUp = {
      ...streamBody,
      messages: [
        ...streamBody.messages,
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'call_1',
              type: 'function',
              function: { name: 'lookup', arguments: '{"q":"x"}' },
            },
          ],
        },
        { role: 'tool', tool_call_id: 'call_1', content: '{"ok":true}' },
      ],
    };
    const second = await streamChunks(await post(followUp));
    expect(second[0]?.choices[0]?.delta.content).toBe('Voilà.');
    expect(second.at(-1)?.choices[0]?.finish_reason).toBe('stop');
    expect(fake.requests[1]?.body).toEqual(followUp);
  });

  it('is understood by the SDK as a tool call with its arguments', async () => {
    fake.enqueueStream({
      kind: 'toolCalls',
      chunks: ['Un instant.'],
      calls: [
        { id: 'call_a', name: 'lookup', arguments: '{"q":"x"}' },
        { id: 'call_b', name: 'lookup', arguments: '{"q":"y"}' },
      ],
    });
    const result = streamText({
      ...QUIET,
      model: createChatModel({
        baseUrl: fake.baseUrl,
        apiKey: 'test-key',
        model: 'm',
        idleTimeoutMs: 5000,
      }),
      prompt: 'salut',
      // No `execute`: the SDK reports the calls and stops, without a second request.
      tools: { lookup: tool({ inputSchema: z.object({ q: z.string() }) }) },
    });
    expect(await result.text).toBe('Un instant.');
    expect(await result.finishReason).toBe('tool-calls');
    expect(
      (await result.toolCalls).map((call) => ({
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        input: call.input,
      })),
    ).toEqual([
      { toolCallId: 'call_a', toolName: 'lookup', input: { q: 'x' } },
      { toolCallId: 'call_b', toolName: 'lookup', input: { q: 'y' } },
    ]);
    expect(fake.requests).toHaveLength(1);
  });
});

describe('whenEmpty', () => {
  it('answers from the given functions, with the request body, once a queue is empty', async () => {
    const scripted = await startFakeLlm({
      whenEmpty: {
        stream: (body) => ({
          kind: 'stream',
          chunks: [`flux ${String(JSON.stringify(body).length)}`],
        }),
        json: () => ({ kind: 'json', content: 'titre' }),
      },
    });
    try {
      const send = (body: unknown) =>
        fetch(`${scripted.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      scripted.enqueueStream({ kind: 'stream', chunks: ['en file'] });
      const queued = parseSse(await (await send(streamBody)).text());
      expect((queued[0] as Chunk).choices[0]?.delta.content).toBe('en file');
      const scriptedEvents = parseSse(await (await send(streamBody)).text());
      expect((scriptedEvents[0] as Chunk).choices[0]?.delta.content).toBe(
        `flux ${String(JSON.stringify(streamBody).length)}`,
      );
      const json = (await (await send(jsonBody)).json()) as {
        choices: { message: { content: string } }[];
      };
      expect(json.choices[0]?.message.content).toBe('titre');
    } finally {
      await scripted.close();
    }
  });
});

describe('lastUserImages', () => {
  const image = { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/' } };

  it('counts the images of the last message of the owner, as the real protocol sends them', () => {
    const body = {
      messages: [
        { role: 'system', content: 'Consignes.' },
        { role: 'user', content: [image, image, image] },
        { role: 'assistant', content: 'Vu.' },
        { role: 'user', content: [image, image, { type: 'text', text: 'Et là ?' }] },
      ],
    };
    expect(lastUserImages(body)).toBe(2);
  });

  it('gives 0 for a text, a body without messages, or anything else', () => {
    expect(lastUserImages(streamBody)).toBe(0);
    expect(lastUserImages({ messages: [{ role: 'user', content: [{ type: 'text' }] }] })).toBe(0);
    expect(lastUserImages({ messages: 'non' })).toBe(0);
    expect(lastUserImages('pas un objet')).toBe(0);
    expect(lastUserImages({ messages: [null, { role: 'user', content: [null, 3] }] })).toBe(0);
  });

  it('receives the photos the SDK sends: the fake model can answer from their number', async () => {
    const scripted = await startFakeLlm({
      whenEmpty: {
        stream: (body) => ({
          kind: 'stream',
          chunks: [`${String(lastUserImages(body))} image(s)`],
        }),
      },
    });
    try {
      const photo = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
      const result = streamText({
        ...QUIET,
        model: createChatModel({
          baseUrl: scripted.baseUrl,
          apiKey: 'cle-de-test',
          model: 'm',
          idleTimeoutMs: 1_000,
        }),
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', image: photo, mediaType: 'image/jpeg' },
              { type: 'image', image: photo, mediaType: 'image/jpeg' },
            ],
          },
        ],
      });
      expect(await result.text).toBe('2 image(s)');
    } finally {
      await scripted.close();
    }
  });
});

describe('lastUserDocuments', () => {
  const note = (prefix: string, name: string) =>
    `${prefix} ${JSON.stringify({ id: 'x', untrustedName: name, type: 'PDF' })}\nTexte.`;

  it('gives the names of the documents the last message of the owner carries, in order', () => {
    expect(
      lastUserDocuments({
        messages: [
          { role: 'user', content: note(DOCUMENT_TEXT_NOTE, 'ancien.pdf') },
          { role: 'assistant', content: 'ok' },
          {
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: 'data:' } },
              { type: 'text', text: note(DOCUMENT_TEXT_NOTE, 'contrat.pdf') },
              { type: 'text', text: note(SCANNED_IMAGES_NOTE, 'scan.pdf') },
              { type: 'image_url', image_url: { url: 'data:' } },
              { type: 'text', text: note(SCANNED_UNREADABLE_NOTE, 'flou.pdf') },
              { type: 'text', text: 'Résume' },
            ],
          },
        ],
      }),
    ).toEqual(['contrat.pdf', 'scan.pdf', 'flou.pdf']);
  });

  it('reads a message flattened to a text, and gives none for anything else', () => {
    expect(
      lastUserDocuments({
        messages: [{ role: 'user', content: note(DOCUMENT_TEXT_NOTE, 'a.txt') }],
      }),
    ).toEqual(['a.txt']);
    expect(lastUserDocuments({ messages: [{ role: 'user', content: 'Salut' }] })).toEqual([]);
    expect(
      lastUserDocuments({
        messages: [{ role: 'user', content: `${DOCUMENT_TEXT_NOTE} pas du JSON` }],
      }),
    ).toEqual([]);
    expect(lastUserDocuments({ messages: 'non' })).toEqual([]);
    expect(lastUserDocuments(null)).toEqual([]);
  });
});

describe('closedPortUrl', () => {
  it('returns a url whose port refuses connections', async () => {
    const url = await closedPortUrl();
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    await expect(fetch(`${url}/chat/completions`, { method: 'POST' })).rejects.toMatchObject({
      cause: { code: 'ECONNREFUSED' },
    });
  });
});

async function waitForRequests(count: number): Promise<void> {
  await vi.waitFor(() => {
    expect(fake.requests.length).toBeGreaterThanOrEqual(count);
  });
}

async function waitForAborted(index: number): Promise<void> {
  await vi.waitFor(() => {
    expect(fake.requests[index]?.aborted).toBe(true);
  });
}

function bodyReader(res: Response): ReadableStreamDefaultReader<Uint8Array> {
  if (!res.body) throw new Error('no body');
  return res.body.getReader();
}
