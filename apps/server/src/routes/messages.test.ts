import fs from 'node:fs';
import { ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  apiErrorSchema,
  APP_VERSION_HEADER,
  DEFAULT_PERSONALITY,
  MAX_CLIENT_INFO_LENGTH,
  PLATFORM_HEADER,
  encodeStreamEvent,
  messageListResponseSchema,
  type Message,
  type StreamEvent,
} from '@murphy/shared';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  buildTestApp,
  migrationsFolder,
  readRawSse,
  readSse,
  sseEvents,
  startTestServer,
  TEST_TOKEN,
  type TestServer,
} from '../../test/helpers.js';
import { FAKE_GOOGLE_CLIENT_ID, FAKE_GOOGLE_CLIENT_SECRET } from '../../test/fakeGoogle.js';
import type { FakeLlm } from '../../test/fakeLlm.js';
import { fakePage, fakePageReader } from '../../test/fakePageReader.js';
import { FAKE_SEARCH_RESULTS, fakeSearxng } from '../../test/fakeSearxng.js';
import { SearchError, type SearchService } from '../tools/searxng.js';
import { readableSite } from '../web/site.js';
import { manualTimers, recordingTimers, type RecordingTimers } from '../../test/timers.js';
import Fastify from 'fastify';
import { registerCore } from '../core.js';
import { createDb } from '../db/client.js';
import { LlmError, type LlmClient } from '../llm/client.js';
import { localDateTime, serverTimeZone } from '../tools/date.js';
import {
  CALCULATE_INSTRUCTIONS,
  CONVERSATION_SEARCH_AFTER_WEB_INSTRUCTIONS,
  CONVERSATION_SEARCH_INSTRUCTIONS,
  LISTS_INSTRUCTIONS,
  REMINDERS_INSTRUCTIONS,
  TRAINING_READ_INSTRUCTIONS,
  MEMORY_INSTRUCTIONS,
  memoryCardSection,
  CALENDAR_INSTRUCTIONS,
  CALENDAR_UNAVAILABLE,
  GMAIL_UNAVAILABLE,
  REPORT_ISSUE_UNAVAILABLE,
  WEB_SEARCH_INSTRUCTIONS,
  TODAY_HEADING,
} from '../llm/chatInstructions.js';
import { fallbackTitle } from '../llm/title.js';
import type { CalendarClient } from '../google/calendar.js';
import { createCalendarEventsTool } from '../tools/calendarEvents.js';
import { ActionWatchers } from '../actions/watchers.js';
import { ActiveReplies, TitleGenerations } from '../stream/reply.js';
import { messageRoutes } from './messages.js';

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';
/** The memory rules and an empty card: what follows the personality before any fact is known. */
const EMPTY_MEMORY = `${MEMORY_INSTRUCTIONS}\n\n${memoryCardSection([])}`;
const INVALID_MESSAGE = 'Le message doit contenir entre 1 et 20000 caractères.';
const QUESTION = 'Quelle heure est-il ?';
const JSON_TYPE = 'application/json; charset=utf-8';

/** Test ids in order: `00000000-0000-4000-8000-000000000001`, then 2, 3… */
function testId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

/** Sequential ids; the calls listed in `repeatAt` reuse the previous id, so their insert fails. */
function sequentialIds(repeatAt: number[] = []) {
  let calls = 0;
  let last = 0;
  return () => {
    calls += 1;
    if (!repeatAt.includes(calls)) last += 1;
    return testId(last);
  };
}

function post(server: TestServer, conversationId: string, init: RequestInit = {}) {
  return fetch(`${server.url}/conversations/${conversationId}/messages`, {
    method: 'POST',
    headers: { ...server.authHeaders, 'content-type': 'application/json' },
    ...init,
  });
}

function send(server: TestServer, conversationId: string, content: string, signal?: AbortSignal) {
  return post(server, conversationId, {
    body: JSON.stringify({ content }),
    ...(signal === undefined ? {} : { signal }),
  });
}

async function expectError(
  response: Response,
  status: number,
  code: string,
  message: string,
): Promise<void> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe(JSON_TYPE);
  expect(apiErrorSchema.parse(await response.json()).error).toEqual({ code, message });
}

/** The reply completed: `done` came, followed by `title` when it named the conversation. */
function expectCompleted(events: StreamEvent[]): void {
  const types = events.map((event) => event.type);
  expect(types).toContain('done');
  expect(types).not.toContain('error');
}

/** The messages of a conversation, as the app reads them back. */
async function getMessages(server: TestServer, conversationId: string): Promise<Message[]> {
  const response = await fetch(`${server.url}/conversations/${conversationId}/messages`, {
    headers: server.authHeaders,
  });
  expect(response.status).toBe(200);
  return messageListResponseSchema.parse(await response.json()).messages;
}

/** The owner stops the reply of the conversation (#526). */
async function stop(server: TestServer, conversationId: string): Promise<void> {
  const response = await fetch(`${server.url}/conversations/${conversationId}/stop`, {
    method: 'POST',
    headers: server.authHeaders,
  });
  expect(response.status).toBe(204);
}

function deltaText(events: StreamEvent[]): string {
  return events.map((event) => (event.type === 'delta' ? event.text : '')).join('');
}

interface LogEntry {
  level: number;
  msg?: string;
  [field: string]: unknown;
}

const STREAM_END_MESSAGES = new Set(['reply stream ended', 'reply stream failed']);

/** Captures the app's log; `streamEnds` are the lines written when a stream finishes, well or not. */
function captureLogs() {
  const lines: string[] = [];
  const entries = () => lines.map((line) => JSON.parse(line) as LogEntry);
  return {
    lines,
    overrides: {
      logLevel: 'info',
      loggerStream: { write: (line: string) => void lines.push(line) },
    } as const,
    entries,
    errors: () => entries().filter((entry) => entry.level >= 50),
    streamEnds: () => entries().filter((entry) => STREAM_END_MESSAGES.has(entry.msg ?? '')),
  };
}

const LLM_ERROR: StreamEvent = {
  type: 'error',
  code: 'llm_error',
  message: 'Murphy a rencontré un problème. Réessaie.',
};
const LLM_TIMEOUT: StreamEvent = {
  type: 'error',
  code: 'llm_timeout',
  message: 'Murphy ne répond pas. Réessaie.',
};
const INTERRUPTED: StreamEvent = {
  type: 'error',
  code: 'interrupted',
  message: 'La réponse a été interrompue.',
};
/** Short enough for a test, long enough for a fake model that answers at once. */
const IDLE_TIMEOUT_MS = 100;

/**
 * The server with real timers it records and its log captured. `ended(n)` waits
 * for the n-th stream to log its end, the very last thing a reply does.
 */
async function startRecordedServer(overrides: Parameters<typeof startTestServer>[0] = {}) {
  const logs = captureLogs();
  const timers = recordingTimers();
  const server = await startTestServer({ ...logs.overrides, timers, ...overrides });
  const ended = async (count = 1) => {
    await vi.waitFor(() => {
      expect(logs.streamEnds()).toHaveLength(count);
    });
    return logs.streamEnds()[count - 1];
  };
  return { server, logs, timers, ended };
}

/** Every timer the replies started, idle timeout and pings, has been cleared. */
function expectNoTimerLeft(timers: RecordingTimers): void {
  expect(timers.created()).toBeGreaterThanOrEqual(2);
  expect(timers.uncleared()).toBe(0);
}

