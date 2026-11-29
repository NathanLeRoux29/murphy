import type { StreamErrorCode, StreamEvent } from '@murphy/shared';
import { describe, expect, it, vi } from 'vitest';
import { buildTestApp } from '../../test/helpers.js';
import { manualTimers, type ManualTimers } from '../../test/timers.js';
import { LlmError, type ChatMessage, type LlmChunk, type LlmClient } from '../llm/client.js';
import {
  ActiveReplies,
  streamAssistantReply,
  type PreviousReply,
  type ReplyContext,
} from './reply.js';
import type { SseStream } from './sse.js';

const QUESTION = 'Quelle heure est-il ?';
const INTERNAL_ERROR: StreamEvent = {
  type: 'error',
  code: 'internal',
  message: 'Erreur interne du serveur.',
};

/** Takes the lock, which must be free. */
function lock(replies: ActiveReplies, conversationId: string): AbortController {
  const controller = replies.start(conversationId);
  if (controller === undefined) throw new Error('the lock must be free');
  return controller;
}

describe('ActiveReplies', () => {
  it('locks a conversation until its reply finishes', () => {
    const replies = new ActiveReplies();
    const first = lock(replies, 'a');
    expect(first.signal.aborted).toBe(false);
    expect(replies.start('a')).toBeUndefined();

    replies.finish('a', first);
    const second = replies.start('a');
    expect(second).toBeInstanceOf(AbortController);
    expect(second).not.toBe(first);
  });

  it('locks each conversation separately', () => {
    const replies = new ActiveReplies();
    const a = lock(replies, 'a');
    const b = replies.start('b');
    expect(b).toBeInstanceOf(AbortController);
    expect(b).not.toBe(a);
    replies.finish('a', a);
    expect(replies.start('b')).toBeUndefined();
  });

  it('ignores a stale finish from an older reply of the same conversation', () => {
    const replies = new ActiveReplies();
    const old = lock(replies, 'a');
    replies.finish('a', old);
    const newer = lock(replies, 'a');

    // The old reply finishing late must not free the lock of the newer one.
    replies.finish('a', old);
    expect(replies.start('a')).toBeUndefined();
    replies.finish('a', newer);
    expect(replies.start('a')).toBeInstanceOf(AbortController);
  });

  it('aborts one reply and keeps its lock until the reply finishes', () => {
    const replies = new ActiveReplies();
    const a = replies.start('a');
    const b = replies.start('b');
    replies.abort('a');
    expect(a?.signal.aborted).toBe(true);
    expect(b?.signal.aborted).toBe(false);
    expect(replies.start('a')).toBeUndefined();
  });

  it('ignores an unknown conversation on abort and finish', () => {
    const replies = new ActiveReplies();
    replies.abort('unknown');
    replies.finish('unknown', new AbortController());
    expect(replies.start('unknown')).toBeInstanceOf(AbortController);
  });

  it('aborts every reply in progress', () => {
    const replies = new ActiveReplies();
    const a = replies.start('a');
    const b = replies.start('b');
    replies.abortAll();
    expect(a?.signal.aborted).toBe(true);
    expect(b?.signal.aborted).toBe(true);
  });

  it('gives the reason of each abort: a deletion, or the server shutting down', () => {
    const replies = new ActiveReplies();
    const a = lock(replies, 'a');
    const b = lock(replies, 'b');
    replies.abort('a');
    replies.abortAll();
    expect(a.signal.reason).toEqual({ kind: 'delete' });
    expect(b.signal.reason).toEqual({ kind: 'shutdown' });
  });
});

interface FakeStream {
  stream: SseStream;
  events: StreamEvent[];
  /** How many pings were written while the stream was open. */
  pings(): number;
  /** Simulates the client dropping the connection. */
  clientLeaves(): void;
}

