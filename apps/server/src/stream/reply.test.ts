import {
  DEFAULT_PERSONALITY,
  encodeStreamEvent,
  type Action,
  type ActivityEntry,
  type MessageActivity,
  type ToolResultState,
  type Source,
  type StreamErrorCode,
  type StreamEvent,
} from '@murphy/shared';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { object } from 'zod';
import { fakePageReader } from '../../test/fakePageReader.js';
import { fakeSearxng } from '../../test/fakeSearxng.js';
import { buildTestApp } from '../../test/helpers.js';
import { createTestWriteTool, TEST_WRITE_TOOL_NAME } from '../../test/testWriteTool.js';
import { manualTimers, type ManualTimers } from '../../test/timers.js';
import { LlmError, type LlmChunk, type LlmClient } from '../llm/client.js';
import {
  CALCULATE_INSTRUCTIONS,
  CALENDAR_INSTRUCTIONS,
  CALENDAR_UNAVAILABLE,
  CONVERSATION_SEARCH_INSTRUCTIONS,
  LISTS_INSTRUCTIONS,
  REMINDERS_INSTRUCTIONS,
  trainingInstructions,
  TRAINING_READ_INSTRUCTIONS,
  MEMORY_INSTRUCTIONS,
  memoryCardSection,
  REPORT_ISSUE_INSTRUCTIONS,
  REPORT_ISSUE_UNAVAILABLE,
  WEB_SEARCH_INSTRUCTIONS,
  GMAIL_INSTRUCTIONS,
  GMAIL_UNAVAILABLE,
  TODAY_HEADING,
  todaySection,
} from '../llm/chatInstructions.js';
import { CALENDAR_SCOPE, GMAIL_SCOPE } from '../google/oauth.js';
import { createCalendarEventsTool } from '../tools/calendarEvents.js';
import type { CalendarClient } from '../google/calendar.js';
import type { GmailClient } from '../google/gmail.js';
import { createGmailAccount } from '../tools/gmailCommon.js';
import { createGmailWriteTools } from '../tools/gmailWrite.js';
import { GMAIL_WRITE_INSTRUCTIONS } from '../llm/gmailWriteInstructions.js';
import { createTrainingReadTool, TRAINING_READ_TOOL_NAME } from '../tools/trainingRead.js';
import { TRAINING_HELD_TOOL_NAMES } from '../tools/trainingOffer.js';
import { createReportIssueTool } from '../tools/reportIssue.js';
import { ReplyMemory } from '../memory/replyMemory.js';
import { createDateTimeTool, serverTimeZone } from '../tools/date.js';
import { createMemoryTool } from '../tools/memory.js';
import { ACTION_PROPOSED } from '../tools/proposeAction.js';
import { toSdkTools, type ToolDefinition } from '../tools/registry.js';
import { createSearchConversationsTool } from '../tools/searchConversations.js';
import { ReplySources } from '../tools/sources.js';
import { createWebSearchTool } from '../tools/webSearch.js';
import { fallbackTitle } from '../llm/title.js';
import { ActionWatchers } from '../actions/watchers.js';
import {
  ActiveReplies,
  streamAssistantReply,
  TitleGenerations,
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

  it('stops the reply of a conversation for its owner, and tells whether one runs (#526)', () => {
    const replies = new ActiveReplies();
    const a = lock(replies, 'a');
    const b = lock(replies, 'b');
    expect(replies.running('a')).toBe(true);
    expect(replies.running('c')).toBe(false);
    replies.stop('a');
    replies.stop('c');
    expect(a.signal.reason).toEqual({ kind: 'user' });
    expect(b.signal.aborted).toBe(false);
    // Stopped, it still runs until it finishes: its row is not written yet.
    expect(replies.running('a')).toBe(true);
    replies.finish('a', a);
    expect(replies.running('a')).toBe(false);
  });

  it('ignores an unknown conversation on abort and finish', () => {
    const replies = new ActiveReplies();
    replies.abort('unknown');
    replies.finish('unknown', new AbortController());
    expect(replies.start('unknown')).toBeInstanceOf(AbortController);
  });

  it('aborts every reply in progress', async () => {
    const replies = new ActiveReplies();
    const a = replies.start('a');
    const b = replies.start('b');
    await replies.abortAll();
    expect(a?.signal.aborted).toBe(true);
    expect(b?.signal.aborted).toBe(true);
  });

  it('gives the reason of each abort: a deletion, or the server shutting down', async () => {
    const replies = new ActiveReplies();
    const a = lock(replies, 'a');
    const b = lock(replies, 'b');
    replies.abort('a');
    await replies.abortAll();
    expect(a.signal.reason).toEqual({ kind: 'delete' });
    expect(b.signal.reason).toEqual({ kind: 'shutdown' });
  });

  it('resolves at once on shutdown when nothing runs', async () => {
    await expect(new ActiveReplies().abortAll()).resolves.toBeUndefined();
  });

  it('starts no reply once shut down', async () => {
    const replies = new ActiveReplies();
    expect(replies.closed).toBe(false);
    const stopping = replies.abortAll();
    expect(replies.closed).toBe(true);
    expect(replies.start('a')).toBeUndefined();
    await stopping;
    expect(replies.start('b')).toBeUndefined();
  });

  it('waits on shutdown for every tracked reply, even one whose lock is already free', async () => {
    const replies = new ActiveReplies();
    const controller = lock(replies, 'a');
    const running = deferred<undefined>();
    const naming = deferred<undefined>();
    expect(replies.track(running.promise)).toBe(running.promise);
    void replies.track(naming.promise);
    // The reply of `b` is generating its title: its lock is already released.
    replies.finish('b', lock(replies, 'b'));

    let stopped = false;
    const stopping = replies.abortAll().then(() => {
      stopped = true;
    });
    expect(controller.signal.aborted).toBe(true);
    running.resolve(undefined);
    await running.promise;
    await Promise.resolve();
    expect(stopped).toBe(false);
    naming.resolve(undefined);
    await stopping;
    expect(stopped).toBe(true);
  });

  it('waits for a tracked reply that fails, without failing itself', async () => {
    const replies = new ActiveReplies();
    const failing = deferred<undefined>();
    const tracked = replies.track(failing.promise);
    const stopping = replies.abortAll();
    failing.reject(new Error('boom'));
    await expect(tracked).rejects.toThrow('boom');
    await expect(stopping).resolves.toBeUndefined();
  });

  it('counts the tracked replies until they settle', async () => {
    const replies = new ActiveReplies();
    const a = deferred<undefined>();
    const b = deferred<undefined>();
    void replies.track(a.promise);
    replies.track(b.promise).catch(() => undefined);
    expect(replies.inFlight).toBe(2);
    a.resolve(undefined);
    b.reject(new Error('boom'));
    await vi.waitFor(() => {
      expect(replies.inFlight).toBe(0);
    });
  });
});

/** A promise settled from outside. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('TitleGenerations', () => {
  it('runs one generation at a time per conversation', async () => {
    const titles = new TitleGenerations();
    const first = deferred<string>();
    const running = titles.run('a', () => first.promise);
    expect(running).toBeInstanceOf(Promise);
    const generate = vi.fn(() => Promise.resolve('autre'));
    expect(titles.run('a', generate)).toBeUndefined();
    expect(generate).not.toHaveBeenCalled();
    // Another conversation is not blocked.
    await expect(titles.run('b', generate)).resolves.toBe('autre');

    first.resolve('titre');
    await expect(running).resolves.toBe('titre');
    await expect(titles.run('a', generate)).resolves.toBe('autre');
  });

  it('frees the conversation when a generation fails, even synchronously', async () => {
    const titles = new TitleGenerations();
    const failure = new Error('bug');
    await expect(titles.run('a', () => Promise.reject(failure))).rejects.toBe(failure);
    await expect(
      titles.run('a', () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    await expect(titles.run('a', () => Promise.resolve('ok'))).resolves.toBe('ok');
  });

  it('gives each generation its own signal, and aborts them all on shutdown', async () => {
    const titles = new TitleGenerations();
    const signals: AbortSignal[] = [];
    const untilAborted = (signal: AbortSignal) => {
      signals.push(signal);
      return new Promise<string>((_resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => {
            reject(new Error('aborted'));
          },
          { once: true },
        );
      });
    };
    const a = titles.run('a', untilAborted);
    const b = titles.run('b', untilAborted);
    expect(signals).toHaveLength(2);
    expect(signals[0]).not.toBe(signals[1]);
    expect(signals.some((signal) => signal.aborted)).toBe(false);

    // Resolves once every generation has settled, whatever its end: ready to be awaited on shutdown.
    await expect(titles.abortAll()).resolves.toBeUndefined();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    await expect(a).rejects.toThrow('aborted');
    await expect(b).rejects.toThrow('aborted');
    // Shut down for good.
    expect(titles.run('a', () => Promise.resolve('ok'))).toBeUndefined();
  });

  it('resolves at once on shutdown when nothing runs', async () => {
    await expect(new TitleGenerations().abortAll()).resolves.toBeUndefined();
  });

  it('starts nothing once shut down', async () => {
    const titles = new TitleGenerations();
    await titles.abortAll();
    const generate = vi.fn(() => Promise.resolve('titre'));
    expect(titles.run('a', generate)).toBeUndefined();
    expect(generate).not.toHaveBeenCalled();
  });

  it('waits on shutdown for a generation that settles only after the abort', async () => {
    const titles = new TitleGenerations();
    const late = deferred<string>();
    // Ignores its signal: settles only when the test says so.
    const running = titles.run('a', () => late.promise);
    let stopped = false;
    const stopping = titles.abortAll().then(() => {
      stopped = true;
    });
    for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
    expect(stopped).toBe(false);

    late.resolve('titre');
    await stopping;
    expect(stopped).toBe(true);
    await expect(running).resolves.toBe('titre');
  });

  it('aborts the generation of one conversation, and keeps it until it settles', async () => {
    const titles = new TitleGenerations();
    const signals = new Map<string, AbortSignal>();
    const answers = new Map<string, ReturnType<typeof deferred<string>>>();
    const generate = (id: string) => (signal: AbortSignal) => {
      signals.set(id, signal);
      const answer = deferred<string>();
      answers.set(id, answer);
      return answer.promise;
    };
    const a = titles.run('a', generate('a'));
    const b = titles.run('b', generate('b'));

    titles.abort('a');
    titles.abort('unknown');
    expect(signals.get('a')?.aborted).toBe(true);
    expect(signals.get('b')?.aborted).toBe(false);
    // Still running: no second generation until it settles.
    expect(titles.run('a', generate('a2'))).toBeUndefined();

    answers.get('a')?.resolve('titre a');
    answers.get('b')?.resolve('titre b');
    await expect(a).resolves.toBe('titre a');
    await expect(b).resolves.toBe('titre b');
  });

  it('frees the conversation once its generation has settled', async () => {
    const titles = new TitleGenerations();
    const answer = deferred<string>();
    const named = titles.run('a', () => answer.promise);
    expect(titles.run('a', () => Promise.resolve('autre'))).toBeUndefined();
    answer.resolve('titre');
    await named;
    await expect(titles.run('a', () => Promise.resolve('suivant'))).resolves.toBe('suivant');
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

type CompleteInput = Parameters<LlmClient['complete']>[0];

interface ScriptedLlm extends LlmClient {
  calls: Parameters<LlmClient['streamChat']>[0][];
  /** The title requests. */
  titleCalls: CompleteInput[];
}

