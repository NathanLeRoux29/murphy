import type { StreamEvent } from '@murphy/shared';
import { describe, expect, it, vi } from 'vitest';
import { buildTestApp } from '../../test/helpers.js';
import { LlmError, type ChatMessage, type LlmChunk, type LlmClient } from '../llm/client.js';
import { ActiveReplies, streamAssistantReply, type ReplyContext } from './reply.js';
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
});

interface FakeStream {
  stream: SseStream;
  events: StreamEvent[];
  /** Simulates the client dropping the connection. */
  clientLeaves(): void;
}

function fakeStream(): FakeStream {
  const events: StreamEvent[] = [];
  const callbacks: (() => void)[] = [];
  let closed = false;
  return {
    events,
    stream: {
      send: (event) => {
        if (!closed) events.push(event);
      },
      ping: () => undefined,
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

function text(value: string): LlmChunk {
  return { type: 'text', text: value };
}

async function setup(llm: LlmClient) {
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
  return {
    ...fake,
    db,
    conversation,
    assistant,
    controller,
    log,
    context,
    start,
    reply,
    lockIsFree,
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
    expect(t.stream.closed).toBe(true);
    expect(t.controller.signal.aborted).toBe(true);
    expect(t.lockIsFree()).toBe(true);
  });

  it('logs one line at the end, without any text', async () => {
    const t = await setup(scriptedLlm([text('Il est '), text('midi.')]));
    await streamAssistantReply(t.context);

    expect(t.log.error).not.toHaveBeenCalled();
    expect(t.log.info).toHaveBeenCalledOnce();
    const [fields] = t.log.info.mock.calls[0] as [Record<string, unknown>];
    expect(Object.keys(fields).sort()).toEqual(['conversationId', 'durationMs', 'outcome']);
    expect(fields).toMatchObject({ conversationId: t.conversation.id, outcome: 'complete' });
    expect(fields['durationMs']).toBeTypeOf('number');
    expect(fields['durationMs']).toBeGreaterThanOrEqual(0);
    const logged = JSON.stringify(t.log.info.mock.calls);
    expect(logged).not.toContain('midi');
    expect(logged).not.toContain('heure');
  });

  it('sends no event while the model works without producing text', async () => {
    const t = await setup(scriptedLlm([{ type: 'activity' }, text('Midi.'), { type: 'activity' }]));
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

  it('closes the stream and frees the lock when the model fails', async () => {
    const t = await setup(scriptedLlm([text('Il est '), new LlmError('http', 500)]));
    await streamAssistantReply(t.context);

    expect(t.events).toEqual([t.start, { type: 'delta', text: 'Il est ' }, INTERNAL_ERROR]);
    expect(t.reply()).toMatchObject({ content: 'Il est ', status: 'interrupted' });
    expect(t.stream.closed).toBe(true);
    expect(t.controller.signal.aborted).toBe(true);
    expect(t.lockIsFree()).toBe(true);
    expect(t.log.error).not.toHaveBeenCalled();
    expect(t.log.info).toHaveBeenCalledOnce();
    expect(t.log.info.mock.calls[0]?.[0]).toMatchObject({ outcome: 'error' });
  });

  it('aborts the model call when the client leaves, and keeps the text received', async () => {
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
        throw new LlmError('aborted');
      },
      complete: () => Promise.resolve(''),
    };
    const t = await setup(llm);
    const finished = streamAssistantReply(t.context);
    await vi.waitFor(() => {
      expect(t.events).toHaveLength(2);
    });
    expect(t.controller.signal.aborted).toBe(false);
    t.clientLeaves();
    await finished;

    expect(t.controller.signal.aborted).toBe(true);
    expect(t.events).toEqual([t.start, { type: 'delta', text: 'Il est ' }]);
    expect(t.reply()).toMatchObject({ content: 'Il est ', status: 'interrupted' });
    expect(t.lockIsFree()).toBe(true);
    expect(t.log.error).not.toHaveBeenCalled();
    expect(t.log.info.mock.calls[0]?.[0]).toMatchObject({ outcome: 'interrupted' });
  });

  it('reports an unexpected error, closes the stream and frees the lock', async () => {
    const t = await setup(scriptedLlm([text('Midi.')]));
    const failure = new Error('disk full');
    vi.spyOn(t.db.messages, 'update').mockImplementationOnce(() => {
      throw failure;
    });
    await streamAssistantReply(t.context);

    expect(t.events).toEqual([t.start, { type: 'delta', text: 'Midi.' }, INTERNAL_ERROR]);
    expect(t.reply()).toMatchObject({ content: 'Midi.', status: 'interrupted' });
    expect(t.stream.closed).toBe(true);
    expect(t.lockIsFree()).toBe(true);
    expect(t.log.info).not.toHaveBeenCalled();
    expect(t.log.error).toHaveBeenCalledOnce();
    expect(t.log.error.mock.calls[0]?.[0]).toMatchObject({
      err: failure,
      conversationId: t.conversation.id,
      outcome: 'error',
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
    expect(t.stream.closed).toBe(true);
    expect(t.controller.signal.aborted).toBe(true);
    expect(t.lockIsFree()).toBe(true);
    expect(t.log.error).toHaveBeenCalledOnce();
    expect(t.log.error.mock.calls[0]?.[0]).toMatchObject({ err: failure, outcome: 'error' });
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
    expect(t.lockIsFree()).toBe(true);
    expect(t.log.error).toHaveBeenCalledOnce();
    expect(t.log.error.mock.calls[0]?.[0]).toMatchObject({ err: original, outcome: 'error' });
  });

  // A model error is expected and carries nothing worth logging: the save failure is the bug.
  it('logs the failure to save the text received after a model error', async () => {
    const t = await setup(scriptedLlm([text('Il est '), new LlmError('network')]));
    const failure = new Error('disk full');
    vi.spyOn(t.db.messages, 'update').mockImplementationOnce(() => {
      throw failure;
    });
    await streamAssistantReply(t.context);

    expect(t.events.at(-1)).toEqual(INTERNAL_ERROR);
    expect(t.stream.closed).toBe(true);
    expect(t.lockIsFree()).toBe(true);
    expect(t.log.error).toHaveBeenCalledOnce();
    expect(t.log.error.mock.calls[0]?.[0]).toMatchObject({ err: failure, outcome: 'error' });
  });

  it('never throws, even when the reply can no longer be saved', async () => {
    const t = await setup(scriptedLlm([text('Midi.')]));
    t.db.close();
    await expect(streamAssistantReply(t.context)).resolves.toBeUndefined();

    expect(t.events).toEqual([t.start, INTERNAL_ERROR]);
    expect(t.stream.closed).toBe(true);
    expect(t.controller.signal.aborted).toBe(true);
    expect(t.lockIsFree()).toBe(true);
    expect(t.log.error).toHaveBeenCalledOnce();
  });
});