function fakeStream(): FakeStream {
  const events: StreamEvent[] = [];
  const callbacks: (() => void)[] = [];
  let closed = false;
  let pings = 0;
  return {
    events,
    pings: () => pings,
    stream: {
      send: (event) => {
        if (!closed) events.push(event);
      },
      ping: () => {
        if (!closed) pings += 1;
      },
      close: () => {
        closed = true;
      },
      onClientClose: (callback) => {
        callbacks.push(callback);
      },
      get closed() {
        return closed;
      },
    },
    clientLeaves: () => {
      closed = true;
      for (const callback of callbacks) callback();
    },
  };
}

interface ScriptedLlm extends LlmClient {
  calls: { messages: ChatMessage[]; signal: AbortSignal }[];
}

/** Yields the chunks in order; an `Error` in the script is thrown at that point. */
function scriptedLlm(script: (LlmChunk | Error)[]): ScriptedLlm {
  const calls: ScriptedLlm['calls'] = [];
  return {
    calls,
    async *streamChat(input) {
      calls.push(input);
      for (const step of script) {
        await Promise.resolve();
        if (step instanceof Error) throw step;
        yield step;
      }
    },
    complete: () => Promise.resolve(''),
  };
}

/** Yields the chunks, then stays silent until the call is aborted, like the real client. */
function silentLlm(chunks: LlmChunk[] = []): LlmClient {
  return {
    async *streamChat({ signal }) {
      for (const chunk of chunks) yield chunk;
      if (!signal.aborted) {
        await new Promise<void>((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              resolve();
            },
            { once: true },
          );
        });
      }
      throw new LlmError('aborted');
    },
    complete: () => Promise.resolve(''),
  };
}

function text(value: string): LlmChunk {
  return { type: 'text', text: value };
}

const ACTIVITY: LlmChunk = { type: 'activity' };
const IDLE_TIMEOUT_MS = 100;
const PING_INTERVAL_MS = 20;

function streamError(code: StreamErrorCode, message: string): StreamEvent {
  return { type: 'error', code, message };
}

const LLM_ERROR = streamError('llm_error', 'Murphy a rencontré un problème. Réessaie.');
const LLM_TIMEOUT = streamError('llm_timeout', 'Murphy ne répond pas. Réessaie.');
const INTERRUPTED = streamError('interrupted', 'La réponse a été interrompue.');

async function setup(llm: LlmClient, timers: ManualTimers = manualTimers()) {
  const { db } = await buildTestApp();
  const conversation = db.conversations.create();
  const user = db.messages.append({
    conversationId: conversation.id,
    role: 'user',
    content: QUESTION,
    status: 'complete',
  });
  const assistant = db.messages.append({
    conversationId: conversation.id,
    role: 'assistant',
    content: '',
    status: 'interrupted',
  });
  const activeReplies = new ActiveReplies();
  const controller = activeReplies.start(conversation.id);
  if (controller === undefined) throw new Error('the lock must be free');
  const fake = fakeStream();
  const log = { info: vi.fn(), error: vi.fn() };
  const context: ReplyContext = {
    db,
    llm,
    activeReplies,
    controller,
    stream: fake.stream,
    log,
    idleTimeoutMs: IDLE_TIMEOUT_MS,
    pingIntervalMs: PING_INTERVAL_MS,
    timers,
    conversationId: conversation.id,
    userMessageId: user.id,
    assistantMessageId: assistant.id,
  };
  const start: StreamEvent = {
    type: 'start',
    userMessageId: user.id,
    assistantMessageId: assistant.id,
  };
  const reply = () => db.messages.list(conversation.id)[1];
  const lockIsFree = () => {
    const probe = activeReplies.start(conversation.id);
    if (probe === undefined) return false;
    activeReplies.finish(conversation.id, probe);
    return true;
  };
  /** Whatever the path: stream closed, model call aborted, lock free, no timer left. */
  const expectAllReleased = () => {
    expect(fake.stream.closed).toBe(true);
    expect(controller.signal.aborted).toBe(true);
    expect(lockIsFree()).toBe(true);
    expect(timers.pending()).toBe(0);
  };
  /** The single line logged at the end, at `info` level. */
  const ended = () => {
    expect(log.error).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledOnce();
    return log.info.mock.calls[0]?.[0] as Record<string, unknown>;
  };
  return {
    ...fake,
    db,
    conversation,
    assistant,
    activeReplies,
    controller,
    timers,
    log,
    context,
    start,
    reply,
    expectAllReleased,
    ended,
  };
}