/**
 * Yields the chunks in order; an `Error` in the script is thrown at that point.
 * A title request answers with `complete`, an empty answer by default.
 */
function scriptedLlm(
  script: (LlmChunk | Error)[],
  complete: (input: CompleteInput) => Promise<string> = () => Promise.resolve(''),
): ScriptedLlm {
  const calls: ScriptedLlm['calls'] = [];
  const titleCalls: CompleteInput[] = [];
  return {
    calls,
    titleCalls,
    async *streamChat(input) {
      calls.push(input);
      for (const step of script) {
        await Promise.resolve();
        if (step instanceof Error) throw step;
        yield step;
      }
    },
    complete: (input) => {
      titleCalls.push(input);
      return complete(input);
    },
  };
}

/**
 * A title request answered from outside, failing like the real client when its
 * signal aborts.
 */
function pendingTitle() {
  const answer = deferred<string>();
  return {
    ...answer,
    complete: ({ signal }: CompleteInput) => {
      signal.addEventListener(
        'abort',
        () => {
          answer.reject(new LlmError('aborted'));
        },
        { once: true },
      );
      return answer.promise;
    },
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
// Long: a title timeout left to the real timers would make the test time out.
const TITLE_TIMEOUT_MS = 60_000;
const CONVERSATION_TITLE = 'Déjà nommée';

function streamError(code: StreamErrorCode, message: string): StreamEvent {
  return { type: 'error', code, message };
}

const LLM_ERROR = streamError('llm_error', 'Murphy a rencontré un problème. Réessaie.');
const LLM_TIMEOUT = streamError('llm_timeout', 'Murphy ne répond pas. Réessaie.');
const INTERRUPTED = streamError('interrupted', 'La réponse a été interrompue.');

interface SetupOptions {
  timers?: ManualTimers;
  /**
   * The conversation has no title yet, so a complete reply to its first message
   * names it. By default it already has one: the reply then asks for no title.
   */
  untitled?: boolean;
  /** The tools of the reply settings; none by default. */
  tools?: ReplyContext['tools'];
  /** The bubbles of earlier replies of Murphy, one per reply, each after a message of the owner. */
  earlier?: readonly (readonly ActivityEntry[])[];
}

/** The instructions of a call without the date of the day (#516), which moves with the clock. */
function untimed(instructions: string | undefined): string | undefined {
  return instructions
    ?.split('\n\n')
    .filter((block) => !block.startsWith(TODAY_HEADING))
    .join('\n\n');
}

async function setup(
  llm: LlmClient,
  { timers = manualTimers(), untitled = false, tools = [], earlier = [] }: SetupOptions = {},
) {
  const { db } = await buildTestApp();
  const created = db.conversations.create();
  const conversation = untitled
    ? created
    : (db.conversations.rename(created.id, CONVERSATION_TITLE) ?? created);
  for (const activity of earlier) {
    db.messages.append({
      conversationId: conversation.id,
      role: 'user',
      content: 'Avant.',
      status: 'complete',
    });
    const before = db.messages.append({
      conversationId: conversation.id,
      role: 'assistant',
      content: 'Plus tôt.',
      status: 'complete',
    });
    db.messages.update(before.id, { content: 'Plus tôt.', status: 'complete', activity });
  }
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
  const titles = new TitleGenerations();
  const actionWatchers = new ActionWatchers();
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
    titles,
    actionWatchers,
    idleTimeoutMs: IDLE_TIMEOUT_MS,
    pingIntervalMs: PING_INTERVAL_MS,
    titleTimeoutMs: TITLE_TIMEOUT_MS,
    timers,
    tools,
    conversationId: conversation.id,
    userMessageId: user.id,
    assistantMessageId: assistant.id,
    client: {},
    // No message of these tests carries a photo.
    readPhoto: () => Promise.resolve(undefined),
  };
  const start: StreamEvent = {
    type: 'start',
    userMessageId: user.id,
    assistantMessageId: assistant.id,
  };
  const reply = () => db.messages.list(conversation.id).find(({ id }) => id === assistant.id);
  const finish = vi.spyOn(activeReplies, 'finish');
  const lockIsFree = () => {
    // Once shut down, no lock can be taken to probe: the reply must have released its own.
    if (activeReplies.closed) {
      return finish.mock.calls.some(([id, own]) => id === conversation.id && own === controller);
    }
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
    user,
    assistant,
    activeReplies,
    titles,
    controller,
    lockIsFree,
    timers,
    log,
    context,
    start,
    reply,
    expectAllReleased,
    ended,
    /** The owner stops the reply (`POST /conversations/:id/stop`). */
    userStops: () => {
      activeReplies.stop(conversation.id);
    },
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

  it('ends the instructions with the date and time of the reply, in the server time zone (#516)', async () => {
    const llm = scriptedLlm([text('Il est midi.')]);
    const t = await setup(llm);
    const before = t.db.now();
    await streamAssistantReply(t.context);
    const after = t.db.now();

    const last = llm.calls[0]?.instructions.split('\n\n').at(-1);
    expect([before, after].map((at) => todaySection(new Date(at), serverTimeZone()))).toContain(
      last,
    );
  });

  it('sends the stored personality as the instructions of the chat call', async () => {
    const llm = scriptedLlm([text('Il est midi.')]);
    const t = await setup(llm);
    t.db.settings.put('personality', 'Tu es direct et efficace.');
    await streamAssistantReply(t.context);

    expect(untimed(llm.calls[0]?.instructions)).toBe(
      `Tu es direct et efficace.\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_UNAVAILABLE}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
    );
  });

  it('adds the web search rules after the personality when web_search is offered', async () => {
    const llm = scriptedLlm([text('Il est midi.')]);
    const web = { search: fakeSearxng().service, reader: fakePageReader().reader };
    const t = await setup(llm, { tools: [createDateTimeTool(), createWebSearchTool(web)] });
    t.db.settings.put('personality', 'Tu es direct et efficace.');
    await streamAssistantReply(t.context);

    expect(untimed(llm.calls[0]?.instructions)).toBe(
      `Tu es direct et efficace.\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${WEB_SEARCH_INSTRUCTIONS}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_UNAVAILABLE}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
    );
  });

  it('adds the rules of the search in the conversations when search_conversations is offered', async () => {
    const llm = scriptedLlm([text('Il est midi.')]);
    const t = await setup(llm, { tools: [createDateTimeTool(), createSearchConversationsTool()] });
    await streamAssistantReply(t.context);

    expect(untimed(llm.calls[0]?.instructions)).toBe(
      `${DEFAULT_PERSONALITY}\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${CONVERSATION_SEARCH_INSTRUCTIONS}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_UNAVAILABLE}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
    );
  });

  it('sends the memory rules and the whole card, under short refs, after the personality when memory is offered', async () => {
    const llm = scriptedLlm([text('Il est midi.')]);
    const t = await setup(llm, { tools: [createDateTimeTool(), createMemoryTool()] });
    t.db.memory.add('Habite à Grenoble');
    t.db.settings.put('personality', 'Tu es direct et efficace.');
    await streamAssistantReply(t.context);

    const card = memoryCardSection([{ ref: 'f1', origin: 'manual', text: 'Habite à Grenoble' }]);
    expect(untimed(llm.calls[0]?.instructions)).toBe(
      `Tu es direct et efficace.\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${MEMORY_INSTRUCTIONS}\n\n${card}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_UNAVAILABLE}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
    );
  });

  it('gives the tools a memory card of the reply: its facts as the reply starts, its writes for the reply', async () => {
    const llm = scriptedLlm([text('Midi.')]);
    const t = await setup(llm, { tools: [createMemoryTool()] });
    t.db.memory.add('Habite à Grenoble');
    await streamAssistantReply(t.context);

    const memory = llm.calls[0]?.tools?.memory;
    expect(memory?.messageId).toBe(t.assistant.id);
    expect(memory?.card()).toEqual([{ ref: 'f1', origin: 'manual', text: 'Habite à Grenoble' }]);
    expect(memory?.factId('f1')).toBe(t.db.memory.list()[0]?.id);
  });

  it('relays each change of the memory as the tool makes it, without any bubble, and the reload shows it', async () => {
    const memoryTool = createMemoryTool();
    const llm: LlmClient = {
      async *streamChat({ tools, signal }) {
        yield text('Je note. ');
        if (tools === undefined) throw new Error('the reply should offer its tools');
        const result = await memoryTool.execute(
          { action: 'remember', text: 'A un chat', origin: 'said' },
          { ...tools, signal },
        );
        expect(result).toEqual({ ok: true, value: { saved: 'f1' } });
        yield text("C'est noté.");
      },
      complete: () => Promise.resolve(''),
    };
    const t = await setup(llm, { tools: [memoryTool] });
    await streamAssistantReply(t.context);

    const [event] = t.db.memory.eventsByMessage(t.conversation.id).get(t.assistant.id) ?? [];
    expect(event).toMatchObject({ kind: 'saved', text: 'A un chat' });
    expect(t.events).toEqual([
      t.start,
      { type: 'delta', text: 'Je note. ' },
      { type: 'memory', event },
      { type: 'delta', text: "C'est noté." },
      { type: 'done', messageId: t.assistant.id },
    ]);
    expect(t.reply()).toMatchObject({ status: 'complete', memory: [event] });
    expect(t.reply()).not.toHaveProperty('activity');
  });

  it('relays the action a write tool proposes, without any bubble, and the reload shows it', async () => {
    const noteTool = createTestWriteTool();
    const llm: LlmClient = {
      async *streamChat({ tools, signal }) {
        yield text('Je te propose une note. ');
        if (tools === undefined) throw new Error('the reply should offer its tools');
        const sdk = toSdkTools(tools.definitions, { ...tools, signal });
        const result: unknown = await sdk[TEST_WRITE_TOOL_NAME]?.execute?.(
          { title: 'Courses', body: 'Lait.' },
          {} as never,
        );
        expect(result).toEqual({ ok: true, value: ACTION_PROPOSED });
        yield text('Confirme-la.');
      },
      complete: () => Promise.resolve(''),
    };
    const t = await setup(llm, { tools: [noteTool] });
    await streamAssistantReply(t.context);

    const [action] = t.db.actions.byMessage(t.conversation.id).get(t.assistant.id) ?? [];
    expect(action).toMatchObject({ tool: TEST_WRITE_TOOL_NAME, state: 'pending' });
    expect(t.events).toEqual([
      t.start,
      { type: 'delta', text: 'Je te propose une note. ' },
      { type: 'action-proposed', action },
      { type: 'delta', text: 'Confirme-la.' },
      { type: 'done', messageId: t.assistant.id },
    ]);
    expect(t.reply()).toMatchObject({ status: 'complete', actions: [action] });
    expect(t.reply()).not.toHaveProperty('activity');
  });

  it('relays a decision on its action taken while it streams, and none once it is over', async () => {
    const decided = (state: 'running' | 'done'): Action => ({
      id: '5b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e',
      tool: TEST_WRITE_TOOL_NAME,
      state,
      proposal: { title: 'Note : Courses', detail: 'Lait.' },
      args: { title: 'Courses', body: 'Lait.' },
    });
    // Filled once the reply is set up, before it streams.
    const reply: { watchers?: ActionWatchers; id?: string } = {};
    const llm: LlmClient = {
      async *streamChat() {
        yield text('Je propose. ');
        await Promise.resolve();
        reply.watchers?.decided(reply.id ?? '', decided('running'));
        yield text('Voilà.');
      },
      complete: () => Promise.resolve(''),
    };
    const t = await setup(llm);
    reply.watchers = t.context.actionWatchers;
    reply.id = t.assistant.id;
    await streamAssistantReply(t.context);
    t.context.actionWatchers.decided(t.assistant.id, decided('done'));

    expect(t.events).toEqual([
      t.start,
      { type: 'delta', text: 'Je propose. ' },
      { type: 'action-decided', action: decided('running') },
      { type: 'delta', text: 'Voilà.' },
      { type: 'done', messageId: t.assistant.id },
    ]);
  });

  it('sends the default personality without the web search rules when web_search is not offered', async () => {
    const llm = scriptedLlm([text('Il est midi.')]);
    const t = await setup(llm, { tools: [createDateTimeTool()] });
    await streamAssistantReply(t.context);

    expect(untimed(llm.calls[0]?.instructions)).toBe(
      `${DEFAULT_PERSONALITY}\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_UNAVAILABLE}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
    );
  });

  it('adds the rules of report_issue when it is offered, instead of the line saying it is not wired', async () => {
    const llm = scriptedLlm([text('Il est midi.')]);
    const tracker = { repo: 'proprietaire/depot', create: vi.fn(), recentIssues: vi.fn() };
    const t = await setup(llm, { tools: [createReportIssueTool({ tracker })] });
    await streamAssistantReply(t.context);

    expect(untimed(llm.calls[0]?.instructions)).toBe(
      `${DEFAULT_PERSONALITY}\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_UNAVAILABLE}\n\n${REPORT_ISSUE_INSTRUCTIONS}`,
    );
  });

  it('adds the rules of the agenda when calendar_events is offered, instead of the line saying it is not wired', async () => {
    const llm = scriptedLlm([text('Il est midi.')]);
    const calendar: CalendarClient = {
      listCalendars: () => Promise.reject(new Error('unused')),
      listEvents: () => Promise.reject(new Error('unused')),
    };
    const t = await setup(llm, { tools: [createCalendarEventsTool({ calendar })] });
    await streamAssistantReply(t.context);

    expect(untimed(llm.calls[0]?.instructions)).toBe(
      `${DEFAULT_PERSONALITY}\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${CALENDAR_INSTRUCTIONS}\n\n${GMAIL_UNAVAILABLE}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
    );
  });

  describe('the tools of Gmail, offered along the right of the connection', () => {
    /** Tools named as Gmail's, never run: only their offer is looked at. */
    function gmailTools(): ToolDefinition[] {
      return ['gmail_search', 'gmail_show'].map((name) => ({
        name,
        description: 'Unused.',
        parameters: object({}),
        kind: 'read',
        labels: [() => ({ running: 'lit', done: 'a lu', failed: "n'a pas pu lire" })],
        execute: () => Promise.reject(new Error('unused')),
      }));
    }

    function offered(llm: ReturnType<typeof scriptedLlm>): string[] {
      return (llm.calls[0]?.tools?.definitions ?? []).map(({ name }) => name);
    }

    it('offers none of them, and says in one line Gmail is not wired, without a connection', async () => {
      const llm = scriptedLlm([text('Il est midi.')]);
      const t = await setup(llm, { tools: [createDateTimeTool(), ...gmailTools()] });
      await streamAssistantReply(t.context);

      expect(offered(llm)).toEqual(['datetime']);
      expect(llm.calls[0]?.instructions).toContain(GMAIL_UNAVAILABLE);
      expect(llm.calls[0]?.instructions).not.toContain(GMAIL_INSTRUCTIONS);
    });

    it('offers none of them to a connection made for the agenda alone', async () => {
      const llm = scriptedLlm([text('Il est midi.')]);
      const t = await setup(llm, { tools: [createDateTimeTool(), ...gmailTools()] });
      t.db.googleConnection.save({ refreshToken: 'jeton', scope: CALENDAR_SCOPE });
      await streamAssistantReply(t.context);

      expect(offered(llm)).toEqual(['datetime']);
      expect(llm.calls[0]?.instructions).toContain(GMAIL_UNAVAILABLE);
    });

    it('offers them, with their rules, once the connection holds the right of Gmail', async () => {
      const llm = scriptedLlm([text('Il est midi.')]);
      const t = await setup(llm, { tools: [createDateTimeTool(), ...gmailTools()] });
      t.db.googleConnection.save({
        refreshToken: 'jeton',
        scope: `${CALENDAR_SCOPE} ${GMAIL_SCOPE}`,
      });
      await streamAssistantReply(t.context);

      expect(offered(llm)).toEqual(['datetime', 'gmail_search', 'gmail_show']);
      expect(untimed(llm.calls[0]?.instructions)).toBe(
        `${DEFAULT_PERSONALITY}\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_INSTRUCTIONS}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
      );
    });

    it('offers the writes of Gmail along the same right, their rules right after those of Gmail', async () => {
      const llm = scriptedLlm([text('Il est midi.')]);
      const client = {} as GmailClient;
      const writes = createGmailWriteTools({ gmail: client, account: createGmailAccount(client) });
      const t = await setup(llm, { tools: [...gmailTools(), ...writes] });
      t.db.googleConnection.save({
        refreshToken: 'jeton',
        scope: `${CALENDAR_SCOPE} ${GMAIL_SCOPE}`,
      });
      await streamAssistantReply(t.context);

      expect(offered(llm)).toEqual([
        'gmail_search',
        'gmail_show',
        'gmail_draft',
        'gmail_send',
        'gmail_organize',
      ]);
      expect(untimed(llm.calls[0]?.instructions)).toBe(
        `${DEFAULT_PERSONALITY}\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_INSTRUCTIONS}\n\n${GMAIL_WRITE_INSTRUCTIONS}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
      );
    });

    it('offers none of the writes of Gmail to a connection made for the agenda alone', async () => {
      const llm = scriptedLlm([text('Il est midi.')]);
      const client = {} as GmailClient;
      const writes = createGmailWriteTools({ gmail: client, account: createGmailAccount(client) });
      const t = await setup(llm, { tools: [createDateTimeTool(), ...writes] });
      t.db.googleConnection.save({ refreshToken: 'jeton', scope: CALENDAR_SCOPE });
      await streamAssistantReply(t.context);

      expect(offered(llm)).toEqual(['datetime']);
      expect(llm.calls[0]?.instructions).toContain(GMAIL_UNAVAILABLE);
      expect(llm.calls[0]?.instructions).not.toContain(GMAIL_WRITE_INSTRUCTIONS);
    });
  });

  it('adds the rules of the training after the reminders when training_read is offered', async () => {
    const llm = scriptedLlm([text('Il est midi.')]);
    const t = await setup(llm, { tools: [createTrainingReadTool()] });
    await streamAssistantReply(t.context);

    expect(untimed(llm.calls[0]?.instructions)).toBe(
      `${DEFAULT_PERSONALITY}\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${trainingInstructions(false)}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_UNAVAILABLE}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
    );
  });

  describe('the tools that write the training, held back outside its conversations (#524)', () => {
    /** Tools named as the training's, never run: only their offer is looked at. */
    function heldTools(): ToolDefinition[] {
      return TRAINING_HELD_TOOL_NAMES.map((name) => ({
        name,
        description: 'Unused.',
        parameters: object({}),
        kind: 'read',
        labels: [() => ({ running: 'lit', done: 'a lu', failed: "n'a pas pu lire" })],
        execute: () => Promise.reject(new Error('unused')),
      }));
    }

    const tools = () => [createDateTimeTool(), createTrainingReadTool(), ...heldTools()];
    const ALL = ['datetime', TRAINING_READ_TOOL_NAME, ...TRAINING_HELD_TOOL_NAMES];

    it('offers the reading alone, with its short rules, until the reply reads the training', async () => {
      const llm = scriptedLlm([text('Ajouté.')]);
      const t = await setup(llm, { tools: tools() });
      await streamAssistantReply(t.context);

      const call = llm.calls[0];
      expect(call?.tools?.held?.groups).toEqual([
        { tools: TRAINING_HELD_TOOL_NAMES, after: [TRAINING_READ_TOOL_NAME] },
      ]);
      expect(untimed(call?.instructions)).toBe(
        `${DEFAULT_PERSONALITY}\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${TRAINING_READ_INSTRUCTIONS}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_UNAVAILABLE}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
      );
      // Once read, the whole rules, at the same place, and the rest unchanged.
      expect(untimed(call?.tools?.held?.instructions(new Set(ALL)))).toBe(
        `${DEFAULT_PERSONALITY}\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${trainingInstructions(false)}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_UNAVAILABLE}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
      );
    });

    it('offers them all, with the whole rules, in a conversation where a reply read the training', async () => {
      const llm = scriptedLlm([text('Décalée.')]);
      const read: ActivityEntry = {
        label: 'a lu',
        state: 'done',
        tool: TRAINING_READ_TOOL_NAME,
      };
      const t = await setup(llm, { tools: tools(), earlier: [[read]] });
      await streamAssistantReply(t.context);

      const call = llm.calls[0];
      expect(call?.tools?.held).toBeUndefined();
      expect(call?.tools?.definitions.map(({ name }) => name)).toEqual(ALL);
      expect(call?.instructions).toContain(trainingInstructions(false));
      expect(call?.instructions).not.toContain(TRAINING_READ_INSTRUCTIONS);
    });
  });

  it('logs one line at the end, without any text', async () => {
    const t = await setup(scriptedLlm([text('Il est '), text('midi.')]));
    await streamAssistantReply(t.context);

    const fields = t.ended();
    expect(Object.keys(fields).sort()).toEqual([
      'chars',
      'conversationId',
      'durationMs',
      'firstTokenMs',
      'outcome',
      'titled',
    ]);
    expect(fields).toMatchObject({
      conversationId: t.conversation.id,
      outcome: 'complete',
      titled: false,
      chars: 'Il est midi.'.length,
    });
    expect(fields['durationMs']).toBeTypeOf('number');
    expect(fields['durationMs']).toBeGreaterThanOrEqual(0);
    expect(fields['firstTokenMs']).toBeTypeOf('number');
    expect(fields['firstTokenMs']).toBeGreaterThanOrEqual(0);
    expect(fields['firstTokenMs']).toBeLessThanOrEqual(fields['durationMs'] as number);
    const logged = JSON.stringify(t.log.info.mock.calls);
    expect(logged).not.toContain('midi');
    expect(logged).not.toContain('heure');
  });

  it('measures the first token delay at the first piece of text, not the last', async () => {
    let clock = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    onTestFinished(() => {
      now.mockRestore();
    });
    const llm: LlmClient = {
      async *streamChat() {
        await Promise.resolve();
        clock = 10;
        yield text('Il est ');
        clock = 1_000;
        yield text('midi.');
        clock = 1_010;
      },
      complete: () => Promise.resolve(''),
    };
    const t = await setup(llm);
    await streamAssistantReply(t.context);
    expect(t.ended()).toMatchObject({ firstTokenMs: 10, durationMs: 1_010 });
  });

  it('counts the characters of the reply, not its UTF-16 units', async () => {
    const t = await setup(scriptedLlm([text('Été 🌞')]));
    await streamAssistantReply(t.context);
    expect(t.ended()).toMatchObject({ outcome: 'complete', chars: 5 });
  });

  it('logs no first token delay and no character when no text came', async () => {
    const t = await setup(scriptedLlm([ACTIVITY, new LlmError('http', 500)]));
    await streamAssistantReply(t.context);

    const fields = t.ended();
    expect(fields).toMatchObject({ outcome: 'error:llm_error', chars: 0, titled: false });
    expect(fields).not.toHaveProperty('firstTokenMs');
  });

  it.each([
    {
      name: 'stopped when the owner stops it',
      stop: (t: Setup) => {
        t.userStops();
      },
      outcome: 'stopped',
    },
    {
      name: 'interrupted on shutdown',
      stop: (t: Setup) => {
        void t.activeReplies.abortAll();
      },
      outcome: 'interrupted',
    },
  ])('logs the reply as $name, with the characters received', async ({ stop, outcome }) => {
    const t = await setup(silentLlm([text('Il est ')]));
    const finished = streamAssistantReply(t.context);
    await vi.waitFor(() => {
      expect(t.events.at(-1)).toEqual({ type: 'delta', text: 'Il est ' });
    });
    stop(t);
    await finished;
    expect(t.ended()).toMatchObject({ outcome, chars: 7, titled: false });
    expect(t.ended()['firstTokenMs']).toBeTypeOf('number');
  });

  it('sends no event while the model works without producing text', async () => {
    const t = await setup(scriptedLlm([ACTIVITY, text('Midi.'), ACTIVITY]));
    await streamAssistantReply(t.context);
    expect(t.events.map((event) => event.type)).toEqual(['start', 'delta', 'done']);
    expect(t.reply()?.content).toBe('Midi.');
  });

  it('offers the model the tools of the settings', async () => {
    const llm = scriptedLlm([text('Midi.')]);
    const tools = [createDateTimeTool()];
    const t = await setup(llm, { tools });
    await streamAssistantReply(t.context);

    // The tools run against the reply's database and conversation, and number their pages in the
    // reply's sources. The reply's timers carry the deadline of a proposal.
    expect(llm.calls[0]?.tools).toEqual({
      definitions: tools,
      db: t.db,
      conversationId: t.context.conversationId,
      sources: expect.any(ReplySources) as unknown,
      memory: expect.any(ReplyMemory) as unknown,
      actions: {
        messageId: t.assistant.id,
        proposed: expect.any(Function) as unknown,
        client: {},
        previousTools: [],
        toolsUsed: expect.any(Function) as unknown,
        proposedSoFar: expect.any(Function) as unknown,
      },
      timers: t.context.timers,
    });
  });

  it("tells a write tool's card what the app said of itself, and the tools of the reply's bubbles", async () => {
    const start = (toolCallId: string, tool: string): LlmChunk => ({
      type: 'tool-start',
      toolCallId,
      tool,
      label: 'cherche',
    });
    const llm = scriptedLlm([
      start('a', 'web_search'),
      start('b', 'datetime'),
      start('c', 'web_search'),
      text('Midi.'),
    ]);
    const t = await setup(llm, { tools: [createDateTimeTool()] });
    const client = { appVersion: '0.4.0', platform: 'android 15' };
    await streamAssistantReply({ ...t.context, client });

    const actions = llm.calls[0]?.tools?.actions;
    expect(actions?.client).toEqual(client);
    // By name, each once, in the order of their first bubble.
    expect(actions?.toolsUsed()).toEqual(['web_search', 'datetime']);
  });

  it("tells a write tool's card the actions the reply proposed so far, in order", async () => {
    const llm = scriptedLlm([text('Midi.')]);
    const t = await setup(llm);
    await streamAssistantReply(t.context);
    const first = t.db.actions.propose({
      messageId: t.assistant.id,
      tool: TEST_WRITE_TOOL_NAME,
      args: { title: 'Lait', body: 'Entier.' },
      proposal: { title: 'Note : Lait', detail: 'Entier.' },
    });

    const actions = llm.calls[0]?.tools?.actions;
    expect(actions?.proposedSoFar?.().map(({ id }) => id)).toEqual([first.id]);
  });

  it("tells a write tool's card the tools of the bubbles of Murphy's previous reply", async () => {
    const bubble = (tool: string | undefined): ActivityEntry => ({
      ...(tool === undefined ? {} : { tool }),
      label: 'a cherché',
      state: 'done',
    });
    const llm = scriptedLlm([text('Midi.')]);
    const t = await setup(llm, {
      earlier: [
        [bubble('datetime')],
        [bubble('web_search'), bubble(undefined), bubble('read_page'), bubble('web_search')],
      ],
    });
    await streamAssistantReply(t.context);

    // The last reply only, by name, each once, in order.
    expect(llm.calls[0]?.tools?.actions.previousTools).toEqual(['web_search', 'read_page']);
  });

  it('gives each reply sources of its own, empty at its start', async () => {
    const llm = scriptedLlm([text('Midi.')]);
    const first = await setup(llm, { tools: [createDateTimeTool()] });
    await streamAssistantReply(first.context);
    const sources = llm.calls[0]?.tools?.sources;
    sources?.addSearchResult({
      url: 'https://exemple.test/',
      title: 'Titre',
      site: 'exemple.test',
    });
    const second = await setup(llm, { tools: [createDateTimeTool()] });
    await streamAssistantReply(second.context);

    const next = llm.calls[1]?.tools?.sources;
    expect(next).toBeInstanceOf(ReplySources);
    expect(next).not.toBe(sources);
    expect(next?.list()).toEqual([]);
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
      const t = await setup(llm, { timers });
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

  describe('when the client leaves (#526)', () => {
    it('goes on to its end and saves the whole reply', async () => {
      const rest = deferred<undefined>();
      const llm: LlmClient = {
        async *streamChat() {
          yield text('Il est ');
          await rest.promise;
          yield text('midi.');
        },
        complete: () => Promise.resolve(''),
      };
      const t = await setup(llm);
      const finished = streamAssistantReply(t.context);
      await vi.waitFor(() => {
        expect(t.events).toHaveLength(2);
      });
      t.clientLeaves();
      rest.resolve(undefined);
      await finished;

      expect(t.events).toEqual([t.start, { type: 'delta', text: 'Il est ' }]);
      expect(t.reply()).toMatchObject({ content: 'Il est midi.', status: 'complete' });
      expect(t.ended()).toMatchObject({ outcome: 'complete' });
      t.expectAllReleased();
    });

    it('is still stopped by the owner afterwards', async () => {
      const t = await setup(silentLlm([text('Il est ')]));
      const finished = streamAssistantReply(t.context);
      await vi.waitFor(() => {
        expect(t.events).toHaveLength(2);
      });
      t.clientLeaves();
      expect(t.controller.signal.aborted).toBe(false);
      t.userStops();
      await finished;

      expect(t.reply()).toMatchObject({ content: 'Il est ', status: 'interrupted' });
      expect(t.ended()).toMatchObject({ outcome: 'stopped' });
      t.expectAllReleased();
    });

    it('stops at once a reply whose client left before the stream opened', async () => {
      const t = await setup(silentLlm([text('Il est ')]));
      t.clientLeaves();
      await streamAssistantReply(t.context);

      // Its own reason in the logs: nobody pressed stop.
      expect(t.controller.signal.reason).toEqual({ kind: 'given-up' });
      expect(t.reply()).toMatchObject({ status: 'interrupted' });
      expect(t.ended()).toMatchObject({ outcome: 'given-up' });
      t.expectAllReleased();
    });
  });

  describe('when the reply is stopped', () => {
    it('aborts the model call when the owner stops it, and keeps the text received', async () => {
      const t = await setup(silentLlm([text('Il est ')]));
      const finished = streamAssistantReply(t.context);
      await vi.waitFor(() => {
        expect(t.events).toHaveLength(2);
      });
      expect(t.controller.signal.aborted).toBe(false);
      t.userStops();
      await finished;

      expect(t.controller.signal.reason).toEqual({ kind: 'user' });
      expect(t.events).toEqual([t.start, { type: 'delta', text: 'Il est ' }]);
      expect(t.reply()).toMatchObject({ content: 'Il est ', status: 'interrupted' });
      expect(t.ended()).toMatchObject({ outcome: 'stopped' });
      t.expectAllReleased();
    });

    it('marks the reply interrupted when the owner stops it before any text', async () => {
      const t = await setup(silentLlm());
      const finished = streamAssistantReply(t.context);
      await vi.waitFor(() => {
        expect(t.events).toEqual([t.start]);
      });
      t.userStops();
      await finished;

      expect(t.reply()).toMatchObject({ content: '', status: 'interrupted' });
      expect(t.ended()).toMatchObject({ outcome: 'stopped' });
      t.expectAllReleased();
    });

    it('stays a stop of the owner when the idle timeout falls due afterwards', async () => {
      const t = await setup(silentLlm());
      const finished = streamAssistantReply(t.context);
      await vi.waitFor(() => {
        expect(t.events).toEqual([t.start]);
      });
      t.userStops();
      t.timers.advance(IDLE_TIMEOUT_MS);
      await finished;

      expect(t.controller.signal.reason).toEqual({ kind: 'user' });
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
          void t.activeReplies.abortAll();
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

    it('saves the reply as an error, without any event, when it fails after the owner stopped it', async () => {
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
      t.userStops();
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
      const setActivity = vi.spyOn(t.db.messages, 'setActivity');
      return { ...t, context: { ...t.context, previous }, update, setActivity };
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
        name: 'the owner stopping it',
        llm: () => silentLlm(),
        act: (t) => {
          t.userStops();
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
          void t.activeReplies.abortAll();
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
        // No tool was called: its bubbles are not even written back.
        expect(t.setActivity).not.toHaveBeenCalled();
        expect(t.ended()).toMatchObject({ outcome });
        t.expectAllReleased();
      },
    );

    it('keeps a previous error as an error when the owner stops before any text', async () => {
      const previous = { content: '', status: 'error' } as const;
      const t = await setupRetry(silentLlm(), previous);
      const finished = streamAssistantReply(t.context);
      await started(t);
      t.userStops();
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

    it('keeps the previous text and status when the owner stopped before an unexpected error', async () => {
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
      t.userStops();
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

    it('replaces the previous text with the new partial text when the owner stops', async () => {
      const t = await setupRetry(silentLlm([text('Midi')]));
      const finished = streamAssistantReply(t.context);
      await started(t, 2);
      t.userStops();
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

describe('streamAssistantReply, relaying the tools', () => {
  const CALL_A = '0b6c9f5e-2f4c-4d8a-9a51-3c1f2e7d8b90';
  const CALL_B = '5d0e3b8a-6c1f-4f2e-8a7d-9b4c2e1f0a36';
  const SEARCH = 'cherche « crêpes » sur internet';
  const SEARCH_DONE = 'a cherché « crêpes » sur internet';
  const CLOCK = "regarde la date et l'heure";
  const CLOCK_DONE = "a regardé la date et l'heure";
  const SEARCH_FAILED = "n'a pas pu chercher « crêpes » sur internet";

  /** The tool of a bubble of these tests: the clock is the datetime tool, the rest web search. */
  function toolOf(label: string): string {
    return label === CLOCK || label === CLOCK_DONE ? 'datetime' : 'web_search';
  }

  function toolStart(toolCallId: string, label: string): LlmChunk {
    return { type: 'tool-start', toolCallId, tool: toolOf(label), label };
  }

  function toolResult(
    toolCallId: string,
    label: string,
    state: ToolResultState = 'done',
  ): LlmChunk {
    return { type: 'tool-result', toolCallId, tool: toolOf(label), label, state };
  }

  /**
   * Yields what the test pushes, when it pushes it, until `end`; once aborted, fails like the real
   * client.
   */
  function pushedLlm() {
    const queue: (LlmChunk | Error | 'end')[] = [];
    let wake: (() => void) | undefined;
    const push = (...steps: (LlmChunk | Error | 'end')[]): void => {
      queue.push(...steps);
      wake?.();
    };
    const llm: LlmClient = {
      async *streamChat({ signal }) {
        signal.addEventListener('abort', () => wake?.(), { once: true });
        for (;;) {
          if (signal.aborted) throw new LlmError('aborted');
          const step = queue.shift();
          if (step === undefined) {
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
            wake = undefined;
          } else if (step === 'end') {
            return;
          } else if (step instanceof Error) {
            throw step;
          } else {
            yield step;
          }
        }
      },
      complete: () => Promise.resolve(''),
    };
    return { llm, push };
  }

  async function sent(t: Setup, count: number): Promise<void> {
    await vi.waitFor(() => {
      expect(t.events).toHaveLength(count);
    });
  }

  it('relays the tool events in order between the deltas, and saves the bubbles with the reply', async () => {
    const t = await setup(
      scriptedLlm([
        text('Je regarde. '),
        toolStart(CALL_A, SEARCH),
        toolResult(CALL_A, SEARCH_DONE),
        text('La pâte repose une heure.'),
      ]),
    );
    await streamAssistantReply(t.context);

    expect(t.events).toEqual([
      t.start,
      { type: 'delta', text: 'Je regarde. ' },
      { type: 'tool-start', toolCallId: CALL_A, tool: 'web_search', label: SEARCH },
      {
        type: 'tool-result',
        toolCallId: CALL_A,
        tool: 'web_search',
        label: SEARCH_DONE,
        state: 'done',
      },
      { type: 'delta', text: 'La pâte repose une heure.' },
      { type: 'done', messageId: t.assistant.id },
    ]);
    expect(t.reply()).toEqual({
      ...t.assistant,
      content: 'Je regarde. La pâte repose une heure.',
      status: 'complete',
      activity: [{ tool: 'web_search', label: SEARCH_DONE, state: 'done' }],
    });
    expect(t.ended()).toMatchObject({ outcome: 'complete' });
    t.expectAllReleased();
  });

  it('saves each bubble before relaying it: a reading during the reply sees the tool running', async () => {
    const { llm, push } = pushedLlm();
    const t = await setup(llm);
    const saved: (MessageActivity | undefined)[] = [];
    const send = t.stream.send.bind(t.stream);
    vi.spyOn(t.stream, 'send').mockImplementation((event) => {
      if (event.type.startsWith('tool-')) saved.push(t.reply()?.activity);
      send(event);
    });
    const finished = streamAssistantReply(t.context);

    push(toolStart(CALL_A, SEARCH));
    await sent(t, 2);
    expect(t.reply()).toEqual({
      ...t.assistant,
      activity: [{ tool: 'web_search', label: SEARCH, state: 'running' }],
    });

    push(toolResult(CALL_A, SEARCH_DONE));
    await sent(t, 3);
    expect(t.reply()?.activity).toEqual([
      { tool: 'web_search', label: SEARCH_DONE, state: 'done' },
    ]);

    push(text('La pâte repose une heure.'), 'end');
    await finished;
    expect(saved).toEqual([
      [{ tool: 'web_search', label: SEARCH, state: 'running' }],
      [{ tool: 'web_search', label: SEARCH_DONE, state: 'done' }],
    ]);
    expect(t.reply()).toMatchObject({ content: 'La pâte repose une heure.', status: 'complete' });
  });

  it('relays two calls of one round as start, start, result, result, and keeps their order', async () => {
    const t = await setup(
      scriptedLlm([
        toolStart(CALL_A, SEARCH),
        toolStart(CALL_B, CLOCK),
        toolResult(CALL_A, SEARCH_DONE),
        toolResult(CALL_B, CLOCK_DONE),
        text('La pâte repose une heure, et il est midi.'),
      ]),
    );
    await streamAssistantReply(t.context);

    expect(t.events.slice(1, 5)).toEqual([
      { type: 'tool-start', toolCallId: CALL_A, tool: 'web_search', label: SEARCH },
      { type: 'tool-start', toolCallId: CALL_B, tool: 'datetime', label: CLOCK },
      {
        type: 'tool-result',
        toolCallId: CALL_A,
        tool: 'web_search',
        label: SEARCH_DONE,
        state: 'done',
      },
      {
        type: 'tool-result',
        toolCallId: CALL_B,
        tool: 'datetime',
        label: CLOCK_DONE,
        state: 'done',
      },
    ]);
    expect(t.reply()?.activity).toEqual([
      { tool: 'web_search', label: SEARCH_DONE, state: 'done' },
      { tool: 'datetime', label: CLOCK_DONE, state: 'done' },
    ]);
  });

  it('relays a call whose service broke down as failed, under its failure label, and saves it so', async () => {
    const t = await setup(
      scriptedLlm([
        toolStart(CALL_A, SEARCH),
        toolResult(CALL_A, SEARCH_FAILED, 'failed'),
        text('La recherche ne répond pas.'),
      ]),
    );
    await streamAssistantReply(t.context);

    expect(t.events[2]).toEqual({
      type: 'tool-result',
      toolCallId: CALL_A,
      tool: 'web_search',
      label: SEARCH_FAILED,
      state: 'failed',
    });
    // What the real stream sends: every event must pass its schema.
    for (const event of t.events) expect(() => encodeStreamEvent(event)).not.toThrow();
    // The end of the reply cancels only the calls still running.
    expect(t.reply()).toMatchObject({
      status: 'complete',
      activity: [{ tool: 'web_search', label: SEARCH_FAILED, state: 'failed' }],
    });
  });

  it('keeps a failed call failed when the reply fails afterwards', async () => {
    const t = await setup(
      scriptedLlm([
        toolStart(CALL_A, SEARCH),
        toolResult(CALL_A, SEARCH_FAILED, 'failed'),
        toolStart(CALL_B, CLOCK),
        new LlmError('network'),
      ]),
    );
    await streamAssistantReply(t.context);

    expect(t.reply()?.activity).toEqual([
      { tool: 'web_search', label: SEARCH_FAILED, state: 'failed' },
      { tool: 'datetime', label: CLOCK, state: 'cancelled' },
    ]);
  });

  it('leaves no activity on a reply without any tool call', async () => {
    const t = await setup(scriptedLlm([text('Midi.')]));
    await streamAssistantReply(t.context);

    expect(t.reply()).toEqual({ ...t.assistant, content: 'Midi.', status: 'complete' });
  });

  it('cancels a bubble still running when the reply completes without its result', async () => {
    const t = await setup(scriptedLlm([toolStart(CALL_A, SEARCH), text('Midi.')]));
    await streamAssistantReply(t.context);

    expect(t.events.map((event) => event.type)).toEqual(['start', 'tool-start', 'delta', 'done']);
    expect(t.reply()).toMatchObject({
      status: 'complete',
      activity: [{ tool: 'web_search', label: SEARCH, state: 'cancelled' }],
    });
  });

  it.each([
    {
      name: 'the owner stops it',
      stop: (t: Setup) => {
        t.userStops();
      },
      row: { status: 'interrupted' },
      outcome: 'stopped',
    },
    {
      name: 'its conversation is being deleted',
      stop: (t: Setup) => {
        t.activeReplies.abort(t.conversation.id);
      },
      row: { status: 'interrupted' },
      outcome: 'interrupted',
    },
    {
      name: 'the server shuts down',
      stop: (t: Setup) => {
        void t.activeReplies.abortAll();
      },
      row: { status: 'interrupted' },
      outcome: 'interrupted',
    },
    {
      name: 'the model fails',
      stop: (_t: Setup, push: (step: Error) => void) => {
        push(new LlmError('network'));
      },
      row: { status: 'error' },
      event: LLM_ERROR,
      outcome: 'error:llm_error',
    },
  ])(
    'cancels the bubbles still running when $name, keeps those done, and relays nothing more',
    async ({ stop, row, event, outcome }) => {
      const { llm, push } = pushedLlm();
      const t = await setup(llm);
      const finished = streamAssistantReply(t.context);
      push(toolStart(CALL_A, SEARCH), toolStart(CALL_B, CLOCK), toolResult(CALL_A, SEARCH_DONE));
      await sent(t, 4);
      stop(t, push);
      await finished;

      expect(t.events.slice(4)).toEqual(event === undefined ? [] : [event]);
      expect(t.reply()).toMatchObject({
        content: '',
        ...row,
        activity: [
          { tool: 'web_search', label: SEARCH_DONE, state: 'done' },
          { tool: 'datetime', label: CLOCK, state: 'cancelled' },
        ],
      });
      expect(t.ended()).toMatchObject({ outcome });
      t.expectAllReleased();
    },
  );

  it('cancels the bubbles still running after an unexpected error', async () => {
    const { llm, push } = pushedLlm();
    const t = await setup(llm);
    const finished = streamAssistantReply(t.context);
    push(toolStart(CALL_A, SEARCH));
    await sent(t, 2);
    push(new Error('bug'));
    await finished;

    expect(t.events.at(-1)).toEqual(INTERNAL_ERROR);
    expect(t.reply()).toMatchObject({
      status: 'error',
      activity: [{ tool: 'web_search', label: SEARCH, state: 'cancelled' }],
    });
    t.expectAllReleased();
  });

  it('reports a failure to save a bubble as an internal error, and still saves the reply', async () => {
    const t = await setup(scriptedLlm([text('Je regarde. '), toolStart(CALL_A, SEARCH)]));
    const failure = new Error('disk full');
    vi.spyOn(t.db.messages, 'setActivity').mockImplementationOnce(() => {
      throw failure;
    });
    await streamAssistantReply(t.context);

    expect(t.events).toEqual([t.start, { type: 'delta', text: 'Je regarde. ' }, INTERNAL_ERROR]);
    expect(t.reply()).toMatchObject({
      content: 'Je regarde. ',
      status: 'error',
      activity: [{ tool: 'web_search', label: SEARCH, state: 'cancelled' }],
    });
    expect(t.log.error.mock.calls[0]?.[0]).toMatchObject({
      err: failure,
      outcome: 'error:internal',
    });
    t.expectAllReleased();
  });

  it('shortens or replaces a label out of bounds, and never fails the reply for it', async () => {
    const t = await setup(
      scriptedLlm([toolStart(CALL_A, 'x'.repeat(300)), toolResult(CALL_A, '  \n '), text('Midi.')]),
    );
    await streamAssistantReply(t.context);

    const shortened = `${'x'.repeat(199)}…`;
    expect(t.events.slice(1, 3)).toEqual([
      { type: 'tool-start', toolCallId: CALL_A, tool: 'web_search', label: shortened },
      {
        type: 'tool-result',
        toolCallId: CALL_A,
        tool: 'web_search',
        label: 'a utilisé un outil',
        state: 'done',
      },
    ]);
    // What the real stream sends: every event must pass its schema.
    for (const event of t.events) expect(() => encodeStreamEvent(event)).not.toThrow();
    expect(t.reply()).toMatchObject({
      status: 'complete',
      activity: [{ tool: 'web_search', label: 'a utilisé un outil', state: 'done' }],
    });
  });

  it('relays nothing for a result without a start', async () => {
    const t = await setup(scriptedLlm([toolResult(CALL_A, SEARCH_DONE), text('Midi.')]));
    await streamAssistantReply(t.context);

    expect(t.events.map((event) => event.type)).toEqual(['start', 'delta', 'done']);
    expect(t.reply()).not.toHaveProperty('activity');
  });

  it('relays a call once, even when it is started twice', async () => {
    const t = await setup(
      scriptedLlm([
        toolStart(CALL_A, SEARCH),
        toolStart(CALL_A, SEARCH),
        toolResult(CALL_A, SEARCH_DONE),
        text('Midi.'),
      ]),
    );
    await streamAssistantReply(t.context);

    expect(t.events.map((event) => event.type)).toEqual([
      'start',
      'tool-start',
      'tool-result',
      'delta',
      'done',
    ]);
    expect(t.reply()?.activity).toEqual([
      { tool: 'web_search', label: SEARCH_DONE, state: 'done' },
    ]);
  });

  describe('the idle timeout', () => {
    it('is paused while a tool runs, even longer than the timeout', async () => {
      const { llm, push } = pushedLlm();
      const t = await setup(llm);
      const finished = streamAssistantReply(t.context);
      push(toolStart(CALL_A, SEARCH));
      await sent(t, 2);

      t.timers.advance(IDLE_TIMEOUT_MS * 10);
      expect(t.controller.signal.aborted).toBe(false);

      push(toolResult(CALL_A, SEARCH_DONE));
      await sent(t, 3);
      t.timers.advance(IDLE_TIMEOUT_MS - 1);
      expect(t.controller.signal.aborted).toBe(false);
      push(text('La pâte repose une heure.'), 'end');
      await finished;

      expect(t.reply()).toMatchObject({ content: 'La pâte repose une heure.', status: 'complete' });
      t.expectAllReleased();
    });

    it('restarts once every running tool has its result, and then gives up on a silent model', async () => {
      const { llm, push } = pushedLlm();
      const t = await setup(llm);
      const finished = streamAssistantReply(t.context);
      push(toolStart(CALL_A, SEARCH), toolStart(CALL_B, CLOCK), toolResult(CALL_A, SEARCH_DONE));
      await sent(t, 4);
      // One tool still runs.
      t.timers.advance(IDLE_TIMEOUT_MS * 5);
      expect(t.controller.signal.aborted).toBe(false);

      push(toolResult(CALL_B, CLOCK_DONE));
      await sent(t, 5);
      t.timers.advance(IDLE_TIMEOUT_MS - 1);
      expect(t.controller.signal.aborted).toBe(false);
      t.timers.advance(1);
      expect(t.controller.signal.reason).toEqual({ kind: 'idle' });
      await finished;

      expect(t.events.at(-1)).toEqual(LLM_TIMEOUT);
      expect(t.reply()).toMatchObject({
        content: '',
        status: 'error',
        activity: [
          { tool: 'web_search', label: SEARCH_DONE, state: 'done' },
          { tool: 'datetime', label: CLOCK_DONE, state: 'done' },
        ],
      });
      expect(t.ended()).toMatchObject({ outcome: 'error:llm_timeout' });
      t.expectAllReleased();
    });

    it('still applies before any tool', async () => {
      const { llm, push } = pushedLlm();
      const t = await setup(llm);
      const finished = streamAssistantReply(t.context);
      push(text('Je regarde. '));
      await sent(t, 2);
      t.timers.advance(IDLE_TIMEOUT_MS);
      expect(t.controller.signal.reason).toEqual({ kind: 'idle' });
      await finished;
      expect(t.events.at(-1)).toEqual(INTERRUPTED);
    });
  });

  describe('when it regenerates a previous reply', () => {
    const PREVIOUS_ACTIVITY: MessageActivity = [{ label: CLOCK_DONE, state: 'done' }];

    async function setupRetry(llm: LlmClient, previous: PreviousReply) {
      const t = await setup(llm);
      t.db.messages.update(t.assistant.id, previous);
      const update = vi.spyOn(t.db.messages, 'update');
      return { ...t, context: { ...t.context, previous }, update };
    }

    it('replaces the previous bubbles with those of the new reply', async () => {
      const previous = {
        content: 'Il était ',
        status: 'interrupted',
        activity: PREVIOUS_ACTIVITY,
      } as const;
      const t = await setupRetry(
        scriptedLlm([
          toolStart(CALL_A, SEARCH),
          toolResult(CALL_A, SEARCH_DONE),
          text('La pâte repose une heure.'),
        ]),
        previous,
      );
      await streamAssistantReply(t.context);

      expect(t.reply()).toMatchObject({
        content: 'La pâte repose une heure.',
        status: 'complete',
        activity: [{ tool: 'web_search', label: SEARCH_DONE, state: 'done' }],
      });
    });

    it('removes the previous bubbles when the new reply calls no tool', async () => {
      const previous = {
        content: 'Il était ',
        status: 'interrupted',
        activity: PREVIOUS_ACTIVITY,
      } as const;
      const t = await setupRetry(scriptedLlm([text('Midi.')]), previous);
      await streamAssistantReply(t.context);

      expect(t.reply()).toEqual({ ...t.assistant, content: 'Midi.', status: 'complete' });
    });

    it.each([
      { name: 'its bubbles', activity: PREVIOUS_ACTIVITY },
      { name: 'no bubble', activity: undefined },
    ])(
      'puts back the previous text, status and $name when the new reply ends without text after a tool',
      async ({ activity }) => {
        const previous: PreviousReply = {
          content: 'Il était ',
          status: 'interrupted',
          ...(activity === undefined ? {} : { activity }),
        };
        const t = await setupRetry(
          scriptedLlm([
            toolStart(CALL_A, SEARCH),
            toolResult(CALL_A, SEARCH_DONE),
            new LlmError('http', 500),
          ]),
          previous,
        );
        const before = t.db.conversations.get(t.conversation.id);
        await streamAssistantReply(t.context);

        expect(t.events.at(-1)).toEqual(LLM_ERROR);
        expect(t.reply()).toEqual({ ...t.assistant, ...previous });
        // The bubbles were progress: the row is not rewritten, the conversation does not move.
        expect(t.update).not.toHaveBeenCalled();
        expect(t.db.conversations.get(t.conversation.id)).toEqual(before);
      },
    );
  });
});

describe('streamAssistantReply, naming the conversation', () => {
  const MODEL_TITLE = 'Heure actuelle';

  function done(t: Setup): StreamEvent {
    return { type: 'done', messageId: t.assistant.id };
  }

  /** Waits until `done` was sent, the title being generated. */
  async function untilDone(t: Setup): Promise<void> {
    await vi.waitFor(() => {
      expect(t.events.at(-1)).toEqual(done(t));
    });
  }

  it('names the conversation after the first complete reply: done, then title', async () => {
    const llm = scriptedLlm([text('Midi.')], () => Promise.resolve(`« ${MODEL_TITLE} ».`));
    const t = await setup(llm, { untitled: true });
    await streamAssistantReply(t.context);

    expect(t.events).toEqual([
      t.start,
      { type: 'delta', text: 'Midi.' },
      done(t),
      { type: 'title', title: MODEL_TITLE },
    ]);
    expect(t.db.conversations.get(t.conversation.id)?.title).toBe(MODEL_TITLE);
    expect(llm.titleCalls).toHaveLength(1);
    expect(llm.titleCalls[0]?.prompt).toBe(QUESTION);
    // Its own signal: never the reply's, which a stop of the owner aborts.
    expect(llm.titleCalls[0]?.signal).not.toBe(t.controller.signal);
    expect(llm.titleCalls[0]?.signal.aborted).toBe(false);
    expect(t.reply()).toMatchObject({ content: 'Midi.', status: 'complete' });
    expect(t.ended()).toMatchObject({ outcome: 'complete', titled: true });
    t.expectAllReleased();
  });

  it('frees the conversation as soon as done is sent, and keeps pinging while the title is generated', async () => {
    const title = pendingTitle();
    const t = await setup(scriptedLlm([text('Midi.')], title.complete), { untitled: true });
    const finished = streamAssistantReply(t.context);
    await untilDone(t);

    expect(t.lockIsFree()).toBe(true);
    expect(t.controller.signal.aborted).toBe(true);
    expect(t.stream.closed).toBe(false);
    expect(t.log.info).not.toHaveBeenCalled();
    t.timers.advance(PING_INTERVAL_MS);
    expect(t.pings()).toBe(1);

    title.resolve(MODEL_TITLE);
    await finished;
    expect(t.events.at(-1)).toEqual({ type: 'title', title: MODEL_TITLE });
    t.expectAllReleased();
  });

  it('still saves the title when the client leaves after done, and the reply stays complete', async () => {
    const title = pendingTitle();
    const llm = scriptedLlm([text('Midi.')], title.complete);
    const t = await setup(llm, { untitled: true });
    const finished = streamAssistantReply(t.context);
    await untilDone(t);

    t.clientLeaves();
    expect(llm.titleCalls[0]?.signal.aborted).toBe(false);
    title.resolve(MODEL_TITLE);
    await finished;

    expect(t.db.conversations.get(t.conversation.id)?.title).toBe(MODEL_TITLE);
    expect(t.events).toEqual([t.start, { type: 'delta', text: 'Midi.' }, done(t)]);
    expect(t.reply()).toMatchObject({ content: 'Midi.', status: 'complete' });
    expect(t.ended()).toMatchObject({ outcome: 'complete', titled: true });
    t.expectAllReleased();
  });

  it('falls back to the first message when the model gives no title in time', async () => {
    const title = pendingTitle();
    const t = await setup(scriptedLlm([text('Midi.')], title.complete), { untitled: true });
    const finished = streamAssistantReply(t.context);
    await untilDone(t);

    t.timers.advance(TITLE_TIMEOUT_MS);
    await finished;
    expect(t.events.at(-1)).toEqual({ type: 'title', title: fallbackTitle(QUESTION) });
    expect(t.db.conversations.get(t.conversation.id)?.title).toBe(fallbackTitle(QUESTION));
    t.expectAllReleased();
  });

  it('falls back to the first message when the model answers with reasoning only', async () => {
    const t = await setup(
      scriptedLlm([text('Midi.')], () => Promise.resolve('')),
      {
        untitled: true,
      },
    );
    await streamAssistantReply(t.context);
    expect(t.events.at(-1)).toEqual({ type: 'title', title: fallbackTitle(QUESTION) });
    t.expectAllReleased();
  });

  it('asks for no title when the conversation already has one', async () => {
    const llm = scriptedLlm([text('Midi.')]);
    const t = await setup(llm);
    await streamAssistantReply(t.context);

    expect(t.events.at(-1)).toEqual(done(t));
    expect(llm.titleCalls).toEqual([]);
    expect(t.db.conversations.get(t.conversation.id)?.title).toBe(CONVERSATION_TITLE);
    expect(t.ended()).toMatchObject({ outcome: 'complete', titled: false });
    t.expectAllReleased();
  });

  it.each([
    {
      name: 'renamed',
      change: (t: Setup) => {
        t.db.conversations.rename(t.conversation.id, 'Mon titre');
      },
      title: 'Mon titre',
    },
    {
      name: 'deleted',
      change: (t: Setup) => {
        t.db.conversations.remove(t.conversation.id);
      },
      title: undefined,
    },
  ])('sends no title when the conversation is $name meanwhile', async ({ change, title }) => {
    const pending = pendingTitle();
    const t = await setup(scriptedLlm([text('Midi.')], pending.complete), { untitled: true });
    const finished = streamAssistantReply(t.context);
    await untilDone(t);

    change(t);
    pending.resolve(MODEL_TITLE);
    await finished;
    expect(t.events.at(-1)).toEqual(done(t));
    expect(t.db.conversations.get(t.conversation.id)?.title).toBe(title);
    expect(t.ended()).toMatchObject({ outcome: 'complete', titled: false });
    t.expectAllReleased();
  });

  it('asks for no title on the second exchange', async () => {
    const llm = scriptedLlm([text('Oui.')]);
    const t = await setup(llm, { untitled: true });
    t.db.messages.update(t.assistant.id, { content: 'Midi.', status: 'complete' });
    const second = t.db.messages.append({
      conversationId: t.conversation.id,
      role: 'user',
      content: 'Tu es sûr ?',
      status: 'complete',
    });
    const reply = t.db.messages.append({
      conversationId: t.conversation.id,
      role: 'assistant',
      content: '',
      status: 'interrupted',
    });
    await streamAssistantReply({
      ...t.context,
      userMessageId: second.id,
      assistantMessageId: reply.id,
    });

    expect(t.events.at(-1)).toEqual({ type: 'done', messageId: reply.id });
    expect(llm.titleCalls).toEqual([]);
    expect(t.db.conversations.get(t.conversation.id)?.title).toBeNull();
    expect(t.ended()).toMatchObject({ outcome: 'complete', titled: false });
    t.expectAllReleased();
  });

  it.each([
    { name: 'a model error', script: [new LlmError('http', 500)] },
    { name: 'an interrupted reply', script: [text('Il est '), new LlmError('network')] },
  ])('asks for no title after $name', async ({ script }) => {
    const llm = scriptedLlm(script);
    const t = await setup(llm, { untitled: true });
    await streamAssistantReply(t.context);

    expect(t.events.at(-1)?.type).toBe('error');
    expect(llm.titleCalls).toEqual([]);
    expect(t.db.conversations.get(t.conversation.id)?.title).toBeNull();
    expect(t.ended()).toMatchObject({ titled: false });
    t.expectAllReleased();
  });

  it('names the conversation after a successful retry of its first exchange', async () => {
    const llm = scriptedLlm([text('Midi.')], () => Promise.resolve(MODEL_TITLE));
    const t = await setup(llm, { untitled: true });
    const previous = { content: '', status: 'error' } as const;
    t.db.messages.update(t.assistant.id, previous);
    await streamAssistantReply({ ...t.context, previous });

    expect(t.events.slice(-2)).toEqual([done(t), { type: 'title', title: MODEL_TITLE }]);
    expect(t.db.conversations.get(t.conversation.id)?.title).toBe(MODEL_TITLE);
    expect(t.ended()).toMatchObject({ outcome: 'complete', titled: true });
    t.expectAllReleased();
  });

  it('runs a single title generation per conversation at a time', async () => {
    const title = pendingTitle();
    const llm = scriptedLlm([text('Midi.')], title.complete);
    const t = await setup(llm, { untitled: true });
    const first = streamAssistantReply(t.context);
    await untilDone(t);

    // Another reply to the same first message completes while the title is generated.
    const controller = t.activeReplies.start(t.conversation.id);
    if (controller === undefined) throw new Error('the lock must be free');
    const other = fakeStream();
    const log = { info: vi.fn(), error: vi.fn() };
    await streamAssistantReply({ ...t.context, controller, stream: other.stream, log });

    expect(other.events.at(-1)?.type).toBe('done');
    expect(other.stream.closed).toBe(true);
    expect(log.info.mock.calls[0]?.[0]).toMatchObject({ outcome: 'complete', titled: false });
    expect(llm.titleCalls).toHaveLength(1);

    title.resolve(MODEL_TITLE);
    await first;
    expect(t.events.at(-1)).toEqual({ type: 'title', title: MODEL_TITLE });
    expect(t.ended()).toMatchObject({ outcome: 'complete', titled: true });
    t.expectAllReleased();
  });

  it.each([
    {
      name: 'the title cannot be saved',
      breakIt: (t: Setup, failure: Error) =>
        vi.spyOn(t.db.conversations, 'setTitleIfEmpty').mockImplementation(() => {
          throw failure;
        }),
    },
    {
      name: 'the title event cannot be sent',
      breakIt: (t: Setup, failure: Error) => {
        const send = t.stream.send.bind(t.stream);
        return vi.spyOn(t.stream, 'send').mockImplementation((event) => {
          if (event.type === 'title') throw failure;
          send(event);
        });
      },
    },
  ])('never sends an error nor changes the reply when $name, and logs it', async ({ breakIt }) => {
    const t = await setup(
      scriptedLlm([text('Midi.')], () => Promise.resolve(MODEL_TITLE)),
      {
        untitled: true,
      },
    );
    const failure = new Error('disk full');
    breakIt(t, failure);
    const update = vi.spyOn(t.db.messages, 'update');
    await expect(streamAssistantReply(t.context)).resolves.toBeUndefined();

    expect(t.events).toEqual([t.start, { type: 'delta', text: 'Midi.' }, done(t)]);
    expect(t.reply()).toMatchObject({ content: 'Midi.', status: 'complete' });
    expect(update).toHaveBeenCalledOnce();
    expect(t.log.info).not.toHaveBeenCalled();
    expect(t.log.error).toHaveBeenCalledOnce();
    expect(t.log.error.mock.calls[0]?.[0]).toMatchObject({
      err: failure,
      outcome: 'complete',
      titled: false,
    });
    t.expectAllReleased();
  });

  it('registers the title in the same synchronous step that frees the lock', async () => {
    // A shutdown arriving in between would find neither the reply's lock nor its title.
    const title = pendingTitle();
    const t = await setup(scriptedLlm([text('Midi.')], title.complete), { untitled: true });
    const finish = t.activeReplies.finish.bind(t.activeReplies);
    let titleRegistered: boolean | undefined;
    vi.spyOn(t.activeReplies, 'finish').mockImplementationOnce((id, controller) => {
      finish(id, controller);
      // Runs at the first `await` after the lock is freed.
      queueMicrotask(() => {
        const probe = t.titles.run(id, () => Promise.resolve());
        titleRegistered = probe === undefined;
      });
    });
    const finished = streamAssistantReply(t.context);
    await untilDone(t);

    expect(titleRegistered).toBe(true);
    title.resolve(MODEL_TITLE);
    await finished;
    expect(t.ended()).toMatchObject({ outcome: 'complete', titled: true });
  });

  it('abandons the title on shutdown, without saving it', async () => {
    const title = pendingTitle();
    const llm = scriptedLlm([text('Midi.')], title.complete);
    const t = await setup(llm, { untitled: true });
    const finished = streamAssistantReply(t.context);
    await untilDone(t);

    // The lock is already free: only the title registry reaches the generation.
    void t.activeReplies.abortAll();
    expect(llm.titleCalls[0]?.signal.aborted).toBe(false);
    const stopped = t.titles.abortAll();
    expect(llm.titleCalls[0]?.signal.aborted).toBe(true);
    await stopped;
    await finished;

    expect(t.db.conversations.get(t.conversation.id)?.title).toBeNull();
    expect(t.events.at(-1)).toEqual(done(t));
    expect(t.reply()).toMatchObject({ content: 'Midi.', status: 'complete' });
    expect(t.ended()).toMatchObject({ outcome: 'complete', titled: false });
    t.expectAllReleased();
  });

  it('logs neither the title nor any text', async () => {
    const t = await setup(
      scriptedLlm([text('Il est midi.')], () => Promise.resolve(MODEL_TITLE)),
      {
        untitled: true,
      },
    );
    await streamAssistantReply(t.context);

    expect(t.ended()).toMatchObject({ titled: true });
    const logged = JSON.stringify([t.log.info.mock.calls, t.log.error.mock.calls]);
    expect(logged).not.toContain('Heure');
    expect(logged).not.toContain('heure');
    expect(logged).not.toContain('midi');
    t.expectAllReleased();
  });
});

describe('streamAssistantReply, citing sources', () => {
  const CALL_A = '0b6c9f5e-2f4c-4d8a-9a51-3c1f2e7d8b90';
  const CALL_B = '5d0e3b8a-6c1f-4f2e-8a7d-9b4c2e1f0a36';
  const CALL_C = '9a1d2c3b-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
  const SEARCHING = 'cherche « météo » sur internet';
  const SEARCHED = 'a cherché « météo » sur internet';

  function page(index: number): Omit<Source, 'number'> {
    return {
      url: `https://meteo${String(index)}.test/page`,
      title: `Météo ${String(index)}`,
      site: `meteo${String(index)}.test`,
    };
  }

  /** Page `index`, under the number `number`. */
  function numbered(index: number, number: number): Source {
    return { number, ...page(index) };
  }

  /**
   * A step of the model: a chunk, an error thrown, `search` adding pages to the reply's sources as
   * a tool does while it runs, or `hang` waiting for the call to be aborted.
   */
  type Step = LlmChunk | Error | { search: number[] } | 'hang';

  function searchingLlm(steps: Step[]) {
    const calls: Parameters<LlmClient['streamChat']>[0][] = [];
    const llm: LlmClient = {
      async *streamChat(input) {
        calls.push(input);
        for (const step of steps) {
          await Promise.resolve();
          if (step instanceof Error) throw step;
          if (step === 'hang') {
            await new Promise<void>((resolve) => {
              input.signal.addEventListener('abort', () => {
                resolve();
              });
            });
            throw new LlmError('aborted');
          }
          if ('search' in step) {
            for (const index of step.search) input.tools?.sources.addSearchResult(page(index));
          } else {
            yield step;
          }
        }
      },
      complete: () => Promise.resolve(''),
    };
    return { llm, calls };
  }

  /** One tool call that finds the pages `indexes`. */
  function search(toolCallId: string, ...indexes: number[]): Step[] {
    return [
      { type: 'tool-start', toolCallId, tool: 'web_search', label: SEARCHING },
      { search: indexes },
      { type: 'tool-result', toolCallId, tool: 'web_search', label: SEARCHED, state: 'done' },
    ];
  }

  it('sends every source after the tool result, whenever the list grows', async () => {
    const { llm } = searchingLlm([
      ...search(CALL_A, 1, 2),
      // Pages already numbered: the list does not grow, nothing is sent.
      ...search(CALL_B, 2, 1),
      ...search(CALL_C, 3),
      text('Doux [1].'),
    ]);
    const t = await setup(llm);
    await streamAssistantReply(t.context);

    expect(t.events.map((event) => event.type)).toEqual([
      'start',
      'tool-start',
      'tool-result',
      'sources',
      'tool-start',
      'tool-result',
      'tool-start',
      'tool-result',
      'sources',
      'delta',
      'done',
    ]);
    const sent = t.events.filter((event) => event.type === 'sources');
    expect(sent).toEqual([
      { type: 'sources', sources: [numbered(1, 1), numbered(2, 2)] },
      { type: 'sources', sources: [numbered(1, 1), numbered(2, 2), numbered(3, 3)] },
    ]);
    // Every event sent goes through the shared schema, as the app reads it.
    for (const event of sent) expect(() => encodeStreamEvent(event)).not.toThrow();
  });

  it('streams the text as written, then saves it with the numbers shown and the cited sources only', async () => {
    const { llm } = searchingLlm([
      ...search(CALL_A, 1, 2, 3),
      text('Doux [3], '),
      text('venteux [1] et [9].'),
    ]);
    const t = await setup(llm);
    await streamAssistantReply(t.context);

    expect(t.events.filter((event) => event.type === 'delta')).toEqual([
      { type: 'delta', text: 'Doux [3], ' },
      { type: 'delta', text: 'venteux [1] et [9].' },
    ]);
    expect(t.reply()).toEqual({
      ...t.assistant,
      content: 'Doux [1], venteux [2] et \\[9].',
      status: 'complete',
      activity: [{ tool: 'web_search', label: SEARCHED, state: 'done' }],
      sources: [numbered(3, 1), numbered(1, 2)],
    });
  });

  it('saves no sources for a reply that cites none, even after a search', async () => {
    const t = await setup(searchingLlm([...search(CALL_A, 1), text('Il fera doux.')]).llm);
    await streamAssistantReply(t.context);

    expect(t.reply()).toMatchObject({ content: 'Il fera doux.', status: 'complete' });
    expect(t.reply()).not.toHaveProperty('sources');
  });

  it('keeps the cited sources of a reply the owner stops', async () => {
    const { llm } = searchingLlm([...search(CALL_A, 1, 2), text('Doux [2]'), 'hang']);
    const t = await setup(llm);
    const finished = streamAssistantReply(t.context);
    await vi.waitFor(() => {
      expect(t.events.at(-1)).toEqual({ type: 'delta', text: 'Doux [2]' });
    });
    t.userStops();
    await finished;

    expect(t.reply()).toMatchObject({
      content: 'Doux [1]',
      status: 'interrupted',
      sources: [numbered(2, 1)],
    });
  });

  it('keeps the cited sources of a reply cut by a model error', async () => {
    const { llm } = searchingLlm([
      ...search(CALL_A, 1, 2),
      text('Doux [2]'),
      new LlmError('http', 500),
    ]);
    const t = await setup(llm);
    await streamAssistantReply(t.context);

    expect(t.events.at(-1)).toEqual(INTERRUPTED);
    expect(t.reply()).toMatchObject({
      content: 'Doux [1]',
      status: 'interrupted',
      sources: [numbered(2, 1)],
    });
  });

  it('keeps the cited sources of a reply that fails unexpectedly', async () => {
    const { llm } = searchingLlm([...search(CALL_A, 1), text('Doux [1]'), new Error('bug')]);
    const t = await setup(llm);
    await streamAssistantReply(t.context);

    expect(t.events.at(-1)).toEqual(INTERNAL_ERROR);
    expect(t.reply()).toMatchObject({
      content: 'Doux [1]',
      status: 'error',
      sources: [numbered(1, 1)],
    });
  });

  it('saves no sources for a reply that fails before any text', async () => {
    const t = await setup(searchingLlm([...search(CALL_A, 1), new LlmError('http', 500)]).llm);
    await streamAssistantReply(t.context);

    expect(t.reply()).toMatchObject({ content: '', status: 'error' });
    expect(t.reply()).not.toHaveProperty('sources');
  });

  describe('when it regenerates a previous reply', () => {
    const PREVIOUS_SOURCES = [{ number: 1, ...page(8) }];
    const PREVIOUS: PreviousReply = { content: 'Il fera [1]', status: 'interrupted' };

    async function setupRetry(steps: Step[]) {
      const t = await setup(searchingLlm(steps).llm);
      t.db.messages.update(t.assistant.id, { ...PREVIOUS, sources: PREVIOUS_SOURCES });
      return { ...t, context: { ...t.context, previous: PREVIOUS } };
    }

    it('replaces the previous sources with those the new reply cites', async () => {
      const t = await setupRetry([...search(CALL_A, 1, 2), text('Doux [2].')]);
      await streamAssistantReply(t.context);

      expect(t.reply()).toMatchObject({ content: 'Doux [1].', sources: [numbered(2, 1)] });
    });

    it('removes the previous sources when the new reply cites none', async () => {
      const t = await setupRetry([text('Doux.')]);
      await streamAssistantReply(t.context);

      expect(t.reply()).toMatchObject({ content: 'Doux.', status: 'complete' });
      expect(t.reply()).not.toHaveProperty('sources');
    });

    it('keeps the previous text and sources when the new reply ends without text', async () => {
      const t = await setupRetry([...search(CALL_A, 1), new LlmError('http', 500)]);
      await streamAssistantReply(t.context);

      expect(t.reply()).toMatchObject({ ...PREVIOUS, sources: PREVIOUS_SOURCES });
    });
  });

  it('gives the next reply the sources of this one, under the numbers shown', async () => {
    const { llm, calls } = searchingLlm([
      ...search(CALL_A, 1, 2, 3),
      text('Doux [3], venteux [1].'),
    ]);
    const t = await setup(llm);
    await streamAssistantReply(t.context);
    const question = t.db.messages.append({
      conversationId: t.conversation.id,
      role: 'user',
      content: 'Ouvre la source 2.',
      status: 'complete',
    });
    const next = t.db.messages.append({
      conversationId: t.conversation.id,
      role: 'assistant',
      content: '',
      status: 'interrupted',
    });
    await streamAssistantReply({
      ...t.context,
      controller: lock(t.activeReplies, t.conversation.id),
      stream: fakeStream().stream,
      userMessageId: question.id,
      assistantMessageId: next.id,
    });

    const history = calls[1]?.messages ?? [];
    expect(history.map(({ role }) => role)).toEqual(['user', 'assistant', 'user']);
    const previous = history[1]?.role === 'assistant' ? history[1].content : '';
    expect(previous.startsWith('Doux [1], venteux [2].')).toBe(true);
    // Source 2 as the owner sees it is page 1, under number 2 in the history too.
    expect(previous).toContain(`{"number":2,"url":"${page(1).url}"`);
    expect(previous).toContain(`{"number":1,"url":"${page(3).url}"`);
    expect(previous).not.toContain(page(2).url);
  });
});

type Setup = Awaited<ReturnType<typeof setup>>;