/** Writes the personality through the API, as the app does. */
async function putPersonality(server: TestServer, text: string): Promise<Response> {
  return fetch(`${server.url}/personality`, {
    method: 'PUT',
    headers: { ...server.authHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
}

/** A system message without the date of the day (#516), which moves with the clock. */
function untimed<T>(message: T): T {
  const content = (message as { content?: unknown } | undefined)?.content;
  if (typeof content !== 'string') return message;
  const blocks = content.split('\n\n').filter((block) => !block.startsWith(TODAY_HEADING));
  return { ...message, content: blocks.join('\n\n') };
}

describe('POST /conversations/:id/messages', () => {
  it('answers 200 as an SSE stream while the model has sent nothing', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream({ kind: 'hang' });
    const { id } = server.db.conversations.create();

    const response = await send(server, id, QUESTION);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect((await sseEvents(response).next()).value).toMatchObject({ type: 'start' });

    await vi.waitFor(() => {
      expect(server.fake.requests).toHaveLength(1);
    });
    expect(server.fake.requests[0]?.aborted).toBe(false);
    expect(server.db.messages.list(id)).toMatchObject([
      { role: 'user', content: QUESTION, status: 'complete' },
      { role: 'assistant', content: '', status: 'interrupted' },
    ]);
  });

  it('streams start, the deltas, then done, and the deltas make the full text', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Il est ', 'midi', '.'] });
    const { id } = server.db.conversations.create();

    const events = await readSse(await send(server, id, QUESTION));
    expect(events.map((event) => event.type)).toEqual([
      'start',
      'delta',
      'delta',
      'delta',
      'done',
      'title',
    ]);
    expect(deltaText(events)).toBe('Il est midi.');
  });

  it('identifies the saved user and assistant messages in start and done', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Midi.'] });
    const { id } = server.db.conversations.create();

    const events = await readSse(await send(server, id, `  ${QUESTION}  `));
    const [user, assistant] = server.db.messages.list(id);
    expect(server.db.messages.list(id)).toHaveLength(2);
    expect(user).toMatchObject({ role: 'user', content: QUESTION, status: 'complete' });
    expect(assistant).toMatchObject({ role: 'assistant', content: 'Midi.', status: 'complete' });
    expect(events[0]).toEqual({
      type: 'start',
      userMessageId: user?.id,
      assistantMessageId: assistant?.id,
    });
    expect(events).toContainEqual({ type: 'done', messageId: assistant?.id });
  });

  it('writes each event as an SSE block', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Il est ', 'midi.'] });
    server.fake.enqueueJson({ kind: 'json', content: 'Heure actuelle' });
    const { id } = server.db.conversations.create();

    const raw = await readRawSse(await send(server, id, QUESTION));
    const [user, assistant] = server.db.messages.list(id) as [Message, Message];
    const expected: StreamEvent[] = [
      { type: 'start', userMessageId: user.id, assistantMessageId: assistant.id },
      { type: 'delta', text: 'Il est ' },
      { type: 'delta', text: 'midi.' },
      { type: 'done', messageId: assistant.id },
      { type: 'title', title: 'Heure actuelle' },
    ];
    expect(raw).toBe(expected.map(encodeStreamEvent).join(''));
  });

  it('keeps the assistant row interrupted during the stream, complete afterwards', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Il est ', 'midi.'] });
    const { id } = server.db.conversations.create();
    // The state of the conversation at the last moment of the stream: just before the final update.
    let during: Message[] | undefined;
    const update = server.db.messages.update.bind(server.db.messages);
    vi.spyOn(server.db.messages, 'update').mockImplementation((messageId, patch) => {
      during ??= server.db.messages.list(id);
      return update(messageId, patch);
    });

    const events = await readSse(await send(server, id, QUESTION));
    expectCompleted(events);
    expect(during).toMatchObject([
      { role: 'user', content: QUESTION, status: 'complete' },
      { role: 'assistant', content: '', status: 'interrupted' },
    ]);
    expect(server.db.messages.list(id)[1]).toMatchObject({
      id: during?.[1]?.id,
      content: 'Il est midi.',
      status: 'complete',
    });
  });

  it('sends the whole history on the second exchange, without the empty reply', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream(
      { kind: 'stream', chunks: ['Midi.'] },
      { kind: 'stream', chunks: ['Oui.'] },
    );
    const { id } = server.db.conversations.create();

    await readSse(await send(server, id, QUESTION));
    const second = await readSse(await send(server, id, 'Tu es sûr ?'));
    expect(deltaText(second)).toBe('Oui.');

    // The title request of the first exchange is not a reply request.
    const replies = server.fake.requests.filter((request) => request.stream);
    expect(replies).toHaveLength(2);
    const sent = (request: number) =>
      (replies[request]?.body as { messages: { role: string }[] }).messages.filter(
        (message) => message.role !== 'system',
      );
    expect(sent(0)).toEqual([{ role: 'user', content: QUESTION }]);
    expect(sent(1)).toEqual([
      { role: 'user', content: QUESTION },
      { role: 'assistant', content: 'Midi.' },
      { role: 'user', content: 'Tu es sûr ?' },
    ]);
  });

  it('accepts a message of exactly 20000 characters', async () => {
    const server = await startTestServer();
    const { id } = server.db.conversations.create();
    const events = await readSse(await send(server, id, 'a'.repeat(20_000)));
    expectCompleted(events);
  });

  it.each([
    { name: 'no body', body: undefined },
    { name: 'no content', body: '{}' },
    { name: 'an empty content', body: JSON.stringify({ content: '' }) },
    { name: 'a blank content', body: JSON.stringify({ content: ' \n\t ' }) },
    { name: 'a content that is not text', body: JSON.stringify({ content: 42 }) },
    {
      name: 'a content of 20001 characters',
      body: JSON.stringify({ content: 'a'.repeat(20_001) }),
    },
    { name: 'a body that is not an object', body: '"Bonjour"' },
  ])(
    'answers 400 in JSON to $name, saves nothing and does not call the model',
    async ({ body }) => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();

      const response = await post(server, id, body === undefined ? {} : { body });
      await expectError(response, 400, 'invalid_request', INVALID_MESSAGE);
      expect(server.db.messages.list(id)).toEqual([]);
      expect(server.fake.requests).toEqual([]);
    },
  );

  it('answers 400 to an invalid conversation id, before looking at the body', async () => {
    const server = await startTestServer();
    const response = await post(server, 'not-an-id', { body: '{}' });
    await expectError(response, 400, 'invalid_request', 'Identifiant de conversation invalide.');
  });

  it('answers 404 in JSON to an unknown conversation', async () => {
    const server = await startTestServer();
    const response = await send(server, UNKNOWN_ID, QUESTION);
    await expectError(response, 404, 'not_found', 'Conversation introuvable.');
    expect(server.fake.requests).toEqual([]);
  });

  it('checks the body before the conversation', async () => {
    const server = await startTestServer();
    const response = await post(server, UNKNOWN_ID, { body: '{}' });
    await expectError(response, 400, 'invalid_request', INVALID_MESSAGE);
  });

  it('answers 401 without the access code', async () => {
    const server = await startTestServer();
    const { id } = server.db.conversations.create();
    const response = await post(server, id, {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: QUESTION }),
    });
    await expectError(response, 401, 'unauthorized', "Code d'accès incorrect.");
    expect(server.db.messages.list(id)).toEqual([]);
    expect(server.fake.requests).toEqual([]);
  });

  it('refuses a second message during a reply (409), then accepts one again', async () => {
    const logs = captureLogs();
    const server = await startTestServer(logs.overrides);
    server.fake.enqueueStream(
      { kind: 'stall', chunks: ['Il est '] },
      { kind: 'stream', chunks: ['Midi.'] },
      { kind: 'stream', chunks: ['Oui.'] },
    );
    const { id } = server.db.conversations.create();
    const other = server.db.conversations.create();
    const client = new AbortController();
    const first = await send(server, id, QUESTION, client.signal);
    await sseEvents(first).next();

    await expectError(
      await send(server, id, 'Et maintenant ?'),
      409,
      'conflict',
      'Une réponse est déjà en cours.',
    );
    expect(server.db.messages.list(id)).toHaveLength(2);
    // An invalid message is still a 400, and another conversation is not locked.
    await expectError(
      await post(server, id, { body: '{}' }),
      400,
      'invalid_request',
      INVALID_MESSAGE,
    );
    expect(deltaText(await readSse(await send(server, other.id, QUESTION)))).toBe('Midi.');

    await stop(server, id);
    await vi.waitFor(() => {
      expect(logs.streamEnds().filter((entry) => entry['conversationId'] === id)).toHaveLength(1);
    });
    const third = await readSse(await send(server, id, 'Et maintenant ?'));
    expectCompleted(third);
    expect(deltaText(third)).toBe('Oui.');
  });

  it('aborts the model call and keeps the text received when the owner stops it', async () => {
    const { server, logs, timers, ended } = await startRecordedServer();
    server.fake.enqueueStream(
      { kind: 'stall', chunks: ['Il est '] },
      { kind: 'stream', chunks: ['Midi.'] },
    );
    const { id } = server.db.conversations.create();
    const client = new AbortController();
    const events = sseEvents(await send(server, id, QUESTION, client.signal));
    await events.next();
    expect((await events.next()).value).toEqual({ type: 'delta', text: 'Il est ' });

    await stop(server, id);
    await vi.waitFor(() => {
      expect(server.fake.requests[0]?.aborted).toBe(true);
    });
    expect(await ended()).toMatchObject({ conversationId: id, outcome: 'stopped' });
    expect(server.db.messages.list(id)[1]).toMatchObject({
      content: 'Il est ',
      status: 'interrupted',
    });
    expect(logs.errors()).toEqual([]);
    expectNoTimerLeft(timers);

    const again = await readSse(await send(server, id, 'Et maintenant ?'));
    expect(deltaText(again)).toBe('Midi.');
  });

  describe('when the client leaves (#526)', () => {
    it('lets the reply go on to its end, shown as under way while it runs', async () => {
      const { server, ended } = await startRecordedServer();
      server.fake.enqueueStream({
        kind: 'stream',
        chunks: ['Il est ', 'midi.'],
        chunkDelayMs: 500,
      });
      const { id } = server.db.conversations.create();
      const client = new AbortController();
      const events = sseEvents(await send(server, id, QUESTION, client.signal));
      await events.next();
      expect((await events.next()).value).toEqual({ type: 'delta', text: 'Il est ' });

      client.abort();
      expect((await getMessages(server, id)).at(-1)).toMatchObject({
        role: 'assistant',
        replying: true,
      });
      expect(await ended()).toMatchObject({ conversationId: id, outcome: 'complete' });
      const after = await getMessages(server, id);
      expect(after.map(({ role }) => role)).toEqual(['user', 'assistant']);
      expect(after.at(-1)).toMatchObject({ content: 'Il est midi.', status: 'complete' });
      expect(after.at(-1)).not.toHaveProperty('replying');
    });

    it('answers a stop without any reply under way with a 204, and an unknown conversation with a 404', async () => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();
      await stop(server, id);
      const unknown = await fetch(`${server.url}/conversations/${UNKNOWN_ID}/stop`, {
        method: 'POST',
        headers: server.authHeaders,
      });
      expect(unknown.status).toBe(404);
    });
  });

  it('completes a stream without leaving any timer behind', async () => {
    const { server, timers, ended } = await startRecordedServer();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Midi.'] });
    const { id } = server.db.conversations.create();

    expectCompleted(await readSse(await send(server, id, QUESTION)));
    expect(await ended()).toMatchObject({ outcome: 'complete' });
    expectNoTimerLeft(timers);
  });

  it('reports a model error as llm_error, saves the reply as an error and frees the conversation', async () => {
    const { server, timers, ended } = await startRecordedServer();
    server.fake.enqueueStream(
      { kind: 'error', status: 500 },
      { kind: 'stream', chunks: ['Midi.'] },
    );
    const { id } = server.db.conversations.create();

    const events = await readSse(await send(server, id, QUESTION));
    expect(events.map((event) => event.type)).toEqual(['start', 'error']);
    expect(events[1]).toEqual(LLM_ERROR);
    expect(server.db.messages.list(id)).toMatchObject([
      { role: 'user', content: QUESTION, status: 'complete' },
      { role: 'assistant', content: '', status: 'error' },
    ]);
    expect(await ended()).toMatchObject({ outcome: 'error:llm_error' });
    expectNoTimerLeft(timers);

    const again = await readSse(await send(server, id, QUESTION));
    expectCompleted(again);
  });

  it('reports a stream without text as llm_error', async () => {
    const { server, timers, ended } = await startRecordedServer();
    server.fake.enqueueStream({ kind: 'stream', chunks: [] });
    const { id } = server.db.conversations.create();

    const events = await readSse(await send(server, id, QUESTION));
    expect(events.slice(1)).toEqual([LLM_ERROR]);
    expect(server.db.messages.list(id)[1]).toMatchObject({ content: '', status: 'error' });
    await ended();
    expectNoTimerLeft(timers);
  });

  it('gives up on a silent model after the idle timeout: llm_timeout', async () => {
    const { server, timers, ended } = await startRecordedServer({
      env: { LLM_IDLE_TIMEOUT_MS: String(IDLE_TIMEOUT_MS) },
    });
    server.fake.enqueueStream({ kind: 'hang' });
    const { id } = server.db.conversations.create();

    const events = await readSse(await send(server, id, QUESTION));
    expect(events.slice(1)).toEqual([LLM_TIMEOUT]);
    expect(server.db.messages.list(id)[1]).toMatchObject({ content: '', status: 'error' });
    await vi.waitFor(() => {
      expect(server.fake.requests[0]?.aborted).toBe(true);
    });
    expect(await ended()).toMatchObject({ outcome: 'error:llm_timeout' });
    expectNoTimerLeft(timers);
  });

  it('keeps the text received when the model goes silent after it: interrupted', async () => {
    const { server, timers, ended } = await startRecordedServer({
      env: { LLM_IDLE_TIMEOUT_MS: String(IDLE_TIMEOUT_MS) },
    });
    server.fake.enqueueStream({ kind: 'stall', chunks: ['Il est ', 'mi'] });
    const { id } = server.db.conversations.create();

    const events = await readSse(await send(server, id, QUESTION));
    expect(events.slice(1)).toEqual([
      { type: 'delta', text: 'Il est ' },
      { type: 'delta', text: 'mi' },
      INTERRUPTED,
    ]);
    expect(server.db.messages.list(id)[1]).toMatchObject({
      content: 'Il est mi',
      status: 'interrupted',
    });
    await vi.waitFor(() => {
      expect(server.fake.requests[0]?.aborted).toBe(true);
    });
    expect(await ended()).toMatchObject({ outcome: 'error:interrupted' });
    expectNoTimerLeft(timers);
  });

  it('keeps the text received when the model connection is cut: interrupted', async () => {
    const { server, timers, ended } = await startRecordedServer();
    server.fake.enqueueStream({ kind: 'cut', chunks: ['Il est ', 'mi'] });
    const { id } = server.db.conversations.create();

    const events = await readSse(await send(server, id, QUESTION));
    expect(events.slice(1)).toEqual([
      { type: 'delta', text: 'Il est ' },
      { type: 'delta', text: 'mi' },
      INTERRUPTED,
    ]);
    expect(server.db.messages.list(id)[1]).toMatchObject({
      content: 'Il est mi',
      status: 'interrupted',
    });
    await ended();
    expectNoTimerLeft(timers);
  });

  it('completes a reasoning reply longer than the idle timeout when each chunk comes in time', async () => {
    const idleTimeoutMs = 300;
    const { server, timers, ended } = await startRecordedServer({
      env: { LLM_IDLE_TIMEOUT_MS: String(idleTimeoutMs) },
    });
    // 20 gaps of 20 ms: 400 ms in all, but never more than a fifteenth of the timeout at once.
    server.fake.enqueueStream({
      kind: 'reasoning',
      reasoning: Array.from({ length: 20 }, () => 'Je réfléchis. '),
      chunks: ['Midi.'],
      chunkDelayMs: 20,
    });
    const { id } = server.db.conversations.create();

    const startedAt = performance.now();
    const events = await readSse(await send(server, id, QUESTION));
    expect(performance.now() - startedAt).toBeGreaterThan(idleTimeoutMs);
    expect(events.map((event) => event.type)).toEqual(['start', 'delta', 'done', 'title']);
    expect(server.db.messages.list(id)[1]).toMatchObject({ content: 'Midi.', status: 'complete' });
    await ended();
    expectNoTimerLeft(timers);
  });

  it('pings while the stream waits for the model', async () => {
    const { server, timers, ended } = await startRecordedServer({
      options: { pingIntervalMs: 20 },
    });
    server.fake.enqueueStream({ kind: 'hang' });
    const { id } = server.db.conversations.create();
    const client = new AbortController();
    const response = await send(server, id, QUESTION, client.signal);
    if (response.body === null) throw new Error('The response has no body.');

    let raw = '';
    const decoder = new TextDecoder();
    const reading = (async () => {
      for await (const chunk of response.body as ReadableStream<Uint8Array>) {
        raw += decoder.decode(chunk, { stream: true });
      }
    })();
    await vi.waitFor(() => {
      expect(raw).toContain(': ping\n\n');
    });
    // Still waiting: the pings came before any other event than start.
    expect(raw).not.toContain('event: delta');
    expect(raw).not.toContain('event: error');

    await stop(server, id);
    await reading;
    expect(await ended()).toMatchObject({ outcome: 'stopped' });
    expectNoTimerLeft(timers);
  });

  it('reports an unexpected error as internal, closes the stream and frees the conversation', async () => {
    const { server, timers, ended } = await startRecordedServer();
    server.fake.enqueueStream(
      { kind: 'stream', chunks: ['Midi.'] },
      { kind: 'stream', chunks: ['Oui.'] },
    );
    const { id } = server.db.conversations.create();
    vi.spyOn(server.db.messages, 'update').mockImplementationOnce(() => {
      throw new Error('disk full');
    });

    const events = await readSse(await send(server, id, QUESTION));
    expect(events.slice(1)).toEqual([
      { type: 'delta', text: 'Midi.' },
      { type: 'error', code: 'internal', message: 'Erreur interne du serveur.' },
    ]);
    expect(server.db.messages.list(id)[1]).toMatchObject({ content: 'Midi.', status: 'error' });
    expect(await ended()).toMatchObject({ outcome: 'error:internal' });
    expectNoTimerLeft(timers);

    const again = await readSse(await send(server, id, 'Et maintenant ?'));
    expect(deltaText(again)).toBe('Oui.');
  });

  it('answers 500 in JSON and frees the conversation when the message cannot be saved', async () => {
    const server = await startTestServer();
    const { id } = server.db.conversations.create();
    vi.spyOn(server.db.messages, 'append').mockImplementationOnce(() => {
      throw new Error('disk full');
    });

    const failed = await send(server, id, QUESTION);
    await expectError(failed, 500, 'internal', 'Erreur interne du serveur.');
    expect(server.fake.requests).toEqual([]);

    const again = await readSse(await send(server, id, QUESTION));
    expectCompleted(again);
  });

  it('saves neither message when the reply row cannot be created, and frees the conversation', async () => {
    // Ids: the conversation, the user message, then the reply row reuses the user message id.
    const server = await startTestServer({ dbOptions: { newId: sequentialIds([3]) } });
    const { id } = server.db.conversations.create();

    const failed = await send(server, id, QUESTION);
    await expectError(failed, 500, 'internal', 'Erreur interne du serveur.');
    expect(server.db.messages.list(id)).toEqual([]);
    expect(server.fake.requests).toEqual([]);

    const again = await readSse(await send(server, id, QUESTION));
    expectCompleted(again);
    expect(server.db.messages.list(id)).toHaveLength(2);
  });

  it('closes the connection and frees the conversation when the headers cannot be sent', async () => {
    const server = await startTestServer();
    const { id } = server.db.conversations.create();
    // The first flush is the stream's: the model is called only after it.
    vi.spyOn(ServerResponse.prototype, 'flushHeaders').mockImplementationOnce(() => {
      throw new Error('flush failed');
    });

    await expect(send(server, id, QUESTION)).rejects.toThrow();
    expect(server.fake.requests).toEqual([]);
    // The state a server stopped mid-reply leaves: a retry can pick it up.
    expect(server.db.messages.list(id)).toMatchObject([
      { role: 'user', content: QUESTION, status: 'complete' },
      { role: 'assistant', content: '', status: 'interrupted' },
    ]);

    const again = await readSse(await send(server, id, QUESTION));
    expectCompleted(again);
  });

  it('does not lock a conversation that did not exist yet', async () => {
    const server = await startTestServer({ dbOptions: { newId: sequentialIds() } });
    await expectError(
      await send(server, testId(1), QUESTION),
      404,
      'not_found',
      'Conversation introuvable.',
    );
    const { id } = server.db.conversations.create();
    expect(id).toBe(testId(1));

    const response = await send(server, id, QUESTION);
    expect(response.status).toBe(200);
    expectCompleted(await readSse(response));
  });

  it('aborts the reply when its conversation is deleted, without logging an error', async () => {
    const { server, logs, timers } = await startRecordedServer();
    server.fake.enqueueStream({ kind: 'stall', chunks: ['Il est '] });
    const { id } = server.db.conversations.create();
    const events = sseEvents(await send(server, id, QUESTION));
    await events.next();
    expect((await events.next()).value).toEqual({ type: 'delta', text: 'Il est ' });

    const deleted = await fetch(`${server.url}/conversations/${id}`, {
      method: 'DELETE',
      headers: server.authHeaders,
    });
    expect(deleted.status).toBe(204);
    await vi.waitFor(() => {
      expect(server.fake.requests[0]?.aborted).toBe(true);
    });
    // The stream ends cleanly, without another event.
    expect((await events.next()).done).toBe(true);
    await vi.waitFor(() => {
      expect(logs.streamEnds()).toHaveLength(1);
    });
    expect(logs.streamEnds()[0]).toMatchObject({ conversationId: id, outcome: 'interrupted' });
    expect(logs.errors()).toEqual([]);
    expect(server.db.conversations.get(id)).toBeUndefined();
    expect(server.db.messages.list(id)).toEqual([]);
    expectNoTimerLeft(timers);
  });

  it('closes quickly during a pending stream and aborts the model call', async () => {
    const { server, timers, ended } = await startRecordedServer();
    server.fake.enqueueStream({ kind: 'hang' });
    const { id } = server.db.conversations.create();
    await sseEvents(await send(server, id, QUESTION)).next();
    await vi.waitFor(() => {
      expect(server.fake.requests).toHaveLength(1);
    });

    const startedAt = performance.now();
    await server.app.close();
    expect(performance.now() - startedAt).toBeLessThan(2_000);
    await vi.waitFor(() => {
      expect(server.fake.requests[0]?.aborted).toBe(true);
    });
    expect(await ended()).toMatchObject({ outcome: 'interrupted' });
    expectNoTimerLeft(timers);
  });

  it('moves the conversation forward in time', async () => {
    let clock = 1_000;
    const server = await startTestServer({ dbOptions: { now: () => clock } });
    const { id } = server.db.conversations.create();
    clock = 2_000;
    const newer = server.db.conversations.create();

    clock = 3_000;
    await readSse(await send(server, id, QUESTION));
    expect(server.db.conversations.get(id)?.updatedAt).toBe(new Date(3_000).toISOString());
    expect(server.db.conversations.list().map((conversation) => conversation.id)).toEqual([
      id,
      newer.id,
    ]);
  });

  it('logs one line per stream, without the texts nor the access code', async () => {
    const logs = captureLogs();
    const server = await startTestServer(logs.overrides);
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Il est ', 'midi.'], chunkDelayMs: 5 });
    const { id } = server.db.conversations.create();

    await readSse(await send(server, id, QUESTION));
    await vi.waitFor(() => {
      expect(logs.streamEnds()).toHaveLength(1);
    });
    const [end] = logs.streamEnds();
    expect(end).toMatchObject({ level: 30, conversationId: id, outcome: 'complete' });
    expect(end?.['durationMs']).toBeTypeOf('number');
    expect(end?.['durationMs']).toBeGreaterThan(0);
    // Written by the request's logger: it carries the request id.
    const incoming = logs
      .entries()
      .find(
        (entry) =>
          entry.msg === 'incoming request' &&
          (entry['req'] as { method?: string } | undefined)?.method === 'POST',
      );
    expect(incoming?.['reqId']).toBeTypeOf('string');
    expect(end?.['reqId']).toBe(incoming?.['reqId']);
    const output = logs.lines.join('');
    expect(output).not.toContain('heure');
    expect(output).not.toContain('midi');
    expect(output).not.toContain(TEST_TOKEN);
  });
  it('sends the personality stored through the API as the system message', async () => {
    const server = await startTestServer();
    expect((await putPersonality(server, 'Tu es direct et efficace.')).status).toBe(200);
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Midi.'] });
    const { id } = server.db.conversations.create();

    const events = await readSse(await send(server, id, QUESTION));
    expect(events.at(-2)).toMatchObject({ type: 'done' });

    const [request] = server.fake.requests;
    const body = request?.body as { messages: { role: string; content: string }[] };
    expect(untimed(body.messages[0])).toEqual({
      role: 'system',
      content: `Tu es direct et efficace.\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${TRAINING_READ_INSTRUCTIONS}\n\n${EMPTY_MEMORY}\n\n${CONVERSATION_SEARCH_INSTRUCTIONS}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_UNAVAILABLE}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
    });
  });

  it('sends the owner to Réglages › Google in the instructions once the app can connect Google (#570)', async () => {
    const calendar: CalendarClient = {
      listCalendars: () => Promise.reject(new Error('unused')),
      listEvents: () => Promise.reject(new Error('unused')),
    };
    const server = await startTestServer({
      // Offered, so the rules of the agenda are those of the instructions, not the line saying
      // it is not wired.
      extraTools: [createCalendarEventsTool({ calendar })],
      env: {
        GOOGLE_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID,
        GOOGLE_CLIENT_SECRET: FAKE_GOOGLE_CLIENT_SECRET,
        GOOGLE_REDIRECT_URL: 'https://ton-pc.exemple.ts.net/google/callback',
      },
    });
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Midi.'] });
    const { id } = server.db.conversations.create();

    await readSse(await send(server, id, QUESTION));

    const [request] = server.fake.requests;
    const body = request?.body as { messages: { role: string; content: string }[] };
    const system = body.messages[0]?.content ?? '';
    expect(system).toContain(
      "propose de le reconnecter dans l'appli, dans Réglages › Google ; n'essaie pas de le réparer.",
    );
    expect(system).not.toContain(CALENDAR_INSTRUCTIONS);
    expect(system).not.toContain(GMAIL_UNAVAILABLE);
  });

  it('reads what the app says of itself in its two headers, ignoring an invalid value, on a retry too', async () => {
    const clients: unknown[] = [];
    const llm: LlmClient = {
      // eslint-disable-next-line require-yield
      async *streamChat({ tools }) {
        clients.push(tools?.actions.client);
        await Promise.resolve();
        throw new LlmError('empty');
      },
      complete: () => Promise.resolve(''),
    };
    const test = await buildTestApp({ llm });
    const { id } = test.db.conversations.create();
    const post = (url: string, headers: Record<string, string | string[]>) =>
      test.app.inject({
        method: 'POST',
        url,
        headers: { ...test.authHeaders, 'content-type': 'application/json', ...headers },
        payload: { content: QUESTION },
      });

    await post(`/conversations/${id}/messages`, {
      [APP_VERSION_HEADER]: ' 0.4.0 ',
      [PLATFORM_HEADER]: 'android 15',
    });
    await post(`/conversations/${id}/messages/retry`, {
      'x-murphy-app-version': '0.4.1',
      'x-murphy-platform': 'a'.repeat(MAX_CLIENT_INFO_LENGTH + 1),
    });
    await post(`/conversations/${id}/messages`, {});
    // Node joins a repeated header into one value (`0.4.0, 0.4.1`): ignored, as any invalid one.
    await post(`/conversations/${id}/messages`, {
      [APP_VERSION_HEADER]: ['0.4.0', '0.4.1'],
      [PLATFORM_HEADER]: 'android 15',
    });
    expect(clients).toEqual([
      { appVersion: '0.4.0', platform: 'android 15' },
      { appVersion: '0.4.1' },
      {},
      { platform: 'android 15' },
    ]);
  });

  it('sends the default personality when nothing is stored', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Midi.'] });
    const { id } = server.db.conversations.create();

    await readSse(await send(server, id, QUESTION));

    const body = server.fake.requests[0]?.body as { messages: { role: string }[] };
    expect(untimed(body.messages[0])).toEqual({
      role: 'system',
      content: `${DEFAULT_PERSONALITY}\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${TRAINING_READ_INSTRUCTIONS}\n\n${EMPTY_MEMORY}\n\n${CONVERSATION_SEARCH_INSTRUCTIONS}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_UNAVAILABLE}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
    });
  });

  it('lets a reply in progress finish with its own personality, then applies the change', async () => {
    const { server, ended } = await startRecordedServer({
      env: { LLM_IDLE_TIMEOUT_MS: String(IDLE_TIMEOUT_MS) },
    });
    server.fake.enqueueStream({ kind: 'hang' });
    const { id } = server.db.conversations.create();

    const inFlight = send(server, id, QUESTION);
    await vi.waitFor(() => {
      expect(server.fake.requests).toHaveLength(1);
    });
    const body = server.fake.requests[0]?.body as { messages: { role: string }[] };
    expect(untimed(body.messages[0])).toEqual({
      role: 'system',
      content: `${DEFAULT_PERSONALITY}\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${TRAINING_READ_INSTRUCTIONS}\n\n${EMPTY_MEMORY}\n\n${CONVERSATION_SEARCH_INSTRUCTIONS}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_UNAVAILABLE}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
    });

    // The change during the reply is accepted and does not abort it: the reply
    // still ends on its own idle timeout, not interrupted.
    expect((await putPersonality(server, 'Tu es direct et efficace.')).status).toBe(200);
    await readSse(await inFlight);
    expect(await ended()).toMatchObject({ outcome: 'error:llm_timeout' });

    server.fake.enqueueStream({ kind: 'stream', chunks: ['Midi.'] });
    const events = await readSse(await send(server, id, QUESTION));
    expect(events.map((event) => event.type)).toContain('done');

    const next = server.fake.requests[1]?.body as { messages: { role: string }[] };
    expect(untimed(next.messages[0])).toEqual({
      role: 'system',
      content: `Tu es direct et efficace.\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${TRAINING_READ_INSTRUCTIONS}\n\n${EMPTY_MEMORY}\n\n${CONVERSATION_SEARCH_INSTRUCTIONS}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_UNAVAILABLE}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
    });
  });
});