describe('streamAssistantReply', () => {
  it('streams the reply, saves it and frees everything', async () => {
    const llm = scriptedLlm([text('Il est '), text('midi.')]);
    const t = await setup(llm);
    await streamAssistantReply(t.context);

    expect(t.events).toEqual([
      t.start,
      { type: 'delta', text: 'Il est ' },
      { type: 'delta', text: 'midi.' },
      { type: 'done', messageId: t.assistant.id },
    ]);
    expect(t.reply()).toMatchObject({
      id: t.assistant.id,
      content: 'Il est midi.',
      status: 'complete',
    });
    t.expectAllReleased();
  });

  it('logs one line at the end, without any text', async () => {
    const t = await setup(scriptedLlm([text('Il est '), text('midi.')]));
    await streamAssistantReply(t.context);

    const fields = t.ended();
    expect(Object.keys(fields).sort()).toEqual(['conversationId', 'durationMs', 'outcome']);
    expect(fields).toMatchObject({ conversationId: t.conversation.id, outcome: 'complete' });
    expect(fields['durationMs']).toBeTypeOf('number');
    expect(fields['durationMs']).toBeGreaterThanOrEqual(0);
    const logged = JSON.stringify(t.log.info.mock.calls);
    expect(logged).not.toContain('midi');
    expect(logged).not.toContain('heure');
  });

  it('sends no event while the model works without producing text', async () => {
    const t = await setup(scriptedLlm([ACTIVITY, text('Midi.'), ACTIVITY]));
    await streamAssistantReply(t.context);
    expect(t.events.map((event) => event.type)).toEqual(['start', 'delta', 'done']);
    expect(t.reply()?.content).toBe('Midi.');
  });

  it('gives the model the history without the reply being generated', async () => {
    const llm = scriptedLlm([text('Midi.')]);
    const t = await setup(llm);
    // A reply being regenerated still holds its previous text.
    t.db.messages.update(t.assistant.id, { content: 'Ancien texte', status: 'interrupted' });
    await streamAssistantReply(t.context);

    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]?.messages).toEqual([{ role: 'user', content: QUESTION }]);
    expect(llm.calls[0]?.signal).toBe(t.controller.signal);
  });

  describe('when the model fails', () => {
    it.each([
      { kind: 'http', error: new LlmError('http', 500) },
      { kind: 'network', error: new LlmError('network') },
      { kind: 'empty', error: new LlmError('empty') },
    ])('reports a $kind error before any text as llm_error', async ({ error }) => {
      const t = await setup(scriptedLlm([ACTIVITY, error]));
      await streamAssistantReply(t.context);

      expect(t.events).toEqual([t.start, LLM_ERROR]);
      expect(t.reply()).toMatchObject({ content: '', status: 'error' });
      expect(t.ended()).toMatchObject({ outcome: 'error:llm_error' });
      t.expectAllReleased();
    });

    it('counts a reply of blanks only as no text', async () => {
      const t = await setup(scriptedLlm([text(' \n'), new LlmError('empty')]));
      await streamAssistantReply(t.context);

      expect(t.events.at(-1)).toEqual(LLM_ERROR);
      expect(t.reply()).toMatchObject({ content: '', status: 'error' });
    });

    it('keeps the text received and reports the reply as interrupted', async () => {
      const t = await setup(scriptedLlm([text('Il est '), new LlmError('network')]));
      await streamAssistantReply(t.context);

      expect(t.events).toEqual([t.start, { type: 'delta', text: 'Il est ' }, INTERRUPTED]);
      expect(t.reply()).toMatchObject({ content: 'Il est ', status: 'interrupted' });
      expect(t.ended()).toMatchObject({ outcome: 'error:interrupted' });
      t.expectAllReleased();
    });
  });

  describe('when the model goes silent', () => {
    it('gives up after the idle timeout when no text came: llm_timeout', async () => {
      const t = await setup(silentLlm([ACTIVITY]));
      const finished = streamAssistantReply(t.context);
      await vi.waitFor(() => {
        expect(t.events).toEqual([t.start]);
      });

      t.timers.advance(IDLE_TIMEOUT_MS - 1);
      expect(t.controller.signal.aborted).toBe(false);
      t.timers.advance(1);
      expect(t.controller.signal.reason).toEqual({ kind: 'idle' });
      await finished;

      expect(t.events).toEqual([t.start, LLM_TIMEOUT]);
      expect(t.reply()).toMatchObject({ content: '', status: 'error' });
      expect(t.ended()).toMatchObject({ outcome: 'error:llm_timeout' });
      t.expectAllReleased();
    });

    it('keeps the text received when the timeout comes after it: interrupted', async () => {
      const t = await setup(silentLlm([text('Il est ')]));
      const finished = streamAssistantReply(t.context);
      await vi.waitFor(() => {
        expect(t.events).toHaveLength(2);
      });

      t.timers.advance(IDLE_TIMEOUT_MS);
      await finished;

      expect(t.events).toEqual([t.start, { type: 'delta', text: 'Il est ' }, INTERRUPTED]);
      expect(t.reply()).toMatchObject({ content: 'Il est ', status: 'interrupted' });
      expect(t.ended()).toMatchObject({ outcome: 'error:interrupted' });
      t.expectAllReleased();
    });

    it('restarts the timeout on every chunk, text or activity', async () => {
      const timers = manualTimers();
      // Each chunk comes 60 ms after the previous one: the whole reply lasts longer
      // than the timeout, but no gap reaches it.
      const script = [ACTIVITY, ACTIVITY, text('Il est '), text('midi.'), ACTIVITY];
      const llm: LlmClient = {
        async *streamChat({ signal }) {
          for (const chunk of script) {
            await Promise.resolve();
            timers.advance(60);
            if (signal.aborted) throw new LlmError('aborted');
            yield chunk;
          }
        },
        complete: () => Promise.resolve(''),
      };
      const t = await setup(llm, timers);
      await streamAssistantReply(t.context);

      expect(t.events.at(-1)).toEqual({ type: 'done', messageId: t.assistant.id });
      expect(t.reply()).toMatchObject({ content: 'Il est midi.', status: 'complete' });
      t.expectAllReleased();
    });
  });

  it('pings while the stream is open, and stops pinging at the end', async () => {
    const t = await setup(silentLlm());
    const finished = streamAssistantReply(t.context);
    await vi.waitFor(() => {
      expect(t.events).toEqual([t.start]);
    });
    expect(t.pings()).toBe(0);

    t.timers.advance(PING_INTERVAL_MS);
    expect(t.pings()).toBe(1);
    t.timers.advance(PING_INTERVAL_MS * 2);
    expect(t.pings()).toBe(3);
    t.activeReplies.abort(t.conversation.id);
    await finished;
    t.expectAllReleased();
  });

  describe('when the reply is stopped', () => {
    it('aborts the model call when the client leaves, and keeps the text received', async () => {
      const t = await setup(silentLlm([text('Il est ')]));
      const finished = streamAssistantReply(t.context);
      await vi.waitFor(() => {
        expect(t.events).toHaveLength(2);
      });
      expect(t.controller.signal.aborted).toBe(false);
      t.clientLeaves();
      await finished;

      expect(t.controller.signal.reason).toEqual({ kind: 'client' });
      expect(t.events).toEqual([t.start, { type: 'delta', text: 'Il est ' }]);
      expect(t.reply()).toMatchObject({ content: 'Il est ', status: 'interrupted' });
      expect(t.ended()).toMatchObject({ outcome: 'stopped' });
      t.expectAllReleased();
    });

    it('marks the reply interrupted when the client leaves before any text', async () => {
      const t = await setup(silentLlm());
      const finished = streamAssistantReply(t.context);
      await vi.waitFor(() => {
        expect(t.events).toEqual([t.start]);
      });
      t.clientLeaves();
      await finished;

      expect(t.reply()).toMatchObject({ content: '', status: 'interrupted' });
      expect(t.ended()).toMatchObject({ outcome: 'stopped' });
      t.expectAllReleased();
    });

    it('stays a client stop when the idle timeout falls due afterwards', async () => {
      const t = await setup(silentLlm());
      const finished = streamAssistantReply(t.context);
      await vi.waitFor(() => {
        expect(t.events).toEqual([t.start]);
      });
      t.clientLeaves();
      t.timers.advance(IDLE_TIMEOUT_MS);
      await finished;

      expect(t.controller.signal.reason).toEqual({ kind: 'client' });
      expect(t.reply()).toMatchObject({ content: '', status: 'interrupted' });
      expect(t.ended()).toMatchObject({ outcome: 'stopped' });
    });

    it.each([
      {
        name: 'its conversation is deleted',
        stop: (t: Setup) => {
          t.activeReplies.abort(t.conversation.id);
        },
      },
      {
        name: 'the server shuts down',
        stop: (t: Setup) => {
          t.activeReplies.abortAll();
        },
      },
      {
        name: 'it is aborted without a reason',
        stop: (t: Setup) => {
          t.controller.abort();
        },
      },
    ])('sends no event and keeps the text received when $name', async ({ stop }) => {
      const t = await setup(silentLlm([text('Il est ')]));
      const finished = streamAssistantReply(t.context);
      await vi.waitFor(() => {
        expect(t.events).toHaveLength(2);
      });
      stop(t);
      await finished;

      expect(t.events).toEqual([t.start, { type: 'delta', text: 'Il est ' }]);
      expect(t.reply()).toMatchObject({ content: 'Il est ', status: 'interrupted' });
      expect(t.ended()).toMatchObject({ outcome: 'interrupted' });
      t.expectAllReleased();
    });
  });

  describe('when something unexpected happens', () => {
    it('saves the reply as an error, reports it, closes the stream and frees the lock', async () => {
      const t = await setup(scriptedLlm([text('Midi.')]));
      const failure = new Error('disk full');
      vi.spyOn(t.db.messages, 'update').mockImplementationOnce(() => {
        throw failure;
      });
      await streamAssistantReply(t.context);

      expect(t.events).toEqual([t.start, { type: 'delta', text: 'Midi.' }, INTERNAL_ERROR]);
      expect(t.reply()).toMatchObject({ content: 'Midi.', status: 'error' });
      t.expectAllReleased();
      expect(t.log.info).not.toHaveBeenCalled();
      expect(t.log.error).toHaveBeenCalledOnce();
      expect(t.log.error.mock.calls[0]?.[0]).toMatchObject({
        err: failure,
        conversationId: t.conversation.id,
        outcome: 'error:internal',
      });
    });

    it('saves the text received before sending the error, and never throws if that send fails', async () => {
      const t = await setup(scriptedLlm([text('Il est '), new LlmError('network')]));
      const failure = new Error('socket gone');
      const send = t.stream.send.bind(t.stream);
      vi.spyOn(t.stream, 'send').mockImplementation((event) => {
        if (event.type === 'error') throw failure;
        send(event);
      });
      await expect(streamAssistantReply(t.context)).resolves.toBeUndefined();

      expect(t.reply()).toMatchObject({ content: 'Il est ', status: 'interrupted' });
      t.expectAllReleased();
      expect(t.log.error).toHaveBeenCalledOnce();
      expect(t.log.error.mock.calls[0]?.[0]).toMatchObject({
        err: failure,
        outcome: 'error:interrupted',
      });
    });

    it('logs the original unexpected error when saving the text received fails too', async () => {
      const t = await setup(scriptedLlm([text('Midi.')]));
      const original = new Error('disk full');
      vi.spyOn(t.db.messages, 'update')
        .mockImplementationOnce(() => {
          throw original;
        })
        .mockImplementationOnce(() => {
          throw new Error('disk still full');
        });
      await streamAssistantReply(t.context);

      expect(t.events.at(-1)).toEqual(INTERNAL_ERROR);
      t.expectAllReleased();
      expect(t.log.error).toHaveBeenCalledOnce();
      expect(t.log.error.mock.calls[0]?.[0]).toMatchObject({
        err: original,
        outcome: 'error:internal',
      });
    });

    // A model error is expected and carries nothing worth logging: the save failure is the bug.
    it('reports the failure to save the text received after a model error', async () => {
      const t = await setup(scriptedLlm([text('Il est '), new LlmError('network')]));
      const failure = new Error('disk full');
      vi.spyOn(t.db.messages, 'update').mockImplementationOnce(() => {
        throw failure;
      });
      await streamAssistantReply(t.context);

      expect(t.events.at(-1)).toEqual(INTERNAL_ERROR);
      t.expectAllReleased();
      expect(t.log.error).toHaveBeenCalledOnce();
      expect(t.log.error.mock.calls[0]?.[0]).toMatchObject({
        err: failure,
        outcome: 'error:internal',
      });
    });

    it('sends no event after a deletion, even when the save fails', async () => {
      const t = await setup(silentLlm([text('Il est ')]));
      const failure = new Error('disk full');
      vi.spyOn(t.db.messages, 'update').mockImplementationOnce(() => {
        throw failure;
      });
      const finished = streamAssistantReply(t.context);
      await vi.waitFor(() => {
        expect(t.events).toHaveLength(2);
      });
      t.activeReplies.abort(t.conversation.id);
      await finished;

      expect(t.events).toEqual([t.start, { type: 'delta', text: 'Il est ' }]);
      t.expectAllReleased();
      expect(t.log.error.mock.calls[0]?.[0]).toMatchObject({ err: failure });
    });

    it('saves the reply as an error, without any event, when it fails after the client left', async () => {
      const failure = new Error('bug');
      const llm: LlmClient = {
        async *streamChat({ signal }) {
          yield text('Il est ');
          await new Promise<void>((resolve) => {
            signal.addEventListener(
              'abort',
              () => {
                resolve();
              },
              { once: true },
            );
          });
          throw failure;
        },
        complete: () => Promise.resolve(''),
      };
      const t = await setup(llm);
      const finished = streamAssistantReply(t.context);
      await vi.waitFor(() => {
        expect(t.events).toHaveLength(2);
      });
      t.clientLeaves();
      await finished;

      expect(t.events).toEqual([t.start, { type: 'delta', text: 'Il est ' }]);
      expect(t.reply()).toMatchObject({ content: 'Il est ', status: 'error' });
      t.expectAllReleased();
      expect(t.log.error.mock.calls[0]?.[0]).toMatchObject({ err: failure, outcome: 'stopped' });
    });

    it('never throws, logs the end and frees the lock when the stream cannot be closed', async () => {
      const t = await setup(scriptedLlm([text('Midi.')]));
      const failure = new Error('socket gone');
      vi.spyOn(t.stream, 'close').mockImplementation(() => {
        throw failure;
      });
      await expect(streamAssistantReply(t.context)).resolves.toBeUndefined();

      expect(t.reply()).toMatchObject({ content: 'Midi.', status: 'complete' });
      expect(t.controller.signal.aborted).toBe(true);
      expect(t.timers.pending()).toBe(0);
      expect(t.activeReplies.start(t.conversation.id)).toBeInstanceOf(AbortController);
      expect(t.ended()).toMatchObject({ conversationId: t.conversation.id, outcome: 'complete' });
    });

    it('never throws, even when the reply can no longer be saved', async () => {
      const t = await setup(scriptedLlm([text('Midi.')]));
      t.db.close();
      await expect(streamAssistantReply(t.context)).resolves.toBeUndefined();

      expect(t.events).toEqual([t.start, INTERNAL_ERROR]);
      t.expectAllReleased();
      expect(t.log.error).toHaveBeenCalledOnce();
    });
  });

  describe('when it regenerates a previous reply', () => {
    const PREVIOUS = { content: 'Il était ', status: 'interrupted' } as const;

    /**
     * The reply row holds `previous`, and the context says the reply regenerates
     * it. `update` spies on the row writes made from then on.
     */
    async function setupRetry(llm: LlmClient, previous: PreviousReply = PREVIOUS) {
      const t = await setup(llm);
      t.db.messages.update(t.assistant.id, previous);
      const update = vi.spyOn(t.db.messages, 'update');
      return { ...t, context: { ...t.context, previous }, update };
    }

    /** Waits for the reply to wait on the model, after `count` events. */
    async function started(t: Setup, count = 1): Promise<void> {
      await vi.waitFor(() => {
        expect(t.events).toHaveLength(count);
      });
    }

    it('replaces the previous text with the new reply', async () => {
      const t = await setupRetry(scriptedLlm([text('Il est '), text('midi.')]));
      await streamAssistantReply(t.context);

      expect(t.events.at(-1)).toEqual({ type: 'done', messageId: t.assistant.id });
      expect(t.reply()).toMatchObject({
        id: t.assistant.id,
        content: 'Il est midi.',
        status: 'complete',
      });
      t.expectAllReleased();
    });

    interface NoTextCase {
      name: string;
      llm: () => LlmClient;
      /** Ends the reply once it waits on the model; nothing to do when the script ends it. */
      act?: (t: Setup) => void;
      /** The deltas sent before the end, if any. */
      deltas?: StreamEvent[];
      event?: StreamEvent;
      outcome: string;
    }

    const noTextCases: NoTextCase[] = [
      {
        name: 'a model error',
        llm: () => scriptedLlm([ACTIVITY, new LlmError('http', 500)]),
        event: LLM_ERROR,
        outcome: 'error:llm_error',
      },
      {
        name: 'a model error after blanks only',
        llm: () => scriptedLlm([text(' \n'), new LlmError('empty')]),
        deltas: [{ type: 'delta', text: ' \n' }],
        event: LLM_ERROR,
        outcome: 'error:llm_error',
      },
      {
        name: 'the idle timeout',
        llm: () => silentLlm([ACTIVITY]),
        act: (t) => {
          t.timers.advance(IDLE_TIMEOUT_MS);
        },
        event: LLM_TIMEOUT,
        outcome: 'error:llm_timeout',
      },
      {
        name: 'the client leaving',
        llm: () => silentLlm(),
        act: (t) => {
          t.clientLeaves();
        },
        outcome: 'stopped',
      },
      {
        name: 'a deletion',
        llm: () => silentLlm(),
        act: (t) => {
          t.activeReplies.abort(t.conversation.id);
        },
        outcome: 'interrupted',
      },
      {
        name: 'the server shutting down',
        llm: () => silentLlm(),
        act: (t) => {
          t.activeReplies.abortAll();
        },
        outcome: 'interrupted',
      },
    ];

    it.each(noTextCases)(
      'keeps the previous text and status after $name before any new text',
      async ({ llm, act, deltas = [], event, outcome }) => {
        const t = await setupRetry(llm());
        const finished = streamAssistantReply(t.context);
        if (act !== undefined) {
          await started(t);
          act(t);
        }
        await finished;

        expect(t.events).toEqual([t.start, ...deltas, ...(event === undefined ? [] : [event])]);
        expect(t.reply()).toMatchObject({ id: t.assistant.id, ...PREVIOUS });
        // Not even rewritten as it was: that would move the conversation in the list.
        expect(t.update).not.toHaveBeenCalled();
        expect(t.ended()).toMatchObject({ outcome });
        t.expectAllReleased();
      },
    );

    it('keeps a previous error as an error when the client leaves before any text', async () => {
      const previous = { content: '', status: 'error' } as const;
      const t = await setupRetry(silentLlm(), previous);
      const finished = streamAssistantReply(t.context);
      await started(t);
      t.clientLeaves();
      await finished;

      expect(t.reply()).toMatchObject(previous);
      expect(t.update).not.toHaveBeenCalled();
      expect(t.ended()).toMatchObject({ outcome: 'stopped' });
    });

    // An unexpected error is reported as internal, but must not wipe the text it never replaced.
    it('keeps the previous text and status after an unexpected error before any new text', async () => {
      const failure = new Error('bug');
      const t = await setupRetry(scriptedLlm([ACTIVITY, failure]));
      await streamAssistantReply(t.context);

      expect(t.events).toEqual([t.start, INTERNAL_ERROR]);
      expect(t.reply()).toMatchObject(PREVIOUS);
      expect(t.update).not.toHaveBeenCalled();
      expect(t.log.error.mock.calls[0]?.[0]).toMatchObject({
        err: failure,
        outcome: 'error:internal',
      });
      t.expectAllReleased();
    });

    it('keeps the previous text and status when the client left before an unexpected error', async () => {
      const llm: LlmClient = {
        async *streamChat({ signal }) {
          await new Promise<void>((resolve) => {
            signal.addEventListener(
              'abort',
              () => {
                resolve();
              },
              { once: true },
            );
          });
          yield* [];
          throw new Error('bug');
        },
        complete: () => Promise.resolve(''),
      };
      const t = await setupRetry(llm);
      const finished = streamAssistantReply(t.context);
      await started(t);
      t.clientLeaves();
      await finished;

      expect(t.events).toEqual([t.start]);
      expect(t.reply()).toMatchObject(PREVIOUS);
      expect(t.update).not.toHaveBeenCalled();
      t.expectAllReleased();
    });

    it('replaces the previous text with the new partial text after a model error', async () => {
      const t = await setupRetry(scriptedLlm([text('Il est '), new LlmError('network')]));
      await streamAssistantReply(t.context);

      expect(t.events).toEqual([t.start, { type: 'delta', text: 'Il est ' }, INTERRUPTED]);
      expect(t.reply()).toMatchObject({ content: 'Il est ', status: 'interrupted' });
      expect(t.ended()).toMatchObject({ outcome: 'error:interrupted' });
    });

    it('replaces the previous text with the new partial text when the client leaves', async () => {
      const t = await setupRetry(silentLlm([text('Midi')]));
      const finished = streamAssistantReply(t.context);
      await started(t, 2);
      t.clientLeaves();
      await finished;

      expect(t.reply()).toMatchObject({ content: 'Midi', status: 'interrupted' });
      expect(t.ended()).toMatchObject({ outcome: 'stopped' });
    });

    it('saves the new text as an error after an unexpected error', async () => {
      const t = await setupRetry(scriptedLlm([text('Midi.')]));
      vi.spyOn(t.db.messages, 'update').mockImplementationOnce(() => {
        throw new Error('disk full');
      });
      await streamAssistantReply(t.context);

      expect(t.events.at(-1)).toEqual(INTERNAL_ERROR);
      expect(t.reply()).toMatchObject({ content: 'Midi.', status: 'error' });
    });
  });
});

type Setup = Awaited<ReturnType<typeof setup>>;