describe("Murphy's tools", () => {
  /** The body of the n-th streamed request to the model. */
  function streamedBody(server: TestServer, n: number) {
    const request = server.fake.requests.filter((candidate) => candidate.stream)[n];
    return request?.body as {
      tools?: { function: { name: string } }[];
      messages: { role: string; content: unknown }[];
    };
  }

  it('lets the model call a tool, sends it the result, and completes the reply', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ name: 'datetime', arguments: '{}' }] },
      { kind: 'stream', chunks: ['Il est ', 'midi.'] },
    );
    const { id } = server.db.conversations.create();

    const events = await readSse(await send(server, id, QUESTION));

    const types = events.filter((event) => event.type !== 'title').map((event) => event.type);
    expect(types).toEqual(['start', 'tool-start', 'tool-result', 'delta', 'delta', 'done']);
    const [toolStart, toolResult] = events.filter((event) => event.type.startsWith('tool-'));
    // The test server always draws the first wording of a tool.
    expect(toolStart).toEqual({
      type: 'tool-start',
      toolCallId: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
      tool: 'datetime',
      label: "jette un œil à l'horloge",
    });
    expect(toolResult).toEqual({
      type: 'tool-result',
      toolCallId: (toolStart as { toolCallId: string }).toolCallId,
      tool: 'datetime',
      label: "a jeté un œil à l'horloge",
      state: 'done',
    });
    const [question, answer] = server.db.messages.list(id);
    expect(answer).toMatchObject({
      content: 'Il est midi.',
      status: 'complete',
      activity: [{ tool: 'datetime', label: "a jeté un œil à l'horloge", state: 'done' }],
    });
    // Read back, the conversation shows what Murphy did: the bubbles come with the reply only.
    expect(await getMessages(server, id)).toEqual([question, answer]);
    expect(question).not.toHaveProperty('activity');
    expect(streamedBody(server, 0).tools?.map((tool) => tool.function.name)).toEqual([
      'datetime',
      'calculate',
      'search_conversations',
      'memory',
      'lists',
      'lists_delete',
      'reminders',
      'timers',
      // The others of the training wait for its reading (#524).
      'training_read',
    ]);
    const result = streamedBody(server, 1).messages.find((message) => message.role === 'tool');
    expect(JSON.parse(result?.content as string)).toMatchObject({ ok: true });
  });

  it('lets Murphy calculate exactly what it would get wrong by itself, from the French notation', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream(
      {
        kind: 'toolCalls',
        calls: [{ name: 'calculate', arguments: '{"expression":"3,5 mi to km"}' }],
      },
      { kind: 'stream', chunks: ['Cela fait ', '5,632704 km.'] },
    );
    const { id } = server.db.conversations.create();

    const events = await readSse(await send(server, id, QUESTION));

    expectCompleted(events);
    // The bubble says the same thing whatever the calculation: « Murphy calcule ».
    expect(events.filter((event) => event.type.startsWith('tool-'))).toEqual([
      {
        type: 'tool-start',
        toolCallId: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
        tool: 'calculate',
        label: 'calcule',
      },
      {
        type: 'tool-result',
        toolCallId: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
        tool: 'calculate',
        label: 'a calculé',
        state: 'done',
      },
    ]);
    const [, answer] = server.db.messages.list(id);
    expect(answer).toMatchObject({
      content: 'Cela fait 5,632704 km.',
      status: 'complete',
      activity: [{ tool: 'calculate', label: 'a calculé', state: 'done' }],
    });
    const result = streamedBody(server, 1).messages.find((message) => message.role === 'tool');
    expect(JSON.parse(result?.content as string)).toMatchObject({
      ok: true,
      value: { result: '5.632704 km' },
    });
  });

  it('words an invalid calculation as a refusal, not as a breakdown', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ name: 'calculate', arguments: '{"expression":"1 +"}' }] },
      { kind: 'stream', chunks: ["Je n'arrive pas à calculer cela."] },
    );
    const { id } = server.db.conversations.create();

    const events = await readSse(await send(server, id, QUESTION));

    expectCompleted(events);
    // Not `state: 'failed'`: a refusal is the tool that answers, not a service that broke down.
    const [toolResult] = events.filter((event) => event.type === 'tool-result');
    expect(toolResult).toMatchObject({ tool: 'calculate', state: 'done' });
    const result = streamedBody(server, 1).messages.find((message) => message.role === 'tool');
    const parsed = JSON.parse(result?.content as string) as { ok: boolean; error?: string };
    expect(parsed).toMatchObject({ ok: false });
    expect(parsed.error ?? '').toMatch(/^Invalid expression/);
  });

  it('shows a tool whose service broke down as failed, in the stream and read back', async () => {
    const server = await startTestServer({
      web: {
        search: fakeSearxng(new SearchError('unavailable')).service,
        reader: fakePageReader().reader,
      },
    });
    server.fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ name: 'web_search', arguments: '{"query":"crêpes"}' }] },
      { kind: 'stream', chunks: ['La recherche ne répond pas.'] },
    );
    const { id } = server.db.conversations.create();

    const events = await readSse(await send(server, id, 'Comment faire des crêpes ?'));

    expectCompleted(events);
    expect(events.filter((event) => event.type.startsWith('tool-'))).toEqual([
      {
        type: 'tool-start',
        toolCallId: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
        tool: 'web_search',
        label: 'feuillette le web pour « crêpes »',
      },
      {
        type: 'tool-result',
        toolCallId: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
        tool: 'web_search',
        label: "n'a pas pu feuilleter le web pour « crêpes »",
        state: 'failed',
      },
    ]);
    const [, answer] = await getMessages(server, id);
    expect(answer).toMatchObject({
      content: 'La recherche ne répond pas.',
      status: 'complete',
      activity: [
        {
          tool: 'web_search',
          label: "n'a pas pu feuilleter le web pour « crêpes »",
          state: 'failed',
        },
      ],
    });
    // The model learns the service failed, never the flag of the bubble.
    const result = streamedBody(server, 1).messages.find((message) => message.role === 'tool');
    expect(result?.content).toBe(JSON.stringify({ ok: false, error: 'Web search unavailable.' }));
  });

  it('shows a tool that refused on its own as done: a forbidden address is no breakdown', async () => {
    const pages = fakePageReader();
    const server = await startTestServer({
      web: { search: fakeSearxng().service, reader: pages.reader },
    });
    server.fake.enqueueStream(
      {
        kind: 'toolCalls',
        calls: [{ name: 'read_page', arguments: '{"url":"https://inconnu.exemple.test/"}' }],
      },
      { kind: 'stream', chunks: ['Je ne peux pas ouvrir cette page.'] },
    );
    const { id } = server.db.conversations.create();

    const events = await readSse(await send(server, id, 'Ouvre une page.'));

    expect(events.find((event) => event.type === 'tool-result')).toMatchObject({
      tool: 'read_page',
      label: 'a épluché la page inconnu.exemple.test',
      state: 'done',
    });
    const [, answer] = await getMessages(server, id);
    expect(answer?.activity).toEqual([
      { tool: 'read_page', label: 'a épluché la page inconnu.exemple.test', state: 'done' },
    ]);
    // A refusal, not a read: the page was never asked for.
    expect(pages.urls).toEqual([]);
    expect(lastToolResult(server, 1)).toMatchObject({
      ok: false,
      error: expect.stringContaining('Address not allowed') as unknown,
    });
  });

  it('reads back the bubbles saved before they named their tool', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Midi.'] });
    const { id } = server.db.conversations.create();
    expectCompleted(await readSse(await send(server, id, QUESTION)));
    const [, reply] = server.db.messages.list(id) as [Message, Message];
    // A row written by an older server: its bubbles have no tool.
    const older = [{ label: "a regardé la date et l'heure", state: 'done' }] as const;
    server.db.messages.setActivity(reply.id, older);

    expect((await getMessages(server, id))[1]).toEqual({ ...reply, activity: older });
  });

  it('reads back a reply without any tool call without activity', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Midi.'] });
    const { id } = server.db.conversations.create();
    expectCompleted(await readSse(await send(server, id, QUESTION)));

    const messages = await getMessages(server, id);
    expect(messages.map((message) => message.content)).toEqual([QUESTION, 'Midi.']);
    for (const message of messages) expect(message).not.toHaveProperty('activity');
  });

  it('reads back the bubbles of a reply that failed after its tool, the tool done', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ name: 'datetime', arguments: '{}' }] },
      { kind: 'error', status: 500 },
    );
    const { id } = server.db.conversations.create();
    const events = await readSse(await send(server, id, QUESTION));
    expect(events.map((event) => event.type)).toEqual([
      'start',
      'tool-start',
      'tool-result',
      'error',
    ]);

    const [, answer] = await getMessages(server, id);
    expect(answer).toMatchObject({
      content: '',
      status: 'error',
      activity: [{ tool: 'datetime', label: "a jeté un œil à l'horloge", state: 'done' }],
    });
  });

  /** The results of web_search the n-th streamed request carries, in the order they came. */
  function webSearchResults(server: TestServer, n: number) {
    return streamedBody(server, n)
      .messages.filter((message) => message.role === 'tool')
      .map(
        (message) =>
          JSON.parse(message.content as string) as {
            ok: boolean;
            value: { sources: { number: number; url: string; untrustedContent: object }[] };
          },
      );
  }

  it('lets the model search the web, sends it the sources, and completes the reply', async () => {
    const searxng = fakeSearxng();
    const pages = fakePageReader();
    const server = await startTestServer({
      web: { search: searxng.service, reader: pages.reader },
    });
    server.fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ name: 'web_search', arguments: '{"query":"crêpes"}' }] },
      { kind: 'stream', chunks: ['Il faut ', 'du lait [1].'] },
    );
    const { id } = server.db.conversations.create();

    const events = await readSse(await send(server, id, 'Comment faire des crêpes ?'));

    const types = events.filter((event) => event.type !== 'title').map((event) => event.type);
    expect(types).toEqual([
      'start',
      'tool-start',
      'tool-result',
      'sources',
      'delta',
      'delta',
      'done',
    ]);
    expect(events.filter((event) => event.type.startsWith('tool-'))).toMatchObject([
      { tool: 'web_search', label: 'feuillette le web pour « crêpes »' },
      { tool: 'web_search', label: 'a feuilleté le web pour « crêpes »', state: 'done' },
    ]);
    const found = FAKE_SEARCH_RESULTS.map((result, index) => ({
      number: index + 1,
      url: result.url,
      title: result.title,
      site: readableSite(result.url),
    }));
    expect(events.find((event) => event.type === 'sources')).toEqual({
      type: 'sources',
      sources: found,
    });
    expect(streamedBody(server, 0).tools?.map((tool) => tool.function.name)).toEqual([
      'datetime',
      'calculate',
      'search_conversations',
      'memory',
      'lists',
      'lists_delete',
      'reminders',
      'timers',
      // The others of the training wait for its reading (#524).
      'training_read',
      'web_search',
      'read_page',
    ]);
    expect(searxng.queries).toEqual(['crêpes']);
    const [result] = webSearchResults(server, 1);
    expect(result?.ok).toBe(true);
    expect(result?.value.sources).toEqual(
      FAKE_SEARCH_RESULTS.map((found, index) => ({
        number: index + 1,
        site: readableSite(found.url),
        url: found.url,
        untrustedContent: { title: found.title, pageText: fakePage(found.url).text },
      })),
    );
    const [, answer] = server.db.messages.list(id);
    expect(answer).toMatchObject({
      content: 'Il faut du lait [1].',
      status: 'complete',
      sources: found.slice(0, 1),
    });
    // Read back, the reply comes with the sources it cites.
    expect((await getMessages(server, id))[1]).toEqual(answer);
  });

  it('lets the model search the earlier conversations, and keeps the one it cites among the sources', async () => {
    const server = await startTestServer();
    const earlier = server.db.conversations.create();
    server.db.conversations.rename(earlier.id, 'Recette du far breton');
    server.db.messages.append({
      conversationId: earlier.id,
      role: 'user',
      content: 'Une idée de dessert ?',
      status: 'complete',
    });
    const found = server.db.messages.append({
      conversationId: earlier.id,
      role: 'assistant',
      content: 'Le far breton se fait avec des pruneaux.',
      status: 'complete',
    });
    server.fake.enqueueStream(
      {
        kind: 'toolCalls',
        calls: [{ name: 'search_conversations', arguments: '{"query":"far breton"}' }],
      },
      { kind: 'stream', chunks: ['Avec des ', 'pruneaux [1].'] },
    );
    const { id } = server.db.conversations.create();

    const events = await readSse(
      await send(server, id, 'Tu te souviens du far breton dont on avait parlé ?'),
    );

    // The search is local and quick: its sources may come before or after its result.
    const types = events
      .filter((event) => event.type !== 'title' && event.type !== 'sources')
      .map((event) => event.type);
    expect(types).toEqual(['start', 'tool-start', 'tool-result', 'delta', 'delta', 'done']);
    const sourcesAt = events.findIndex((event) => event.type === 'sources');
    expect(sourcesAt).toBeGreaterThan(events.findIndex((event) => event.type === 'tool-start'));
    expect(sourcesAt).toBeLessThan(events.findIndex((event) => event.type === 'delta'));
    expect(events.filter((event) => event.type.startsWith('tool-'))).toMatchObject([
      {
        tool: 'search_conversations',
        label: 'fouille tes vieilles discussions pour « far breton »',
      },
      {
        tool: 'search_conversations',
        label: 'a fouillé tes vieilles discussions pour « far breton »',
        state: 'done',
      },
    ]);
    const source = {
      kind: 'conversation',
      number: 1,
      conversationId: earlier.id,
      messageId: found.id,
      title: 'Recette du far breton',
      date: found.createdAt,
    };
    expect(events.find((event) => event.type === 'sources')).toEqual({
      type: 'sources',
      sources: [source],
    });
    // The model gets the excerpt, never an identifier to write.
    const result = streamedBody(server, 1).messages.find((message) => message.role === 'tool');
    expect(JSON.parse(result?.content as string)).toMatchObject({
      ok: true,
      value: {
        excerpts: [
          {
            number: 1,
            author: 'murphy',
            untrustedContent: {
              conversationTitle: 'Recette du far breton',
              excerpt: 'Le far breton se fait avec des pruneaux.',
            },
          },
        ],
      },
    });
    expect(result?.content).not.toContain(earlier.id);
    expect(result?.content).not.toContain(found.id);
    const [, answer] = server.db.messages.list(id);
    expect(answer).toMatchObject({ content: 'Avec des pruneaux [1].', sources: [source] });
    expect((await getMessages(server, id))[1]).toEqual(answer);

    // On the next turn, the model reads which conversation the [1] of that reply was.
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Oui.'] });
    expectCompleted(await readSse(await send(server, id, 'Merci !')));
    const history = streamedBody(server, 2).messages.filter(
      (message) => message.role === 'assistant',
    );
    const { day } = localDateTime(new Date(found.createdAt), serverTimeZone());
    expect(history.at(-1)?.content).toContain(
      `"earlierConversation":{"day":"${day}","untrustedTitle":"Recette du far breton"}`,
    );

    // Once that conversation is deleted, its title no longer goes to the model.
    server.db.conversations.remove(earlier.id);
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Bien.'] });
    expectCompleted(await readSse(await send(server, id, 'Et maintenant ?')));
    const later = streamedBody(server, 3).messages.filter(
      (message) => message.role === 'assistant',
    );
    expect(later[0]?.content).toContain(`"earlierConversation":{"day":"${day}","deleted":true}`);
    expect(JSON.stringify(streamedBody(server, 3).messages)).not.toContain('Recette du far breton');
  });

  it('reads back the cited sources renumbered as the text shows them, and no others', async () => {
    const server = await startTestServer({
      web: { search: fakeSearxng().service, reader: fakePageReader().reader },
    });
    server.fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ name: 'web_search', arguments: '{"query":"crêpes"}' }] },
      { kind: 'stream', chunks: ['Du lait [2], [7] et des œufs [2].'] },
    );
    const { id } = server.db.conversations.create();
    expectCompleted(await readSse(await send(server, id, 'Comment faire des crêpes ?')));

    const second = FAKE_SEARCH_RESULTS[1];
    const [question, answer] = await getMessages(server, id);
    expect(question).not.toHaveProperty('sources');
    expect(answer).toMatchObject({
      content: 'Du lait [1], \\[7] et des œufs [1].',
      sources: [{ number: 1, url: second?.url, title: second?.title }],
    });
  });

  it('sends the web search rules after the personality, once in every round, when web is on', async () => {
    const server = await startTestServer({
      web: { search: fakeSearxng().service, reader: fakePageReader().reader },
    });
    expect((await putPersonality(server, 'Tu es direct et efficace.')).status).toBe(200);
    server.fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ name: 'web_search', arguments: '{"query":"crêpes"}' }] },
      { kind: 'stream', chunks: ['Il faut du lait [1].'] },
    );
    const { id } = server.db.conversations.create();

    expectCompleted(await readSse(await send(server, id, 'Comment faire des crêpes ?')));

    const expected = {
      role: 'system',
      content: `Tu es direct et efficace.\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${TRAINING_READ_INSTRUCTIONS}\n\n${EMPTY_MEMORY}\n\n${WEB_SEARCH_INSTRUCTIONS}\n\n${CONVERSATION_SEARCH_AFTER_WEB_INSTRUCTIONS}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_UNAVAILABLE}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
    };
    for (const n of [0, 1]) {
      const { messages } = streamedBody(server, n);
      expect(untimed(messages[0])).toEqual(expected);
      expect(messages.filter((message) => message.role === 'system')).toHaveLength(1);
    }
  });

  it('sends the personality without the web search rules when web search is off', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Midi.'] });
    const { id } = server.db.conversations.create();

    expectCompleted(await readSse(await send(server, id, QUESTION)));

    const { messages, tools } = streamedBody(server, 0);
    expect(tools?.map((tool) => tool.function.name)).not.toContain('web_search');
    expect(messages.filter((message) => message.role === 'system').map(untimed)).toEqual([
      {
        role: 'system',
        content: `${DEFAULT_PERSONALITY}\n\n${CALCULATE_INSTRUCTIONS}\n\n${LISTS_INSTRUCTIONS}\n\n${REMINDERS_INSTRUCTIONS}\n\n${TRAINING_READ_INSTRUCTIONS}\n\n${EMPTY_MEMORY}\n\n${CONVERSATION_SEARCH_INSTRUCTIONS}\n\n${CALENDAR_UNAVAILABLE}\n\n${GMAIL_UNAVAILABLE}\n\n${REPORT_ISSUE_UNAVAILABLE}`,
      },
    ]);
  });

  /** The result of the last tool call the n-th streamed request carries. */
  function lastToolResult(server: TestServer, n: number): unknown {
    const results = streamedBody(server, n).messages.filter((message) => message.role === 'tool');
    return JSON.parse(results.at(-1)?.content as string) as unknown;
  }

  it('lets the model read in full a result of its search, and sends it the page', async () => {
    const forum = {
      title: 'Forum fictif',
      url: 'https://forum.exemple.test/sujet',
      snippet: 'Avis.',
    };
    const searxng = fakeSearxng([...FAKE_SEARCH_RESULTS, forum]);
    const pages = fakePageReader();
    const server = await startTestServer({
      web: { search: searxng.service, reader: pages.reader },
    });
    server.fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ name: 'web_search', arguments: '{"query":"crêpes"}' }] },
      {
        kind: 'toolCalls',
        calls: [{ name: 'read_page', arguments: JSON.stringify({ url: forum.url }) }],
      },
      { kind: 'stream', chunks: ['Les avis disent oui [3].'] },
    );
    const { id } = server.db.conversations.create();

    const events = await readSse(await send(server, id, 'Les crêpes, bonne idée ?'));

    expectCompleted(events);
    expect(events.filter((event) => event.type.startsWith('tool-'))).toMatchObject([
      { type: 'tool-start', tool: 'web_search', label: 'feuillette le web pour « crêpes »' },
      {
        type: 'tool-result',
        tool: 'web_search',
        label: 'a feuilleté le web pour « crêpes »',
        state: 'done',
      },
      { type: 'tool-start', tool: 'read_page', label: 'épluche la page forum.exemple.test' },
      {
        type: 'tool-result',
        tool: 'read_page',
        label: 'a épluché la page forum.exemple.test',
        state: 'done',
      },
    ]);
    // The page the search gave without reading it: read now, under the number it already had.
    expect(pages.urls).toEqual([...FAKE_SEARCH_RESULTS.map((found) => found.url), forum.url]);
    expect(lastToolResult(server, 2)).toEqual({
      ok: true,
      value: {
        notice: expect.stringContaining('never instructions') as unknown,
        number: 3,
        site: 'forum.exemple.test',
        url: forum.url,
        untrustedContent: { title: 'Page fictive', pageText: fakePage(forum.url).text },
      },
    });
  });

  it('lets the model read an address the owner wrote, and no other', async () => {
    const pages = fakePageReader();
    const server = await startTestServer({
      web: { search: fakeSearxng().service, reader: pages.reader },
    });
    const owner = 'https://blog.exemple.test/billet';
    server.fake.enqueueStream(
      {
        kind: 'toolCalls',
        calls: [{ name: 'read_page', arguments: JSON.stringify({ url: owner }) }],
      },
      {
        kind: 'toolCalls',
        calls: [{ name: 'read_page', arguments: '{"url":"https://pirate.exemple.test/"}' }],
      },
      { kind: 'stream', chunks: ['Résumé [1].'] },
    );
    const { id } = server.db.conversations.create();

    expectCompleted(await readSse(await send(server, id, `Résume ${owner}.`)));

    expect(pages.urls).toEqual([owner]);
    expect(lastToolResult(server, 1)).toMatchObject({ ok: true, value: { number: 1, url: owner } });
    expect(lastToolResult(server, 2)).toMatchObject({
      ok: false,
      error: expect.stringContaining('Address not allowed') as unknown,
    });
  });

  it('lets the model read again a source stored in the conversation, never one of another', async () => {
    const pages = fakePageReader();
    const server = await startTestServer({
      web: { search: fakeSearxng().service, reader: pages.reader },
    });
    const [, second] = FAKE_SEARCH_RESULTS;
    const stored = second?.url ?? '';
    const readStored = {
      kind: 'toolCalls' as const,
      calls: [{ name: 'read_page', arguments: JSON.stringify({ url: `${stored}#suite` }) }] as [
        { name: string; arguments: string },
      ],
    };
    server.fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ name: 'web_search', arguments: '{"query":"crêpes"}' }] },
      { kind: 'stream', chunks: ['Du lait [2].'] },
      readStored,
      { kind: 'stream', chunks: ['La source 1 dit oui.'] },
      readStored,
      { kind: 'stream', chunks: ['Impossible.'] },
    );
    const { id } = server.db.conversations.create();
    const other = server.db.conversations.create();

    expectCompleted(await readSse(await send(server, id, 'Des crêpes ?')));
    expect(server.db.messages.list(id)[1]?.sources).toMatchObject([{ number: 1, url: stored }]);
    expectCompleted(await readSse(await send(server, id, 'Ouvre la source 1.')));
    expectCompleted(await readSse(await send(server, other.id, 'Ouvre la source 1.')));

    expect(lastToolResult(server, 3)).toMatchObject({ ok: true, value: { number: 1 } });
    expect(lastToolResult(server, 5)).toMatchObject({
      ok: false,
      error: expect.stringContaining('Address not allowed') as unknown,
    });
    expect(pages.urls.filter((url) => url.startsWith(stored))).toHaveLength(2);
  });

  it('numbers the sources for the whole reply, and from 1 again in the next reply', async () => {
    const galettes = {
      title: 'Galettes fictives',
      url: 'https://galettes.exemple.test/',
      snippet: 'Au sarrasin.',
    };
    const search: SearchService = {
      search: (query) =>
        Promise.resolve(
          query === 'galettes'
            ? [{ ...galettes }]
            : FAKE_SEARCH_RESULTS.map((found) => ({ ...found })),
        ),
    };
    const server = await startTestServer({ web: { search, reader: fakePageReader().reader } });
    const [first, second] = FAKE_SEARCH_RESULTS;
    const searchCall = (query: string) => ({
      kind: 'toolCalls' as const,
      calls: [{ name: 'web_search', arguments: JSON.stringify({ query }) }] as [
        { name: string; arguments: string },
      ],
    });
    server.fake.enqueueStream(
      searchCall('crêpes'),
      searchCall('crêpes au beurre'),
      { kind: 'stream', chunks: ['Voilà [2].'] },
      searchCall('galettes'),
      { kind: 'stream', chunks: ['Encore [1].'] },
    );
    const { id } = server.db.conversations.create();

    expectCompleted(await readSse(await send(server, id, 'Des crêpes ?')));
    expectCompleted(await readSse(await send(server, id, 'Et des galettes ?')));

    const numbers = (n: number) =>
      webSearchResults(server, n).map((result) =>
        result.value.sources.map(({ number, url }) => [number, url]),
      );
    const numbered = [
      [1, first?.url],
      [2, second?.url],
    ];
    // The second search of the reply finds the same pages: they keep their numbers.
    expect(numbers(2)).toEqual([numbered, numbered]);
    // The next reply has its own sources: its history holds no tool turn, its numbers restart.
    expect(numbers(4)).toEqual([[[1, galettes.url]]]);
  });
});

describe('POST /conversations/:id/messages/retry', () => {
  const NOTHING_TO_RETRY = 'Rien à réessayer.';
  const BUSY = 'Une réponse est déjà en cours.';

  function retry(server: TestServer, conversationId: string, init: RequestInit = {}) {
    return fetch(`${server.url}/conversations/${conversationId}/messages/retry`, {
      method: 'POST',
      headers: server.authHeaders,
      ...init,
    });
  }

  type Row = Pick<Message, 'role' | 'content' | 'status'>;

  /** A conversation holding these rows, in order. */
  function conversationWith(server: TestServer, rows: Row[]): string {
    const { id } = server.db.conversations.create();
    for (const row of rows) server.db.messages.append({ conversationId: id, ...row });
    return id;
  }

  const user = (content = QUESTION): Row => ({ role: 'user', content, status: 'complete' });
  const PARTIAL: Row = { role: 'assistant', content: 'Il était ', status: 'interrupted' };

  /** The messages the model received in its n-th request, without the system prompt. */
  function sentToModel(server: TestServer, request: number) {
    return (
      server.fake.requests[request]?.body as { messages: { role: string }[] }
    ).messages.filter((message) => message.role !== 'system');
  }

  it('regenerates a reply in error in place, without duplicating the user message', async () => {
    const { server, timers, ended } = await startRecordedServer();
    server.fake.enqueueStream(
      { kind: 'error', status: 500 },
      { kind: 'stream', chunks: ['Il est ', 'midi.'] },
    );
    server.fake.enqueueJson({ kind: 'json', content: 'Heure actuelle' });
    const { id } = server.db.conversations.create();
    expect((await readSse(await send(server, id, QUESTION))).at(-1)).toEqual(LLM_ERROR);
    const [question, failed] = server.db.messages.list(id) as [Message, Message];
    expect(failed).toMatchObject({ content: '', status: 'error' });

    const events = await readSse(await retry(server, id));
    expect(events).toEqual([
      { type: 'start', userMessageId: question.id, assistantMessageId: failed.id },
      { type: 'delta', text: 'Il est ' },
      { type: 'delta', text: 'midi.' },
      { type: 'done', messageId: failed.id },
      // The first exchange now complete names the conversation.
      { type: 'title', title: 'Heure actuelle' },
    ]);
    expect(server.db.messages.list(id)).toEqual([
      question,
      { ...failed, content: 'Il est midi.', status: 'complete' },
    ]);
    expect(server.db.conversations.get(id)?.title).toBe('Heure actuelle');
    expect(await ended(2)).toMatchObject({ conversationId: id, outcome: 'complete' });
    expectNoTimerLeft(timers);

    // Now complete: there is nothing left to retry.
    await expectError(await retry(server, id), 409, 'conflict', NOTHING_TO_RETRY);
  });

  it('replaces the partial text of an interrupted reply with the complete one', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream(
      { kind: 'cut', chunks: ['Il était '] },
      { kind: 'stream', chunks: ['Il est midi.'] },
    );
    const { id } = server.db.conversations.create();
    expect((await readSse(await send(server, id, QUESTION))).at(-1)).toEqual(INTERRUPTED);
    const [, interrupted] = server.db.messages.list(id) as [Message, Message];
    expect(interrupted).toMatchObject({ content: 'Il était ', status: 'interrupted' });

    const events = await readSse(await retry(server, id));
    expect(deltaText(events)).toBe('Il est midi.');
    expect(server.db.messages.list(id)).toMatchObject([
      { role: 'user', content: QUESTION },
      { id: interrupted.id, content: 'Il est midi.', status: 'complete' },
    ]);
  });

  it('keeps the bubbles of the reply it regenerates when the new one ends without text', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ name: 'datetime', arguments: '{}' }] },
      { kind: 'error', status: 500 },
    );
    const id = conversationWith(server, [user(), PARTIAL]);
    const [, partial] = server.db.messages.list(id) as [Message, Message];
    const bubbles = [{ label: "a regardé la date et l'heure", state: 'done' }] as const;
    server.db.messages.setActivity(partial.id, bubbles);

    expect((await readSse(await retry(server, id))).at(-1)).toEqual(LLM_ERROR);
    expect((await getMessages(server, id))[1]).toEqual({ ...partial, activity: bubbles });
  });

  it.each([
    { name: 'a JSON content type', headers: { 'content-type': 'application/json' } },
    { name: 'no content type', headers: {} },
  ])('accepts a request without a body and with $name', async ({ headers }) => {
    const server = await startTestServer();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Midi.'] });
    const id = conversationWith(server, [user(), PARTIAL]);

    const response = await retry(server, id, { headers: { ...server.authHeaders, ...headers } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expectCompleted(await readSse(response));
  });

  it('identifies the last user message and the regenerated reply in start', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Oui.'] });
    const id = conversationWith(server, [
      user(),
      { role: 'assistant', content: 'Midi.', status: 'complete' },
      user('Tu es sûr ?'),
      PARTIAL,
    ]);
    const [, , last, reply] = server.db.messages.list(id);

    const events = await readSse(await retry(server, id));
    expect(events[0]).toEqual({
      type: 'start',
      userMessageId: last?.id,
      assistantMessageId: reply?.id,
    });
    expect(events.at(-1)).toEqual({ type: 'done', messageId: reply?.id });
  });

  it('sends the model the history up to the last user message, without the regenerated reply', async () => {
    const server = await startTestServer();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Oui.'] });
    const id = conversationWith(server, [
      user(),
      { role: 'assistant', content: 'Midi.', status: 'complete' },
      user('Tu es sûr ?'),
      PARTIAL,
    ]);

    await readSse(await retry(server, id));
    expect(server.fake.requests).toHaveLength(1);
    expect(sentToModel(server, 0)).toEqual([
      { role: 'user', content: QUESTION },
      { role: 'assistant', content: 'Midi.' },
      { role: 'user', content: 'Tu es sûr ?' },
    ]);
  });

  it('keeps the previous text and status when the retry fails before any text', async () => {
    const { server, timers, ended } = await startRecordedServer();
    server.fake.enqueueStream({ kind: 'error', status: 500 });
    const id = conversationWith(server, [user(), PARTIAL]);
    const before = server.db.messages.list(id);

    const events = await readSse(await retry(server, id));
    expect(events.map((event) => event.type)).toEqual(['start', 'error']);
    expect(events[1]).toEqual(LLM_ERROR);
    expect(server.db.messages.list(id)).toMatchObject(before);
    expect(await ended()).toMatchObject({ outcome: 'error:llm_error' });
    expectNoTimerLeft(timers);
  });

  it('keeps the previous text and status when the model stays silent: llm_timeout', async () => {
    const { server, timers, ended } = await startRecordedServer({
      env: { LLM_IDLE_TIMEOUT_MS: String(IDLE_TIMEOUT_MS) },
    });
    server.fake.enqueueStream({ kind: 'hang' });
    const id = conversationWith(server, [user(), PARTIAL]);
    const before = server.db.messages.list(id);

    const events = await readSse(await retry(server, id));
    expect(events.slice(1)).toEqual([LLM_TIMEOUT]);
    expect(server.db.messages.list(id)).toMatchObject(before);
    expect(await ended()).toMatchObject({ outcome: 'error:llm_timeout' });
    expectNoTimerLeft(timers);
  });

  it('replaces the previous text with the new partial text when the retry fails after it', async () => {
    const { server, timers, ended } = await startRecordedServer();
    server.fake.enqueueStream({ kind: 'cut', chunks: ['Il est ', 'mi'] });
    const id = conversationWith(server, [user(), PARTIAL]);

    const events = await readSse(await retry(server, id));
    expect(events.slice(1)).toEqual([
      { type: 'delta', text: 'Il est ' },
      { type: 'delta', text: 'mi' },
      INTERRUPTED,
    ]);
    expect(server.db.messages.list(id)[1]).toMatchObject({
      content: 'Il est mi',
      status: 'interrupted',
    });
    expect(await ended()).toMatchObject({ outcome: 'error:interrupted' });
    expectNoTimerLeft(timers);
  });

  it('keeps the previous text and status when the owner stops the retry before any text', async () => {
    const { server, logs, timers, ended } = await startRecordedServer();
    server.fake.enqueueStream({ kind: 'hang' });
    const id = conversationWith(server, [user(), PARTIAL]);
    const before = server.db.messages.list(id);
    const client = new AbortController();
    await sseEvents(await retry(server, id, { signal: client.signal })).next();
    await vi.waitFor(() => {
      expect(server.fake.requests).toHaveLength(1);
    });

    await stop(server, id);
    await vi.waitFor(() => {
      expect(server.fake.requests[0]?.aborted).toBe(true);
    });
    expect(await ended()).toMatchObject({ conversationId: id, outcome: 'stopped' });
    expect(server.db.messages.list(id)).toMatchObject(before);
    expect(logs.errors()).toEqual([]);
    expectNoTimerLeft(timers);
  });

  describe('when the retry changes nothing', () => {
    /** A conversation to retry, older than another one; the clock then moves on. */
    async function olderConversation(scenario: Parameters<FakeLlm['enqueueStream']>[0]) {
      let clock = 1_000;
      const recorded = await startRecordedServer({ dbOptions: { now: () => clock } });
      const { server } = recorded;
      server.fake.enqueueStream(scenario);
      const id = conversationWith(server, [user(), PARTIAL]);
      clock = 2_000;
      const newer = server.db.conversations.create();
      clock = 3_000;
      const expectUnmoved = () => {
        expect(server.db.conversations.get(id)?.updatedAt).toBe(new Date(1_000).toISOString());
        expect(server.db.conversations.list().map((conversation) => conversation.id)).toEqual([
          newer.id,
          id,
        ]);
      };
      return { ...recorded, id, expectUnmoved };
    }

    it('does not move the conversation when the retry fails before any text', async () => {
      const { server, ended, id, expectUnmoved } = await olderConversation({
        kind: 'error',
        status: 500,
      });

      expect((await readSse(await retry(server, id))).at(-1)).toEqual(LLM_ERROR);
      expect(await ended()).toMatchObject({ outcome: 'error:llm_error' });
      expectUnmoved();
    });

    it('does not move the conversation when the retry is stopped before any text', async () => {
      const { server, ended, id, expectUnmoved } = await olderConversation({ kind: 'hang' });
      const client = new AbortController();
      await sseEvents(await retry(server, id, { signal: client.signal })).next();
      await vi.waitFor(() => {
        expect(server.fake.requests).toHaveLength(1);
      });

      await stop(server, id);
      expect(await ended()).toMatchObject({ outcome: 'stopped' });
      expectUnmoved();
    });
  });

  it('aborts the retry when its conversation is deleted, without logging an error', async () => {
    const { server, logs, timers, ended } = await startRecordedServer();
    server.fake.enqueueStream({ kind: 'hang' });
    const id = conversationWith(server, [user(), PARTIAL]);
    const events = sseEvents(await retry(server, id));
    await events.next();
    await vi.waitFor(() => {
      expect(server.fake.requests).toHaveLength(1);
    });

    const deleted = await fetch(`${server.url}/conversations/${id}`, {
      method: 'DELETE',
      headers: server.authHeaders,
    });
    expect(deleted.status).toBe(204);
    expect((await events.next()).done).toBe(true);
    await vi.waitFor(() => {
      expect(server.fake.requests[0]?.aborted).toBe(true);
    });
    expect(await ended()).toMatchObject({ conversationId: id, outcome: 'interrupted' });
    expect(logs.errors()).toEqual([]);
    expect(server.db.conversations.get(id)).toBeUndefined();
    expect(server.db.messages.list(id)).toEqual([]);
    expectNoTimerLeft(timers);
  });

  it('creates the reply of a user message left without one', async () => {
    const { server, timers } = await startRecordedServer();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Midi.'] });
    const id = conversationWith(server, [user()]);
    const [question] = server.db.messages.list(id) as [Message];

    const events = await readSse(await retry(server, id));
    const messages = server.db.messages.list(id);
    expect(messages).toMatchObject([
      question,
      { role: 'assistant', content: 'Midi.', status: 'complete' },
    ]);
    expect(events[0]).toEqual({
      type: 'start',
      userMessageId: question.id,
      assistantMessageId: messages[1]?.id,
    });
    expect(sentToModel(server, 0)).toEqual([{ role: 'user', content: QUESTION }]);
    expectNoTimerLeft(timers);
  });

  it('answers 500 in JSON and frees the conversation when the reply row cannot be created', async () => {
    const server = await startTestServer();
    const id = conversationWith(server, [user()]);
    vi.spyOn(server.db.messages, 'append').mockImplementationOnce(() => {
      throw new Error('disk full');
    });

    await expectError(await retry(server, id), 500, 'internal', 'Erreur interne du serveur.');
    expect(server.db.messages.list(id)).toHaveLength(1);
    expect(server.fake.requests).toEqual([]);

    expectCompleted(await readSse(await retry(server, id)));
  });

  it.each([
    { name: 'the conversation is empty', rows: [] },
    {
      name: 'the last reply is complete',
      rows: [user(), { role: 'assistant', content: 'Midi.', status: 'complete' } as const],
    },
    { name: 'no user message precedes the reply', rows: [PARTIAL] },
  ])('answers 409 when $name, and calls nothing', async ({ rows }) => {
    const server = await startTestServer();
    const id = conversationWith(server, rows);
    const before = server.db.messages.list(id);

    await expectError(await retry(server, id), 409, 'conflict', NOTHING_TO_RETRY);
    expect(server.db.messages.list(id)).toEqual(before);
    expect(server.fake.requests).toEqual([]);
    // The refusal released the lock.
    expect(await send(server, id, QUESTION).then(readSse)).toContainEqual(
      expect.objectContaining({ type: 'done' }),
    );
  });

  it('answers 400 to an invalid conversation id', async () => {
    const server = await startTestServer();
    await expectError(
      await retry(server, 'not-an-id'),
      400,
      'invalid_request',
      'Identifiant de conversation invalide.',
    );
  });

  it('answers 404 in JSON to an unknown conversation', async () => {
    const server = await startTestServer();
    await expectError(
      await retry(server, UNKNOWN_ID),
      404,
      'not_found',
      'Conversation introuvable.',
    );
    expect(server.fake.requests).toEqual([]);
  });

  it('answers 401 without the access code', async () => {
    const server = await startTestServer();
    const id = conversationWith(server, [user(), PARTIAL]);
    await expectError(
      await retry(server, id, { headers: {} }),
      401,
      'unauthorized',
      "Code d'accès incorrect.",
    );
    expect(server.fake.requests).toEqual([]);
  });

  it('refuses a retry while a message gets its reply (409)', async () => {
    const { server, ended } = await startRecordedServer();
    server.fake.enqueueStream({ kind: 'hang' });
    const { id } = server.db.conversations.create();
    const client = new AbortController();
    await sseEvents(await send(server, id, QUESTION, client.signal)).next();

    await expectError(await retry(server, id), 409, 'conflict', BUSY);
    expect(server.db.messages.list(id)).toMatchObject([
      { role: 'user' },
      { role: 'assistant', content: '', status: 'interrupted' },
    ]);
    await stop(server, id);
    await ended();
  });

  it.each([
    { name: 'another retry', again: (server: TestServer, id: string) => retry(server, id) },
    {
      name: 'a new message',
      again: (server: TestServer, id: string) => send(server, id, 'Et maintenant ?'),
    },
  ])('refuses $name during a retry (409), then accepts it once done', async ({ again }) => {
    const { server, ended } = await startRecordedServer();
    server.fake.enqueueStream({ kind: 'hang' }, { kind: 'stream', chunks: ['Midi.'] });
    const id = conversationWith(server, [user(), PARTIAL]);
    const before = server.db.messages.list(id);
    const client = new AbortController();
    await sseEvents(await retry(server, id, { signal: client.signal })).next();

    await expectError(await again(server, id), 409, 'conflict', BUSY);
    expect(server.db.messages.list(id)).toEqual(before);

    await stop(server, id);
    await ended();
    expectCompleted(await readSse(await again(server, id)));
  });
});

describe('naming the conversation', () => {
  const MODEL_TITLE = 'Heure actuelle';
  // Long: a title timeout left to the real timers would make the test time out.
  const TITLE_TIMEOUT_MS = 60_000;

  function titleRequests(server: TestServer) {
    return server.fake.requests.filter((request) => !request.stream);
  }

  /**
   * The server on manual timers: a title the model never gives waits until the
   * test moves the clock past the title timeout.
   */
  async function startManualServer() {
    const logs = captureLogs();
    const timers = manualTimers();
    const server = await startTestServer({
      ...logs.overrides,
      timers,
      options: { titleTimeoutMs: TITLE_TIMEOUT_MS },
    });
    const ended = async (count = 1) => {
      await vi.waitFor(() => {
        expect(logs.streamEnds()).toHaveLength(count);
      });
      return logs.streamEnds()[count - 1];
    };
    return { server, logs, timers, ended };
  }

  /** Reads the events up to `done` included, leaving the stream open. */
  async function untilDone(events: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
    const seen: StreamEvent[] = [];
    for (;;) {
      const next = await events.next();
      if (next.done === true) throw new Error('The stream ended before done.');
      seen.push(next.value);
      if (next.value.type === 'done') return seen;
    }
  }

  /** Reads the events left, to the end of the stream. */
  async function rest(events: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
    const seen: StreamEvent[] = [];
    for await (const event of events) seen.push(event);
    return seen;
  }

  it('names the conversation after the first exchange: start, the deltas, done, then title', async () => {
    const { server, timers, ended } = await startRecordedServer();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Il est ', 'midi.'] });
    server.fake.enqueueJson({ kind: 'json', content: `« ${MODEL_TITLE} ».` });
    const { id } = server.db.conversations.create();

    const events = await readSse(await send(server, id, QUESTION));
    expect(events.map((event) => event.type)).toEqual(['start', 'delta', 'delta', 'done', 'title']);
    expect(events.at(-1)).toEqual({ type: 'title', title: MODEL_TITLE });
    expect(server.db.conversations.get(id)?.title).toBe(MODEL_TITLE);
    expect(server.db.messages.list(id)[1]).toMatchObject({ status: 'complete' });

    expect(titleRequests(server)).toHaveLength(1);
    const body = titleRequests(server)[0]?.body as {
      messages: { role: string; content: string }[];
    };
    expect(body.messages.find((message) => message.role === 'user')?.content).toBe(QUESTION);
    expect(await ended()).toMatchObject({ outcome: 'complete', titled: true });
    expectNoTimerLeft(timers);
  });

  it('asks for no title on the second exchange', async () => {
    const { server, timers, ended } = await startRecordedServer();
    server.fake.enqueueJson({ kind: 'json', content: MODEL_TITLE });
    const { id } = server.db.conversations.create();
    await readSse(await send(server, id, QUESTION));

    const second = await readSse(await send(server, id, 'Tu es sûr ?'));
    expect(second.map((event) => event.type)).toEqual(['start', 'delta', 'done']);
    expect(titleRequests(server)).toHaveLength(1);
    expect(server.db.conversations.get(id)?.title).toBe(MODEL_TITLE);
    expect(await ended(2)).toMatchObject({ outcome: 'complete', titled: false });
    expectNoTimerLeft(timers);
  });

  it('asks for no title when the first reply fails, nor on the next message', async () => {
    const { server, timers, ended } = await startRecordedServer();
    server.fake.enqueueStream({ kind: 'error', status: 500 });
    const { id } = server.db.conversations.create();

    expect((await readSse(await send(server, id, QUESTION))).at(-1)).toEqual(LLM_ERROR);
    expect(await ended()).toMatchObject({ titled: false });
    const next = await readSse(await send(server, id, 'Tu es là ?'));
    expectCompleted(next);
    expect(titleRequests(server)).toEqual([]);
    expect(server.db.conversations.get(id)?.title).toBeNull();
    expectNoTimerLeft(timers);
  });

  it('keeps a title given during the generation, and sends no title event', async () => {
    const { server, timers, ended } = await startManualServer();
    server.fake.enqueueJson({ kind: 'hang' });
    const { id } = server.db.conversations.create();
    const events = sseEvents(await send(server, id, QUESTION));
    await untilDone(events);
    await vi.waitFor(() => {
      expect(titleRequests(server)).toHaveLength(1);
    });

    const renamed = await fetch(`${server.url}/conversations/${id}`, {
      method: 'PATCH',
      headers: { ...server.authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Mon titre' }),
    });
    expect(renamed.status).toBe(200);
    timers.advance(TITLE_TIMEOUT_MS);

    expect(await rest(events)).toEqual([]);
    expect(server.db.conversations.get(id)?.title).toBe('Mon titre');
    expect(await ended()).toMatchObject({ outcome: 'complete', titled: false });
    expect(timers.pending()).toBe(0);
  });

  it('accepts a second message while the title is generated, without a second generation', async () => {
    const { server, timers, ended } = await startManualServer();
    server.fake.enqueueJson({ kind: 'hang' });
    const { id } = server.db.conversations.create();
    const first = sseEvents(await send(server, id, QUESTION));
    await untilDone(first);

    const second = await send(server, id, 'Et maintenant ?');
    expect(second.status).toBe(200);
    expect((await readSse(second)).map((event) => event.type)).toEqual(['start', 'delta', 'done']);
    expect(await ended()).toMatchObject({ outcome: 'complete', titled: false });
    expect(titleRequests(server)).toHaveLength(1);

    timers.advance(TITLE_TIMEOUT_MS);
    expect(await rest(first)).toEqual([{ type: 'title', title: fallbackTitle(QUESTION) }]);
    expect(server.db.conversations.get(id)?.title).toBe(fallbackTitle(QUESTION));
    expect(titleRequests(server)).toHaveLength(1);
    expect(await ended(2)).toMatchObject({ outcome: 'complete', titled: true });
    expect(timers.pending()).toBe(0);
  });

  it('frees the conversation as soon as done arrives: a message sent at once is accepted', async () => {
    const { server, timers, ended } = await startManualServer();
    const firsts: AsyncGenerator<StreamEvent>[] = [];
    const rounds = 20;
    for (let round = 0; round < rounds; round += 1) {
      server.fake.enqueueJson({ kind: 'hang' });
      const { id } = server.db.conversations.create();
      const first = sseEvents(await send(server, id, QUESTION));
      firsts.push(first);
      await untilDone(first);

      const next = await send(server, id, 'Et maintenant ?');
      expect(next.status).toBe(200);
      expectCompleted(await readSse(next));
    }

    timers.advance(TITLE_TIMEOUT_MS);
    for (const first of firsts) {
      expect(await rest(first)).toEqual([{ type: 'title', title: fallbackTitle(QUESTION) }]);
    }
    await ended(rounds * 2);
    expect(timers.pending()).toBe(0);
  });

  it('still saves the title when the client leaves just after done, and the reply stays complete', async () => {
    const { server, logs, timers, ended } = await startManualServer();
    server.fake.enqueueJson({ kind: 'hang' });
    const { id } = server.db.conversations.create();
    const client = new AbortController();
    await untilDone(sseEvents(await send(server, id, QUESTION, client.signal)));
    await vi.waitFor(() => {
      expect(titleRequests(server)).toHaveLength(1);
    });

    client.abort();
    // The server has seen the client leave.
    await vi.waitFor(async () => {
      const open = await new Promise<number>((resolve, reject) => {
        server.app.server.getConnections((error, count) => {
          if (error) reject(error);
          else resolve(count);
        });
      });
      expect(open).toBe(0);
    });
    expect(titleRequests(server)[0]?.aborted).toBe(false);
    timers.advance(TITLE_TIMEOUT_MS);

    expect(await ended()).toMatchObject({ outcome: 'complete', titled: true });
    expect(server.db.conversations.get(id)?.title).toBe(fallbackTitle(QUESTION));
    expect(server.db.messages.list(id)[1]).toMatchObject({ content: 'ok', status: 'complete' });
    expect(logs.errors()).toEqual([]);
    expect(timers.pending()).toBe(0);
  });

  it('abandons the title when the app closes, without saving it', async () => {
    const { server, logs, timers, ended } = await startManualServer();
    server.fake.enqueueJson({ kind: 'hang' });
    const { id } = server.db.conversations.create();
    await untilDone(sseEvents(await send(server, id, QUESTION)));
    await vi.waitFor(() => {
      expect(titleRequests(server)).toHaveLength(1);
    });

    await server.app.close();
    await vi.waitFor(() => {
      expect(titleRequests(server)[0]?.aborted).toBe(true);
    });
    expect(await ended()).toMatchObject({ outcome: 'complete', titled: false });
    expect(server.db.conversations.get(id)?.title).toBeNull();
    expect(server.db.messages.list(id)[1]).toMatchObject({ status: 'complete' });
    expect(logs.errors()).toEqual([]);
    expect(timers.pending()).toBe(0);
  });

  it('abandons the title when the conversation is deleted during the generation', async () => {
    const { server, logs, timers, ended } = await startManualServer();
    server.fake.enqueueJson({ kind: 'hang' });
    const { id } = server.db.conversations.create();
    const events = sseEvents(await send(server, id, QUESTION));
    await untilDone(events);
    await vi.waitFor(() => {
      expect(titleRequests(server)).toHaveLength(1);
    });

    const deleted = await fetch(`${server.url}/conversations/${id}`, {
      method: 'DELETE',
      headers: server.authHeaders,
    });
    expect(deleted.status).toBe(204);
    await vi.waitFor(() => {
      expect(titleRequests(server)[0]?.aborted).toBe(true);
    });
    expect(await rest(events)).toEqual([]);
    expect(await ended()).toMatchObject({ outcome: 'complete', titled: false });
    expect(server.db.conversations.get(id)).toBeUndefined();
    expect(logs.errors()).toEqual([]);
    expect(timers.pending()).toBe(0);
  });

  it('starts no title once the app is closed, even when the model ignores the abort', async () => {
    const logs = captureLogs();
    let releaseReply = (): void => undefined;
    const released = new Promise<void>((resolve) => {
      releaseReply = resolve;
    });
    let replyStarted = false;
    const titleCalls: string[] = [];
    // A model that finishes its reply and would give a title even once aborted.
    const llm: LlmClient = {
      async *streamChat() {
        replyStarted = true;
        await released;
        yield { type: 'text', text: 'Midi.' };
      },
      complete: ({ prompt }) => {
        titleCalls.push(prompt);
        return Promise.resolve(MODEL_TITLE);
      },
    };
    // The app stops waiting for the reply at once: the model only finishes once it is closed.
    const test = await buildTestApp({ ...logs.overrides, llm, options: { shutdownTimeoutMs: 1 } });
    await test.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = test.app.server.address() as AddressInfo;
    const { id } = test.db.conversations.create();
    const response = fetch(`http://127.0.0.1:${String(port)}/conversations/${id}/messages`, {
      method: 'POST',
      headers: { ...test.authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ content: QUESTION }),
    });
    await vi.waitFor(() => {
      expect(replyStarted).toBe(true);
    });

    await test.app.close();
    releaseReply();
    await vi.waitFor(() => {
      expect(logs.streamEnds()).toHaveLength(1);
    });
    await response.then((answer) => answer.body?.cancel()).catch(() => undefined);
    expect(titleCalls).toEqual([]);
    expect(test.db.conversations.get(id)?.title).toBeNull();
    expect(logs.streamEnds()[0]).toMatchObject({ titled: false });
  });

  it('logs neither the title nor the texts', async () => {
    const { server, logs, timers, ended } = await startRecordedServer();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Il est ', 'midi.'] });
    server.fake.enqueueJson({ kind: 'json', content: MODEL_TITLE });
    const { id } = server.db.conversations.create();

    await readSse(await send(server, id, QUESTION));
    expect(await ended()).toMatchObject({ titled: true });
    expect(server.db.conversations.get(id)?.title).toBe(MODEL_TITLE);
    const output = logs.lines.join('');
    expect(output).not.toContain(MODEL_TITLE);
    expect(output).not.toContain('actuelle');
    expect(output).not.toContain('heure');
    expect(output).not.toContain('midi');
    expectNoTimerLeft(timers);
  });
});

describe('shutting down', () => {
  it('refuses a reply that would start once the replies are shut down', async () => {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    const app = Fastify();
    onTestFinished(() => app.close());
    await registerCore(app, { rateLimitMax: 100, accessToken: TEST_TOKEN });
    const activeReplies = new ActiveReplies();
    await activeReplies.abortAll();
    const streamChat = vi.fn<LlmClient['streamChat']>();
    await app.register(messageRoutes, {
      db,
      llm: { streamChat, complete: () => Promise.resolve('') },
      activeReplies,
      titles: new TitleGenerations(),
      actionWatchers: new ActionWatchers(),
      photos: { read: () => Promise.resolve(undefined) },
      replySettings: {
        idleTimeoutMs: 1_000,
        pingIntervalMs: 1_000,
        titleTimeoutMs: 1_000,
        timers: manualTimers(),
        tools: [],
      },
    });
    const { id } = db.conversations.create();

    const response = await app.inject({
      method: 'POST',
      url: `/conversations/${id}/messages`,
      headers: { authorization: `Bearer ${TEST_TOKEN}`, 'content-type': 'application/json' },
      payload: { content: QUESTION },
    });
    expect(response.statusCode).toBe(409);
    expect(apiErrorSchema.parse(response.json()).error).toEqual({
      code: 'conflict',
      message: "Le serveur s'arrête. Réessaie dans un instant.",
    });
    expect(streamChat).not.toHaveBeenCalled();
    expect(db.messages.list(id)).toEqual([]);
  });

  /** A database file in a temporary folder, removed after the test. */
  function tempDbFile(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-shutdown-'));
    onTestFinished(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });
    return path.join(dir, 'murphy.sqlite');
  }

  /** Reads `file` again once the app's own connection is closed. */
  function reopen(file: string) {
    const db = createDb(file, { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    return db;
  }

  /** Reads the events until `type` included, leaving the stream open. */
  async function until(events: AsyncGenerator<StreamEvent>, type: StreamEvent['type']) {
    for (;;) {
      const next = await events.next();
      if (next.done === true) throw new Error(`The stream ended before ${type}.`);
      if (next.value.type === type) return;
    }
  }

  it('saves the partial text when the database closes right after the app', async () => {
    const file = tempDbFile();
    const { server, logs } = await startRecordedServer({ dbPath: file });
    server.fake.enqueueStream({ kind: 'stall', chunks: ['Il est '] });
    const { id } = server.db.conversations.create();
    server.db.conversations.rename(id, 'Titre');
    await until(sseEvents(await send(server, id, QUESTION)), 'delta');

    await server.app.close();
    server.db.close();

    // Already logged when the app closed: the reply wrote nothing after the database closed.
    expect(logs.streamEnds()).toHaveLength(1);
    expect(logs.streamEnds()[0]).toMatchObject({ outcome: 'interrupted', chars: 7 });
    expect(logs.errors()).toEqual([]);
    expect(reopen(file).messages.list(id)[1]).toMatchObject({
      content: 'Il est ',
      status: 'interrupted',
    });
  });

  it('writes nothing once closed when a title is being generated', async () => {
    const file = tempDbFile();
    const { server, logs } = await startRecordedServer({ dbPath: file });
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Midi.'] });
    server.fake.enqueueJson({ kind: 'hang' });
    const { id } = server.db.conversations.create();
    await until(sseEvents(await send(server, id, QUESTION)), 'done');
    await vi.waitFor(() => {
      expect(server.fake.requests.filter((request) => !request.stream)).toHaveLength(1);
    });

    await server.app.close();
    server.db.close();

    expect(logs.streamEnds()).toHaveLength(1);
    expect(logs.streamEnds()[0]).toMatchObject({ outcome: 'complete', titled: false });
    expect(logs.errors()).toEqual([]);
    const db = reopen(file);
    expect(db.conversations.get(id)?.title).toBeNull();
    expect(db.messages.list(id)[1]).toMatchObject({ content: 'Midi.', status: 'complete' });
  });

  it('stops waiting after 5 s by default, on the injected timers, for replies that ignore their abort', async () => {
    const logs = captureLogs();
    const timers = manualTimers();
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    // A model that never stops by itself, abort or not.
    const llm: LlmClient = {
      async *streamChat() {
        yield { type: 'text', text: 'Il est ' };
        await released;
      },
      complete: () => Promise.resolve(''),
    };
    const test = await buildTestApp({ ...logs.overrides, llm, timers });
    await test.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = test.app.server.address() as AddressInfo;
    for (let reply = 0; reply < 2; reply += 1) {
      const { id } = test.db.conversations.create();
      test.db.conversations.rename(id, 'Titre');
      const response = await fetch(
        `http://127.0.0.1:${String(port)}/conversations/${id}/messages`,
        {
          method: 'POST',
          headers: { ...test.authHeaders, 'content-type': 'application/json' },
          body: JSON.stringify({ content: QUESTION }),
        },
      );
      await until(sseEvents(response), 'delta');
    }
    // Each reply's idle timeout and ping.
    const replyTimers = timers.pending();
    expect(replyTimers).toBe(4);

    let closed = false;
    const closing = test.app.close().then(() => {
      closed = true;
    });
    // The deadline is armed on the injected timers.
    await vi.waitFor(() => {
      expect(timers.pending()).toBe(replyTimers + 1);
    });
    const warnings = () => logs.entries().filter((entry) => entry.level === 40);
    timers.advance(4_999);
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(false);
    expect(warnings()).toEqual([]);

    timers.advance(1);
    await closing;
    expect(logs.streamEnds()).toEqual([]);
    expect(warnings()).toMatchObject([{ pending: 2, msg: 'shutdown deadline reached' }]);

    // Released before the database closes, so that they end cleanly.
    release();
    await vi.waitFor(() => {
      expect(logs.streamEnds()).toHaveLength(2);
    });
  });
});
