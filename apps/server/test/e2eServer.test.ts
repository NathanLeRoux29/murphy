import { existsSync, readdirSync } from 'node:fs';
import { connect } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunningServer } from '../src/start.js';
import { serverVersion } from '../src/version.js';
import { localDateTime, serverTimeZone } from '../src/tools/date.js';
import {
  MAX_MEMORY_FACTS,
  TRAINING_DESCRIBE_PHASES_MESSAGE,
  type Action,
  apiErrorSchema,
  mcpServerDetailResponseSchema,
  mcpServersResponseSchema,
  type MemoryFact,
  type StreamEvent,
  type VoiceStatusResponse,
} from '@murphy/shared';
import {
  CALENDAR_CREATE_TOOL_NAME,
  CALENDAR_DELETE_TOOL_NAME,
  CALENDAR_UPDATE_TOOL_NAME,
} from '../src/tools/calendarWrite.js';
import { GREETING_MARKER, GREETING_REVIEW_INSTRUCTIONS } from '../src/greetings/instructions.js';
import { MEMORY_CARD_START } from '../src/llm/chatInstructions.js';
import { MEMORY_FULL, NOT_NOTED_SECRET } from '../src/tools/memory.js';
import {
  GMAIL_ATTACHMENT_TOOL_NAME,
  GMAIL_READ_TOOL_NAME,
  GMAIL_SEARCH_TOOL_NAME,
  GMAIL_SHOW_TOOL_NAME,
} from '../src/tools/gmailRead.js';
import { GMAIL_DRAFT_TOOL_NAME, GMAIL_SEND_TOOL_NAME } from '../src/tools/gmailWrite.js';
import { LISTS_TOOL_NAME } from '../src/tools/lists.js';
import { LISTS_DELETE_TOOL_NAME } from '../src/tools/listsDelete.js';
import { REMINDERS_TOOL_NAME } from '../src/tools/reminders.js';
import { TIMERS_TOOL_NAME } from '../src/tools/timers.js';
import { REPORT_ISSUE_SECRET, REPORT_ISSUE_TOOL_NAME } from '../src/tools/reportIssue.js';
import { FAKE_GOOGLE_OUTAGE_WORD } from './fakeGoogle.js';
import {
  E2E_ACCESS_TOKEN,
  E2E_ACTION_ASYNC_TRIGGER,
  E2E_ACTION_CHANGED_TRIGGER,
  E2E_ACTION_DISCONNECTED_TRIGGER,
  E2E_ACTION_GONE_TRIGGER,
  E2E_ACTION_OUTAGE_TRIGGER,
  E2E_ACTION_REPLY,
  E2E_ACTION_TRIGGER,
  E2E_SPOKEN_CARD_REPLY,
  E2E_SPOKEN_REPLY,
  E2E_BRIEFING_REPLY,
  E2E_ACTION_UNAVAILABLE_TRIGGER,
  E2E_ACTION_REVIEW_GONE_TRIGGER,
  E2E_BUG,
  E2E_BUG_OUTAGE_TRIGGER,
  E2E_BUG_TRIGGER,
  E2E_CALENDAR_DELAY_MS,
  E2E_GMAIL_DEVIS_REPLY,
  E2E_GMAIL_DEVIS_TRIGGER,
  E2E_GMAIL_DRAFT_BODY,
  E2E_GMAIL_DRAFT_TRIGGER,
  E2E_GMAIL_FAILED_REPLY,
  E2E_GMAIL_SEND_BODY,
  E2E_GMAIL_SEND_TRIGGER,
  E2E_GMAIL_UNREAD_REPLY,
  E2E_GMAIL_UNREAD_TRIGGER,
  E2E_GMAIL_WRITE_REPLY,
  E2E_MAIL_BATCH_ROUTE,
  E2E_CALENDAR_DISCONNECTED_REPLY,
  E2E_CALENDAR_DISCONNECTED_TRIGGER,
  E2E_CALENDAR_REPLY,
  E2E_CALENDAR_TRIGGER,
  E2E_IDEA,
  E2E_IDEA_TRIGGER,
  E2E_ISSUE_REFUSED_REPLY,
  E2E_ISSUE_REPLY,
  E2E_ISSUE_SECRET_TRIGGER,
  E2E_NOTE,
  E2E_CONVERSATION_NOT_FOUND_REPLY,
  E2E_CONVERSATION_SEARCH_REPLY,
  E2E_CONVERSATION_SEARCH_TRIGGER,
  E2E_FACT,
  E2E_FORGET_TRIGGER,
  E2E_GREETINGS,
  E2E_MEMORY_REFUSED_REPLY,
  E2E_MEMORY_REPLY,
  E2E_REMEMBER_TRIGGER,
  E2E_REPLY,
  E2E_SEARCH_DELAY_MS,
  E2E_SEARCH_FAILED_REPLY,
  E2E_SEARCH_OUTAGE_TRIGGER,
  E2E_SEARCH_REPLY,
  E2E_SEARCH_TRIGGER,
  E2E_SECRET_TRIGGER,
  E2E_STEPS_TRIGGER,
  E2E_CALENDAR_CREATE_OUTAGE_TRIGGER,
  E2E_CALENDAR_CREATE_OVERLAP_TRIGGER,
  E2E_CALENDAR_CREATE_SEVERAL_TRIGGER,
  E2E_CALENDAR_SEVERAL_REPLY,
  E2E_CALENDAR_CREATE_REPEAT_TRIGGER,
  E2E_CALENDAR_CREATE_TRIGGER,
  E2E_CALENDAR_DELETE_OCCURRENCE_TRIGGER,
  E2E_CALENDAR_DELETE_TRIGGER,
  E2E_CALENDAR_UPDATE_TRIGGER,
  E2E_CALENDAR_WRITE_REPLY,
  E2E_CALENDAR_CHANGED_WORD,
  E2E_LISTS_ADD_REPLY,
  E2E_LISTS_ADD_TRIGGER,
  E2E_LISTS_DELETE_REPLY,
  E2E_LISTS_DELETE_TRIGGER,
  E2E_REMINDER_HOUR_QUESTION,
  E2E_REMINDER_REPEAT_REPLY,
  E2E_REMINDER_REPEAT_TRIGGER,
  E2E_REMINDER_VAGUE_TRIGGER,
  E2E_SQUAT_EXERCISE_ID,
  E2E_TIMER_REPLY,
  E2E_TIMER_TRIGGER,
  E2E_TRAINING_PHASE_FOCUS,
  E2E_TRAINING_PHASES_FOCUS,
  E2E_TRAINING_PHASES_REFUSED_REPLY,
  E2E_TRAINING_PHASES_REPLY,
  E2E_TRAINING_PHASES_TRIGGER,
  E2E_TRAINING_PROGRAM_REPLY,
  E2E_TRAINING_PROGRAM_TRIGGER,
  E2E_UPDATE_TRIGGER,
  E2E_UPDATED_FACT,
  E2E_IMPORTANT_MAIL,
  E2E_IMPORTANT_MAIL_ROUTE,
  E2E_MAIL_TURN_REPLY,
  e2eGreetingsBatch,
  e2eDocumentReply,
  e2ePhotoReply,
  e2eTitle,
  startE2eServer,
} from './e2eServer.js';
import {
  E2E_MCP_CARD_REPLY,
  E2E_MCP_CREATE_TRIGGER,
  E2E_MCP_GIFTS_REPLY,
  E2E_MCP_GIFTS_TRIGGER,
  E2E_MCP_NOTE,
  E2E_MCP_REFUSED_REPLY,
  e2eMcpDoneReply,
  E2E_MCP_SCENARIO_ROUTE,
  E2E_MCP_SEARCH_REPLY,
  E2E_MCP_SEARCH_TRIGGER,
  E2E_MCP_UNKNOWN_TAG_TRIGGER,
  E2E_MCP_URL,
} from './e2eMcp.js';
import { TRAPPED_SENTENCE } from '@murphy/mcp-test-server';
import { FAKE_GITHUB_OUTAGE_WORD } from './fakeGithub.js';
import { FAKE_TRANSCRIPT } from './fakeVoice.js';
import { m4a } from './recordings.js';
import { closedPortUrl, startFakeLlm, type FakeLlm, type FakeLlmOptions } from './fakeLlm.js';
import { FAKE_SEARCH_RESULTS } from './fakeSearxng.js';
import { readSse } from './helpers.js';
import { plainJpeg } from './jpeg.js';
import {
  TEST_CHANGED_WORD,
  TEST_OUTAGE_WORD,
  TEST_SLOW_WORD,
  TEST_WRITE_TOOL_NAME,
} from './testWriteTool.js';

const silent = { write: () => undefined };

let server: (RunningServer & { dataDir: string }) | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  await server?.stop();
  server = undefined;
});

async function start(host?: string) {
  server = await startE2eServer({
    port: 0,
    loggerStream: silent,
    searchDelayMs: 0,
    ...(host === undefined ? {} : { host }),
  });
  return { server, url: `http://127.0.0.1:${String(server.port)}` };
}

function e2eTempFolders(): string[] {
  return readdirSync(tmpdir()).filter((name) => name.startsWith('murphy-e2e-'));
}

/** The text of the system message of a chat request, `''` without. */
function systemTextOf(body: unknown): string {
  const { messages } = (typeof body === 'object' && body !== null ? body : {}) as {
    messages?: { role?: unknown; content?: unknown }[];
  };
  const system = messages?.find((message) => message.role === 'system');
  return typeof system?.content === 'string' ? system.content : '';
}

/** The text of the last user message of a chat request, `''` without. */
function lastUserTextOf(body: unknown): string {
  const { messages } = (typeof body === 'object' && body !== null ? body : {}) as {
    messages?: { role?: unknown; content?: unknown }[];
  };
  const last = messages?.at(-1);
  return typeof last?.content === 'string' ? last.content : '';
}

/** An IPv4 address of this machine other than the loopback, if it has one. */
const externalAddress = Object.values(networkInterfaces())
  .flat()
  .find((info) => info?.family === 'IPv4' && !info.internal)?.address;

function connectionOutcome(host: string, port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(port, host);
    socket.once('connect', () => {
      socket.destroy();
      resolve('connected');
    });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      resolve(error.code ?? 'error');
    });
  });
}

function call(url: string, init: { method?: string; body?: unknown } = {}) {
  return fetch(url, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${E2E_ACCESS_TOKEN}`,
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

/** A `startFake` that starts the fake model as the e2e server does, and keeps it in `fakes`. */
function capturing(fakes: FakeLlm[]) {
  return async (options: FakeLlmOptions): Promise<FakeLlm> => {
    const fake = await startFakeLlm(options);
    fakes.push(fake);
    return fake;
  };
}

/**
 * Starts the e2e server and keeps its fake model, to queue answers and read its requests. Its web
 * searches answer at once, unless `searchDelay` keeps the delay the flows get.
 */
async function startWithFake({
  searchDelay = false,
  calendarDelay = false,
}: { searchDelay?: boolean; calendarDelay?: boolean } = {}): Promise<{
  fake: FakeLlm;
  url: string;
}> {
  const fakes: FakeLlm[] = [];
  server = await startE2eServer({
    port: 0,
    loggerStream: silent,
    startFake: capturing(fakes),
    ...(searchDelay ? {} : { searchDelayMs: 0 }),
    ...(calendarDelay ? {} : { calendarDelayMs: 0 }),
  });
  const [fake] = fakes;
  if (fake === undefined) throw new Error('the fake model should have started');
  return { fake, url: `http://127.0.0.1:${String(server.port)}` };
}

/** Creates a conversation, sends `content` in it and reads the whole reply. */
async function sendInNewConversation(url: string, content: string) {
  const created = await call(`${url}/conversations`, { method: 'POST', body: {} });
  const { id } = (await created.json()) as { id: string };
  return { id, ...(await sendIn(url, id, content)) };
}

/** Sends `content` in the conversation `id` and reads the whole reply. */
async function sendIn(url: string, id: string, content: string) {
  const events = await readSse(
    await call(`${url}/conversations/${id}/messages`, { method: 'POST', body: { content } }),
  );
  const text = events.flatMap((event) => (event.type === 'delta' ? [event.text] : [])).join('');
  return { events, text };
}

/** Sends `content` said aloud (`spoken: true`) in the conversation `id`, and reads the reply. */
async function sayIn(url: string, id: string, content: string) {
  const events = await readSse(
    await call(`${url}/conversations/${id}/messages`, {
      method: 'POST',
      body: { content, spoken: true },
    }),
  );
  const text = events.flatMap((event) => (event.type === 'delta' ? [event.text] : [])).join('');
  return { events, text };
}

/** Sends a photo to the e2e server, as the app does before its message; returns its id. */
async function uploadE2ePhoto(url: string): Promise<string> {
  const response = await fetch(`${url}/photos`, {
    method: 'POST',
    headers: { authorization: `Bearer ${E2E_ACCESS_TOKEN}`, 'content-type': 'image/jpeg' },
    body: new Uint8Array(plainJpeg()),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

/** Sends `content` with photos in the conversation `id` and reads the whole reply. */
async function sendWithPhotos(url: string, id: string, content: string, photos: string[]) {
  const events = await readSse(
    await call(`${url}/conversations/${id}/messages`, {
      method: 'POST',
      body: { content, photos },
    }),
  );
  const text = events.flatMap((event) => (event.type === 'delta' ? [event.text] : [])).join('');
  return { events, text };
}

/** What the fake model got back from the tool it called, in its request after the call. */
function toolResult(fake: FakeLlm): unknown {
  const followUp = fake.requests.filter((request) => request.stream)[1]?.body as {
    messages: { role: string; content: unknown }[];
  };
  return followUp.messages.find((message) => message.role === 'tool')?.content;
}

/** The tool events of a stream, in order, without their ids. */
function toolEvents(events: StreamEvent[]) {
  return events.flatMap((event) =>
    event.type === 'tool-start' || event.type === 'tool-result'
      ? [{ type: event.type, tool: event.tool, state: 'state' in event ? event.state : undefined }]
      : [],
  );
}

/** The actions a stream proposed, in order. */
function proposedActions(events: StreamEvent[]): Action[] {
  return events.flatMap((event) => (event.type === 'action-proposed' ? [event.action] : []));
}

/** The one action a stream proposed. */
function onlyAction(events: StreamEvent[]): Action {
  const [action, ...others] = proposedActions(events);
  if (action === undefined || others.length > 0) throw new Error('One action was expected.');
  return action;
}

/** The memory events of a stream, in order. */
function memoryEvents(events: StreamEvent[]) {
  return events.flatMap((event) => (event.type === 'memory' ? [event.event] : []));
}

/** The memory card, `GET /memory`. */
async function memoryCard(url: string): Promise<MemoryFact[]> {
  return ((await (await call(`${url}/memory`)).json()) as { facts: MemoryFact[] }).facts;
}

/** The last message of a conversation, as `GET /messages` gives it. */
async function lastMessage(url: string, id: string) {
  const { messages } = (await (await call(`${url}/conversations/${id}/messages`)).json()) as {
    messages: Record<string, unknown>[];
  };
  return messages.at(-1);
}

/** What the fake model got back from the memory tool, call after call, parsed. */
function memoryResults(fake: FakeLlm): unknown[] {
  return fake.requests.flatMap((request): unknown[] => {
    const body = request.body as { messages?: { role: string; content: unknown }[] };
    const last = body.messages?.at(-1);
    if (!request.stream || last?.role !== 'tool') return [];
    return [JSON.parse(String(last.content)) as unknown];
  });
}

/** The system instructions of the fake model's last reply request. */
function lastInstructions(fake: FakeLlm): string {
  const body = fake.requests.filter((request) => request.stream).at(-1)?.body as {
    messages: { role: string; content: string }[];
  };
  return body.messages.find((message) => message.role === 'system')?.content ?? '';
}

describe('e2eTitle', () => {
  it('takes the first three words of the last user message, spaces trimmed', () => {
    const body = {
      messages: [
        { role: 'system', content: 'Donne un titre.' },
        { role: 'user', content: 'premier message' },
        { role: 'assistant', content: 'réponse' },
        { role: 'user', content: '  un   deux trois quatre ' },
      ],
    };
    expect(e2eTitle(body)).toBe('Sujet : un deux trois');
  });

  it('reads the text of a message made of parts, photos beside it', () => {
    const image = { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/' } };
    const body = {
      messages: [
        { role: 'user', content: [image, { type: 'text', text: 'un deux trois quatre' }] },
      ],
    };
    expect(e2eTitle(body)).toBe('Sujet : un deux trois');
  });

  it('gives a bare « Sujet : » without a user message', () => {
    expect(e2eTitle({ messages: [{ role: 'system', content: 'x' }] })).toBe('Sujet : ');
    expect(e2eTitle('pas un objet')).toBe('Sujet : ');
  });
});

// Each test starts the real server, its database, the fake model and the fake services: under a
// second on a laptop, over 10 s on a loaded CI runner. 20 s spares them the default 5 s.
describe('startE2eServer', { timeout: 20_000 }, () => {
  it('boots the real server with an obviously fake access code, and answers /health', async () => {
    const { url } = await start();
    expect(E2E_ACCESS_TOKEN).toMatch(/test/);
    const health = await call(`${url}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      status: 'ok',
      model: 'faux-modele',
      version: serverVersion(process.env),
    });
  });

  it('speaks and listens through fake voice services: a fixed text, a short WAV', async () => {
    const { url } = await start();
    const status = (await (await call(`${url}/voice`)).json()) as VoiceStatusResponse;
    expect(status.transcription.ready).toBe(true);
    expect(status.speech).toMatchObject({
      ready: true,
      voices: ['Serena', 'Aiden'],
      voice: 'Serena',
    });

    const heard = await fetch(`${url}/voice/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${E2E_ACCESS_TOKEN}`, 'content-type': 'audio/mp4' },
      body: new Uint8Array(m4a({ seconds: 2 })),
    });
    expect(await heard.json()).toEqual({ text: FAKE_TRANSCRIPT });

    const spoken = await call(`${url}/voice/speech`, {
      method: 'POST',
      body: { text: 'Bonjour.' },
    });
    expect(spoken.headers.get('content-type')).toBe('audio/wav');
    const sound = Buffer.from(await spoken.arrayBuffer());
    expect(sound.toString('latin1', 0, 4)).toBe('RIFF');
    expect(sound.length).toBeGreaterThan(44);
  });

  it('replies with the scripted text and an automatic title, from the fake model', async () => {
    // Even with a model configured in the environment, the fake one answers.
    vi.stubEnv('LLM_BASE_URL', await closedPortUrl());
    vi.stubEnv('LLM_API_KEY', 'not-used');
    const { url } = await start();
    const created = await call(`${url}/conversations`, { method: 'POST', body: {} });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };

    const reply = await call(`${url}/conversations/${id}/messages`, {
      method: 'POST',
      body: { content: 'Parle-moi des volcans actifs, stp' },
    });
    const events = await readSse(reply);
    const text = events.flatMap((event) => (event.type === 'delta' ? [event.text] : [])).join('');
    expect(text).toBe(E2E_REPLY);
    expect(events).toContainEqual({ type: 'title', title: 'Sujet : Parle-moi des volcans' });
  });

  it('prepares the greetings of the day in the background, and serves them', async () => {
    const { url } = await start();
    const today = new Date().toISOString().slice(0, 10);
    // The answer never waits for the model: an empty list may come first.
    const first = await call(`${url}/greetings?date=${today}`);
    expect(first.status).toBe(200);
    let greetings: { period: string; title: string; subtitle: string }[] = [];
    await vi.waitFor(async () => {
      const response = await call(`${url}/greetings?date=${today}`);
      expect(response.status).toBe(200);
      greetings = ((await response.json()) as { greetings: typeof greetings }).greetings;
      expect(greetings).toHaveLength(E2E_GREETINGS.length);
    });
    const expected = (JSON.parse(e2eGreetingsBatch()) as { greetings: typeof greetings }).greetings;
    expect(greetings).toEqual(expected);
  });

  it('recognizes the review of the greetings as a greeting request, and answers it a batch', async () => {
    const { fake, url } = await startWithFake();
    const today = new Date().toISOString().slice(0, 10);
    await vi.waitFor(async () => {
      const response = await call(`${url}/greetings?date=${today}`);
      expect(response.status).toBe(200);
      const { greetings } = (await response.json()) as { greetings: unknown[] };
      expect(greetings).toHaveLength(E2E_GREETINGS.length);
    });
    // Two json calls for the day: the generation, and its review. Both carry the marker, and both
    // got a batch: the review came back with one, or no batch would be served.
    const jsonRequests = fake.requests.filter((request) => !request.stream);
    expect(jsonRequests.length).toBeGreaterThanOrEqual(2);
    for (const request of jsonRequests) {
      expect(JSON.stringify(request.body)).toContain(GREETING_MARKER);
    }
    const reviews = jsonRequests.filter(
      (request) => systemTextOf(request.body) === GREETING_REVIEW_INSTRUCTIONS,
    );
    expect(reviews).toHaveLength(1);
    // La relecture ne voit que les phrases : la fiche mémoire n'est pas dans sa demande.
    const reviewPrompt = lastUserTextOf(reviews[0]?.body);
    expect(reviewPrompt).not.toContain(MEMORY_CARD_START);
    expect(reviewPrompt).toContain('{"greetings":[');
  });

  it('offers the model the agenda, the writes of Gmail, the search in the conversations, the memory, the web search, the page reading, the issue report and the test write tools', async () => {
    const { fake, url } = await startWithFake();

    await sendInNewConversation(url, 'Cherche des crêpes');

    const first = fake.requests.find((request) => request.stream)?.body as {
      tools: { function: { name: string } }[];
    };
    expect(first.tools.map((tool) => tool.function.name)).toEqual([
      'datetime',
      'calculate',
      'search_conversations',
      'memory',
      'lists',
      'lists_delete',
      'reminders',
      'timers',
      'training_read',
      'exercise_search',
      'training_program_propose',
      'training_week_propose',
      'training_phases_describe',
      'training_session_change',
      'training_log',
      'training_pain_update',
      'calendar_events',
      CALENDAR_CREATE_TOOL_NAME,
      CALENDAR_UPDATE_TOOL_NAME,
      CALENDAR_DELETE_TOOL_NAME,
      GMAIL_SEARCH_TOOL_NAME,
      GMAIL_READ_TOOL_NAME,
      GMAIL_ATTACHMENT_TOOL_NAME,
      GMAIL_SHOW_TOOL_NAME,
      'gmail_draft',
      'gmail_send',
      'gmail_organize',
      'web_search',
      'read_page',
      REPORT_ISSUE_TOOL_NAME,
      TEST_WRITE_TOOL_NAME,
    ]);
  });

  it('a message asking for a web search: the fake model searches, then cites the first result', async () => {
    // Even with a SearXNG configured in the environment, the fake one answers.
    vi.stubEnv('SEARXNG_URL', 'http://127.0.0.1:9');
    const { fake, url } = await startWithFake();

    const { id, events, text } = await sendInNewConversation(
      url,
      `Stp, ${E2E_SEARCH_TRIGGER.toUpperCase()} une recette de crêpes`,
    );

    // The search ran on the fake SearXNG: its two results are the sources, in its order.
    const [first, second] = FAKE_SEARCH_RESULTS;
    expect(events).toContainEqual({
      type: 'sources',
      sources: [
        { number: 1, url: first?.url, title: first?.title, site: 'recettes.exemple.test' },
        { number: 2, url: second?.url, title: second?.title, site: 'villefictive.exemple.test' },
      ],
    });
    expect(text).toBe(E2E_SEARCH_REPLY);
    expect(text).toContain('[1]');
    expect(text).not.toContain('[2]');
    // The model got the search results, the first page read in full by the fake reader.
    expect(JSON.stringify(toolResult(fake))).toContain(
      `Texte fictif de la page ${first?.url ?? ''}.`,
    );

    // Saved with the cited source only.
    const messages = (await (await call(`${url}/conversations/${id}/messages`)).json()) as {
      messages: { role: string; content: string; sources?: unknown }[];
    };
    const saved = messages.messages.at(-1);
    expect(saved).toMatchObject({ role: 'assistant', content: E2E_SEARCH_REPLY });
    expect(saved?.sources).toEqual([
      { number: 1, url: first?.url, title: first?.title, site: 'recettes.exemple.test' },
    ]);
  });

  it('a message asking to take its time, a search included: the fake model reads the clock first, then searches the web, then cites the first result', async () => {
    const { url } = await startWithFake();

    const { events, text } = await sendInNewConversation(
      url,
      `${E2E_STEPS_TRIGGER.toUpperCase()} et ${E2E_SEARCH_TRIGGER} une recette de crêpes`,
    );

    // Two steps, one after the other: the clock, too quick for the status line, then the search.
    expect(toolEvents(events)).toEqual([
      { type: 'tool-start', tool: 'datetime', state: undefined },
      { type: 'tool-result', tool: 'datetime', state: 'done' },
      { type: 'tool-start', tool: 'web_search', state: undefined },
      { type: 'tool-result', tool: 'web_search', state: 'done' },
    ]);
    const searching = events.flatMap((event) =>
      event.type === 'tool-start' && event.tool === 'web_search' ? [event.label] : [],
    );
    expect(searching).toHaveLength(1);
    expect(searching[0]).toContain('« recette de crêpes »');
    expect(text).toBe(E2E_SEARCH_REPLY);
    expect(events.some((event) => event.type === 'sources')).toBe(true);
  });

  it(`a web search takes ${String(E2E_SEARCH_DELAY_MS)} ms by default: the status line stays long enough for the flows to see it`, async () => {
    const { url } = await startWithFake({ searchDelay: true });
    const started = performance.now();

    const { text } = await sendInNewConversation(
      url,
      `${E2E_SEARCH_TRIGGER} une recette de crêpes`,
    );

    expect(performance.now() - started).toBeGreaterThanOrEqual(E2E_SEARCH_DELAY_MS);
    expect(text).toBe(E2E_SEARCH_REPLY);
  });

  it(`reading the agenda takes ${String(E2E_CALENDAR_DELAY_MS)} ms by default: the status line stays long enough for the flows to see it`, async () => {
    const { url } = await startWithFake({ calendarDelay: true });
    const started = performance.now();

    const { text } = await sendInNewConversation(url, `Dis, ${E2E_CALENDAR_TRIGGER} ?`);

    expect(performance.now() - started).toBeGreaterThanOrEqual(E2E_CALENDAR_DELAY_MS);
    expect(text).toBe(E2E_CALENDAR_REPLY);
  });

  it('a web search while SearXNG is down: the step fails, and the fake model says so, citing nothing', async () => {
    const { fake, url } = await startWithFake();

    const { events, text } = await sendInNewConversation(
      url,
      `Stp, ${E2E_SEARCH_OUTAGE_TRIGGER.toUpperCase()} : une recette de crêpes`,
    );

    expect(toolEvents(events)).toEqual([
      { type: 'tool-start', tool: 'web_search', state: undefined },
      { type: 'tool-result', tool: 'web_search', state: 'failed' },
    ]);
    expect(text).toBe(E2E_SEARCH_FAILED_REPLY);
    expect(events.some((event) => event.type === 'sources')).toBe(false);
    expect(JSON.parse(String(toolResult(fake)))).toMatchObject({ ok: false });
  });

  /** The ids of the calendars the fake Google holds: none may reach the model. */
  const GOOGLE_CALENDAR_IDS = [
    'proprietaire@exemple.test',
    'famille@group.calendar.exemple.test',
    'anniversaires@group.v.calendar.exemple.test',
  ];

  it('a message asking about tomorrow: the fake model reads the agenda and lists it, agenda named', async () => {
    const { fake, url } = await startWithFake();

    const { events, text } = await sendInNewConversation(
      url,
      `Dis, ${E2E_CALENDAR_TRIGGER.toUpperCase()} ?`,
    );

    expect(toolEvents(events)).toEqual([
      { type: 'tool-start', tool: 'calendar_events', state: undefined },
      { type: 'tool-result', tool: 'calendar_events', state: 'done' },
    ]);
    expect(text).toBe(E2E_CALENDAR_REPLY);
    const result = JSON.parse(String(toolResult(fake))) as {
      ok: boolean;
      value: { events: { untrustedTitle: string }[] };
    };
    expect(result.ok).toBe(true);
    expect(result.value.events.map((event) => event.untrustedTitle)).toEqual(
      expect.arrayContaining(['Musculation', 'Repas de famille']),
    );
    // The owner's decision: never a Google id of a calendar, not even an address — in the tool
    // result and in everything else the fake model received.
    const seen = JSON.stringify(result);
    for (const id of GOOGLE_CALENDAR_IDS) expect(seen).not.toContain(id);
    expect(seen).not.toContain('@');
    const received = fake.requests.map((request) => JSON.stringify(request.body)).join('\n');
    for (const id of GOOGLE_CALENDAR_IDS) expect(received).not.toContain(id);
    expect(received).not.toContain('@exemple.test');
  });

  it('a disconnected agenda: the step fails, and the fake model sends back to the PC', async () => {
    const fakes: FakeLlm[] = [];
    server = await startE2eServer({
      port: 0,
      loggerStream: silent,
      searchDelayMs: 0,
      startFake: capturing(fakes),
      googleDisconnected: true,
    });
    const [fake] = fakes;
    if (fake === undefined) throw new Error('the fake model should have started');
    const url = `http://127.0.0.1:${String(server.port)}`;

    const { events, text } = await sendInNewConversation(
      url,
      `Dis, ${E2E_CALENDAR_DISCONNECTED_TRIGGER.toUpperCase()} ?`,
    );

    expect(toolEvents(events)).toEqual([
      { type: 'tool-start', tool: 'calendar_events', state: undefined },
      { type: 'tool-result', tool: 'calendar_events', state: 'failed' },
    ]);
    expect(text).toBe(E2E_CALENDAR_DISCONNECTED_REPLY);
    expect(JSON.parse(String(toolResult(fake)))).toMatchObject({ ok: false });
  });

  /** The card of the mails a stream carried, with the result of `gmail_show`. */
  function mailCard(events: StreamEvent[]) {
    const shown = events.find(
      (event) => event.type === 'tool-result' && event.tool === GMAIL_SHOW_TOOL_NAME,
    );
    return shown?.type === 'tool-result' ? shown.mail : undefined;
  }

  it(`${E2E_GMAIL_DEVIS_TRIGGER}: the fake model searches, reads the thread and its PDF, then shows the mail`, async () => {
    const { fake, url } = await startWithFake();

    const { events, text } = await sendInNewConversation(
      url,
      `Tu peux ${E2E_GMAIL_DEVIS_TRIGGER.toUpperCase()} de la menuiserie ?`,
    );

    expect(toolEvents(events)).toEqual([
      { type: 'tool-start', tool: GMAIL_SEARCH_TOOL_NAME, state: undefined },
      { type: 'tool-result', tool: GMAIL_SEARCH_TOOL_NAME, state: 'done' },
      { type: 'tool-start', tool: GMAIL_READ_TOOL_NAME, state: undefined },
      { type: 'tool-result', tool: GMAIL_READ_TOOL_NAME, state: 'done' },
      { type: 'tool-start', tool: GMAIL_ATTACHMENT_TOOL_NAME, state: undefined },
      { type: 'tool-result', tool: GMAIL_ATTACHMENT_TOOL_NAME, state: 'done' },
      { type: 'tool-start', tool: GMAIL_SHOW_TOOL_NAME, state: undefined },
      { type: 'tool-result', tool: GMAIL_SHOW_TOOL_NAME, state: 'done' },
    ]);
    const labels = events.flatMap((event) => (event.type === 'tool-result' ? [event.label] : []));
    expect(labels.slice(1, 3)).toEqual([
      'a lu le mail « Devis cuisine – réf. 2026-118 »',
      'a lu la pièce jointe devis-cuisine.pdf',
    ]);
    expect(text).toBe(E2E_GMAIL_DEVIS_REPLY);
    expect(mailCard(events)).toEqual({
      mails: [
        expect.objectContaining({
          id: 'm-devis-1',
          from: 'Menuiserie Exemple',
          subject: 'Devis cuisine – réf. 2026-118',
          attachment: true,
          url: expect.stringMatching(
            /^https:\/\/mail\.google\.com\/mail\/.*#all\/t-devis$/,
          ) as unknown,
        }),
      ],
    });
    // The PDF joined was read as a document: its text reached the model, under an untrusted key.
    const received = fake.requests.map((request) => JSON.stringify(request.body)).join('\n');
    expect(received).toContain('4 820');
    // The links carry the address of the account: they never reach the model.
    expect(received).not.toContain('mail.google.com');
  });

  it(`${E2E_GMAIL_UNREAD_TRIGGER}: the fake model searches the unread mails and shows them in a list, still unread`, async () => {
    const { url } = await startWithFake();

    const { events, text } = await sendInNewConversation(
      url,
      `Stp ${E2E_GMAIL_UNREAD_TRIGGER.toUpperCase()}`,
    );

    expect(toolEvents(events).map(({ tool }) => tool)).toEqual([
      GMAIL_SEARCH_TOOL_NAME,
      GMAIL_SEARCH_TOOL_NAME,
      GMAIL_SHOW_TOOL_NAME,
      GMAIL_SHOW_TOOL_NAME,
    ]);
    expect(text).toBe(E2E_GMAIL_UNREAD_REPLY);
    const card = mailCard(events);
    expect(card?.mails.map(({ id }) => id)).toEqual([
      'm-diner',
      'm-releve',
      'm-sorties',
      'm-piege',
    ]);
    expect(card?.mails.every(({ unread }) => unread)).toBe(true);

    // Read again: the mails are still unread, nothing marked them.
    const again = await sendInNewConversation(url, E2E_GMAIL_UNREAD_TRIGGER);
    expect(mailCard(again.events)?.mails.every(({ unread }) => unread)).toBe(true);
  });

  it(`${E2E_GMAIL_DEVIS_TRIGGER} on a lost connection: the search fails, and the fake model sends back to the PC`, async () => {
    server = await startE2eServer({
      port: 0,
      loggerStream: silent,
      searchDelayMs: 0,
      googleDisconnected: true,
    });
    const url = `http://127.0.0.1:${String(server.port)}`;

    const { events, text } = await sendInNewConversation(url, E2E_GMAIL_DEVIS_TRIGGER);

    expect(toolEvents(events)).toEqual([
      { type: 'tool-start', tool: GMAIL_SEARCH_TOOL_NAME, state: undefined },
      { type: 'tool-result', tool: GMAIL_SEARCH_TOOL_NAME, state: 'failed' },
    ]);
    expect(text).toBe(E2E_GMAIL_FAILED_REPLY);
  });

  it(`${E2E_GMAIL_SEND_TRIGGER}: the fake model proposes a reply in the thread of the quote, and the owner sends it`, async () => {
    const { url } = await startWithFake();

    const { id, events, text } = await sendInNewConversation(
      url,
      `Stp ${E2E_GMAIL_SEND_TRIGGER.toUpperCase()} de la menuiserie`,
    );

    expect(text).toBe(E2E_GMAIL_WRITE_REPLY);
    const action = onlyAction(events);
    expect(action.tool).toBe(GMAIL_SEND_TOOL_NAME);
    expect(action.state).toBe('pending');
    // The server answers the sender of the quote alone, in its thread, with its subject.
    expect(action.proposal.mail).toEqual({
      kind: 'send',
      to: [{ name: 'Menuiserie Exemple', address: 'devis@menuiserie.exemple.test' }],
      cc: [],
      subject: 'Re: Devis cuisine – réf. 2026-118',
      body: E2E_GMAIL_SEND_BODY,
      thread: { subject: 'Devis cuisine – réf. 2026-118', count: 2 },
    });

    const decided = await call(`${url}/actions/${action.id}/decision`, {
      method: 'POST',
      body: { decision: 'confirm' },
    });
    expect(await decided.json()).toMatchObject({
      state: 'done',
      result: { label: 'Envoyé', url: expect.stringMatching(/#all\/t-devis$/) as unknown },
    });
    expect(await lastMessage(url, id)).toMatchObject({
      actions: [{ id: action.id, state: 'done' }],
    });
  });

  it(`${E2E_GMAIL_DRAFT_TRIGGER}: the fake model proposes a draft of a reply to Claire, and the owner saves it`, async () => {
    const { url } = await startWithFake();

    const { events, text } = await sendInNewConversation(
      url,
      `Tu peux ${E2E_GMAIL_DRAFT_TRIGGER.toUpperCase()} ?`,
    );

    expect(text).toBe(E2E_GMAIL_WRITE_REPLY);
    const action = onlyAction(events);
    expect(action.tool).toBe(GMAIL_DRAFT_TOOL_NAME);
    expect(action.proposal.mail).toEqual({
      kind: 'draft',
      to: [{ name: 'Claire', address: 'claire@exemple.test' }],
      cc: [],
      subject: 'Re: Dîner samedi ?',
      body: E2E_GMAIL_DRAFT_BODY,
      thread: { subject: 'Dîner samedi ?', count: 1 },
    });

    const decided = await call(`${url}/actions/${action.id}/decision`, {
      method: 'POST',
      body: { decision: 'confirm' },
    });
    expect(await decided.json()).toMatchObject({
      state: 'done',
      result: { label: 'Brouillon enregistré dans Gmail' },
    });
    // Nothing was sent: the mail answered is still unread.
    const unread = await sendInNewConversation(url, E2E_GMAIL_UNREAD_TRIGGER);
    expect(mailCard(unread.events)?.mails.find(({ id }) => id === 'm-diner')?.unread).toBe(true);
  });

  it('a message asking to search the conversations: the fake model finds an earlier one, and cites it', async () => {
    const { url } = await startWithFake();
    const earlier = await sendInNewConversation(url, `${E2E_SEARCH_TRIGGER} une recette de crêpes`);

    const { id, events, text } = await sendInNewConversation(
      url,
      `Stp, ${E2E_CONVERSATION_SEARCH_TRIGGER.toUpperCase()} : les crêpes ?`,
    );

    expect(text).toBe(E2E_CONVERSATION_SEARCH_REPLY);
    expect(text).toContain('[1]');
    const earlierMessages = (await (
      await call(`${url}/conversations/${earlier.id}/messages`)
    ).json()) as { messages: { id: string; createdAt: string }[] };
    const question = earlierMessages.messages[0];
    const source = {
      kind: 'conversation',
      number: 1,
      conversationId: earlier.id,
      messageId: question?.id,
      title: 'Sujet : cherche sur internet',
      date: question?.createdAt,
    };
    expect(events).toContainEqual({ type: 'sources', sources: [source] });
    const messages = (await (await call(`${url}/conversations/${id}/messages`)).json()) as {
      messages: { role: string; content: string; sources?: unknown }[];
    };
    expect(messages.messages.at(-1)).toMatchObject({
      role: 'assistant',
      content: E2E_CONVERSATION_SEARCH_REPLY,
      sources: [source],
    });
  });

  it('a search in the conversations that finds nothing: the fake model says so, citing nothing', async () => {
    const { url } = await startWithFake();

    const { events, text } = await sendInNewConversation(url, E2E_CONVERSATION_SEARCH_TRIGGER);

    expect(text).toBe(E2E_CONVERSATION_NOT_FOUND_REPLY);
    expect(events.some((event) => event.type === 'sources')).toBe(false);
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'tool-result', tool: 'search_conversations', state: 'done' }),
    );
  });

  it('a message asking to remember: Murphy saves the fact without bubble, streams it, keeps it with the reply and on the card', async () => {
    const { url } = await startWithFake();

    const { id, events, text } = await sendInNewConversation(
      url,
      `Stp, ${E2E_REMEMBER_TRIGGER.toUpperCase()} j'adore les crêpes`,
    );

    expect(text).toBe(E2E_MEMORY_REPLY);
    const card = await memoryCard(url);
    expect(card).toEqual([
      expect.objectContaining({ text: E2E_FACT, origin: 'said', conversationId: id }),
    ]);
    const saved = { kind: 'saved', factId: card[0]?.id, text: E2E_FACT, undone: false };
    expect(memoryEvents(events)).toEqual([expect.objectContaining(saved)]);
    expect(events.some((event) => event.type === 'tool-start')).toBe(false);
    expect(await lastMessage(url, id)).toMatchObject({
      role: 'assistant',
      content: E2E_MEMORY_REPLY,
      memory: memoryEvents(events),
    });
  });

  it('the card reaches the model with the next message, under short refs, as data', async () => {
    const { fake, url } = await startWithFake();
    const { id } = await sendInNewConversation(url, E2E_REMEMBER_TRIGGER);

    await sendIn(url, id, 'Et sinon ?');

    const instructions = lastInstructions(fake);
    expect(instructions).toContain(`{"ref":"f1","origin":"said","untrustedText":"${E2E_FACT}"}`);
    expect(instructions).not.toContain(String((await memoryCard(url))[0]?.id));
  });

  it('messages asking to update, then to forget: Murphy rewrites the fact, then forgets it', async () => {
    const { url } = await startWithFake();
    const { id } = await sendInNewConversation(url, E2E_REMEMBER_TRIGGER);
    const [fact] = await memoryCard(url);

    const updated = await sendIn(url, id, E2E_UPDATE_TRIGGER);
    expect(updated.text).toBe(E2E_MEMORY_REPLY);
    expect(memoryEvents(updated.events)).toEqual([
      expect.objectContaining({
        kind: 'updated',
        factId: fact?.id,
        text: E2E_UPDATED_FACT,
        previous: E2E_FACT,
      }),
    ]);
    expect(await memoryCard(url)).toEqual([
      expect.objectContaining({ id: fact?.id, text: E2E_UPDATED_FACT }),
    ]);

    const forgotten = await sendIn(url, id, E2E_FORGET_TRIGGER);
    expect(forgotten.text).toBe(E2E_MEMORY_REPLY);
    expect(memoryEvents(forgotten.events)).toEqual([
      expect.objectContaining({ kind: 'forgotten', factId: fact?.id, text: E2E_UPDATED_FACT }),
    ]);
    expect(await memoryCard(url)).toEqual([]);
    expect(await lastMessage(url, id)).toMatchObject({ memory: memoryEvents(forgotten.events) });
  });

  it('a full card: the fake model is refused, then replaces the first fact, both changes streamed', async () => {
    const { fake, url } = await startWithFake();
    for (let index = 1; index <= MAX_MEMORY_FACTS; index += 1) {
      const added = await call(`${url}/memory`, {
        method: 'POST',
        body: { text: `Fait numéro ${String(index)}` },
      });
      expect(added.status).toBe(201);
    }
    const oldest = (await memoryCard(url)).at(-1);

    const { id, events, text } = await sendInNewConversation(url, E2E_REMEMBER_TRIGGER);

    expect(text).toBe(E2E_MEMORY_REPLY);
    expect(memoryResults(fake)).toEqual([
      { ok: false, error: MEMORY_FULL },
      { ok: true, value: { saved: `f${String(MAX_MEMORY_FACTS + 1)}`, forgotten: 'f1' } },
    ]);
    const card = await memoryCard(url);
    expect(card).toHaveLength(MAX_MEMORY_FACTS);
    expect(card[0]).toMatchObject({ text: E2E_FACT, conversationId: id });
    expect(card.some((fact) => fact.id === oldest?.id)).toBe(false);
    expect(memoryEvents(events)).toEqual([
      expect.objectContaining({
        kind: 'forgotten',
        factId: oldest?.id,
        text: 'Fait numéro 1',
        reason: 'make_room',
        replacedBy: card[0]?.id,
      }),
      expect.objectContaining({ kind: 'saved', factId: card[0]?.id, text: E2E_FACT }),
    ]);
    expect(await lastMessage(url, id)).toMatchObject({ memory: memoryEvents(events) });
  });

  it('a message giving a secret: the memory refuses it, and the fake model says it did not note it', async () => {
    const { fake, url } = await startWithFake();

    const { id, events, text } = await sendInNewConversation(url, E2E_SECRET_TRIGGER);

    expect(text).toBe(E2E_MEMORY_REFUSED_REPLY);
    expect(memoryResults(fake)).toEqual([{ ok: false, error: NOT_NOTED_SECRET }]);
    expect(memoryEvents(events)).toEqual([]);
    expect(await memoryCard(url)).toEqual([]);
    expect(await lastMessage(url, id)).not.toHaveProperty('memory');
  });

  it('a message asking to add an event: the fake model reads the day, proposes the creation, and the owner creates it', async () => {
    const { url } = await startWithFake();
    const { id, events, text } = await sendInNewConversation(
      url,
      `Stp, ${E2E_CALENDAR_CREATE_TRIGGER}`,
    );

    expect(text).toBe(E2E_CALENDAR_WRITE_REPLY);
    const action = onlyAction(events);
    expect(action.tool).toBe(CALENDAR_CREATE_TOOL_NAME);
    expect(action.state).toBe('pending');
    // The card is a creation, with the calendar named and its color, and the writable calendars.
    expect(action.proposal.calendar).toMatchObject({
      operation: 'create',
      event: {
        title: 'Garagiste',
        start: '2026-01-15T10:30',
        end: '2026-01-15T11:30',
        allDay: false,
        calendar: { name: 'Agenda principal', primary: true },
      },
      timeZone: 'Europe/Paris',
    });
    expect(action.proposal.calendar?.overlaps).toBeUndefined();
    // No Google id reaches what the model chose, only the references; the server keeps its own
    // under its key, for the run.
    expect(JSON.stringify({ ...action.args, google: undefined })).not.toContain('@exemple.test');

    const decided = await call(`${url}/actions/${action.id}/decision`, {
      method: 'POST',
      body: { decision: 'confirm' },
    });
    expect(await decided.json()).toMatchObject({
      state: 'done',
      result: { label: 'Événement créé', url: expect.stringContaining('https://') as unknown },
    });
    // The messages of the conversation show it, for an app that reloads.
    expect(await lastMessage(url, id)).toMatchObject({
      actions: [{ id: action.id, state: 'done' }],
    });
  });

  it('a message asking for three events: the fake model proposes three cards in one step, the second citing the first', async () => {
    const { url } = await startWithFake();
    const { id, events, text } = await sendInNewConversation(
      url,
      `Stp, ${E2E_CALENDAR_CREATE_SEVERAL_TRIGGER} vendredi`,
    );

    expect(text).toBe(E2E_CALENDAR_SEVERAL_REPLY);
    const actions = proposedActions(events);
    expect(actions.map(({ proposal }) => proposal.calendar?.event.title)).toEqual([
      'Garagiste',
      'Dentiste',
      'Sport',
    ]);
    expect(actions[0]?.proposal.calendar?.overlaps).toBeUndefined();
    expect(actions[1]?.proposal.calendar?.overlaps).toEqual({
      count: 1,
      items: [
        { title: 'Garagiste (proposition 1)', start: '2026-01-23T14:00', end: '2026-01-23T15:00' },
      ],
    });
    expect(actions[2]?.proposal.calendar?.overlaps).toBeUndefined();
    // Every card is created in turn; the message keeps them in order.
    for (const action of actions) {
      const decided = await call(`${url}/actions/${action.id}/decision`, {
        method: 'POST',
        body: { decision: 'confirm' },
      });
      expect(await decided.json()).toMatchObject({ state: 'done' });
    }
    expect(await lastMessage(url, id)).toMatchObject({
      actions: actions.map(({ id: actionId }) => ({ id: actionId, state: 'done' })),
    });

    // A second pass finds the day as the first one did: what it created is forgotten.
    const again = await sendInNewConversation(url, E2E_CALENDAR_CREATE_SEVERAL_TRIGGER);
    const [first] = proposedActions(again.events);
    expect(first?.proposal.calendar?.overlaps).toBeUndefined();
  });

  it('a creation that overlaps: the card says what it would cross, and never blocks it', async () => {
    const { url } = await startWithFake();
    const { events } = await sendInNewConversation(
      url,
      `Stp, ${E2E_CALENDAR_CREATE_OVERLAP_TRIGGER}`,
    );
    const action = onlyAction(events);
    expect(action.proposal.calendar?.overlaps).toMatchObject({
      count: 1,
      items: [{ title: 'Musculation', start: '2026-01-15T09:00', end: '2026-01-15T10:00' }],
    });
    expect(
      await (
        await call(`${url}/actions/${action.id}/decision`, {
          method: 'POST',
          body: { decision: 'confirm' },
        })
      ).json(),
    ).toMatchObject({ state: 'done' });
  });

  it('a creation that repeats: the card says the repetition, and the overlaps of its first occurrences', async () => {
    const { url } = await startWithFake();
    const { events } = await sendInNewConversation(
      url,
      `Stp, ${E2E_CALENDAR_CREATE_REPEAT_TRIGGER}`,
    );
    const action = onlyAction(events);
    expect(action.args['repeat']).toEqual({ frequency: 'weekly' });
    expect(action.proposal.calendar).toMatchObject({
      operation: 'create',
      event: { title: 'Sport', start: '2026-01-15T18:00', end: '2026-01-15T21:30' },
      recurrence: 'Chaque semaine, le jeudi · sans fin',
      overlaps: {
        count: 1,
        items: [
          { title: 'Réunion de quartier', start: '2026-01-15T18:00', end: '2026-01-15T19:00' },
        ],
      },
    });
    expect(
      await (
        await call(`${url}/actions/${action.id}/decision`, {
          method: 'POST',
          body: { decision: 'confirm' },
        })
      ).json(),
    ).toMatchObject({ state: 'done' });
  });

  it('a creation whose first write breaks down: the retry creates it, once', async () => {
    const { url } = await startWithFake();
    const { events } = await sendInNewConversation(
      url,
      `Stp, ${E2E_CALENDAR_CREATE_OUTAGE_TRIGGER}`,
    );
    const action = onlyAction(events);
    const decide = (decision: string) =>
      call(`${url}/actions/${action.id}/decision`, { method: 'POST', body: { decision } });

    expect(await (await decide('confirm')).json()).toMatchObject({
      state: 'failed',
      failure: 'outage',
    });
    expect(await (await decide('confirm')).json()).toMatchObject({
      state: 'done',
      result: { label: 'Événement créé', url: expect.any(String) as unknown },
    });
  });

  it('a message asking to move an event later: the card says what changes, and the owner applies it', async () => {
    const { url } = await startWithFake();
    const { events } = await sendInNewConversation(url, `Stp, ${E2E_CALENDAR_UPDATE_TRIGGER}`);
    const action = onlyAction(events);
    expect(action.tool).toBe(CALENDAR_UPDATE_TOOL_NAME);
    expect(action.proposal.calendar).toMatchObject({
      operation: 'update',
      event: { title: 'Natation', start: '2026-01-22T11:00', end: '2026-01-22T12:00' },
      before: { start: '2026-01-22T09:00', end: '2026-01-22T10:00' },
    });

    expect(
      await (
        await call(`${url}/actions/${action.id}/decision`, {
          method: 'POST',
          body: { decision: 'confirm' },
        })
      ).json(),
    ).toMatchObject({
      state: 'done',
      result: { label: 'Événement modifié' },
    });
  });

  it('a change refused because the event moved elsewhere: « Revoir » reopens it, and the retry applies it', async () => {
    const { url } = await startWithFake();
    const { events } = await sendInNewConversation(
      url,
      `Stp, ${E2E_CALENDAR_UPDATE_TRIGGER} ${E2E_CALENDAR_CHANGED_WORD}`,
    );
    const action = onlyAction(events);
    const decide = (decision: string) =>
      call(`${url}/actions/${action.id}/decision`, { method: 'POST', body: { decision } });

    expect(await (await decide('confirm')).json()).toMatchObject({
      state: 'failed',
      failure: 'changed',
    });
    const reviewed = (await (await decide('review')).json()) as Record<string, unknown>;
    expect(reviewed).toMatchObject({ state: 'pending' });
    expect(await (await decide('confirm')).json()).toMatchObject({
      state: 'done',
      result: { label: 'Événement modifié' },
    });
  });

  it('a message asking to delete the holidays: the card recalls them in full, and the owner deletes them', async () => {
    const { url } = await startWithFake();
    const { events } = await sendInNewConversation(url, `Stp, ${E2E_CALENDAR_DELETE_TRIGGER}`);
    const action = onlyAction(events);
    expect(action.tool).toBe(CALENDAR_DELETE_TOOL_NAME);
    expect(action.proposal.calendar).toMatchObject({
      operation: 'delete',
      event: { title: 'Vacances à la mer', start: '2026-01-16', end: '2026-01-17', allDay: true },
    });

    expect(
      await (
        await call(`${url}/actions/${action.id}/decision`, {
          method: 'POST',
          body: { decision: 'confirm' },
        })
      ).json(),
    ).toMatchObject({
      state: 'done',
      result: { label: 'Événement supprimé' },
    });
  });

  it('a message asking to delete one occurrence of the workshop: the card offers the scope', async () => {
    const { url } = await startWithFake();
    const { events } = await sendInNewConversation(
      url,
      `Stp, ${E2E_CALENDAR_DELETE_OCCURRENCE_TRIGGER}`,
    );
    const action = onlyAction(events);
    expect(action.proposal.calendar).toMatchObject({
      operation: 'delete',
      event: { title: 'Atelier', start: '2026-01-15T14:00', end: '2026-01-15T15:00' },
      recurrence: 'Chaque semaine, le jeudi',
      scope: 'one',
    });

    expect(
      await (
        await call(`${url}/actions/${action.id}/decision`, {
          method: 'POST',
          body: { decision: 'confirm' },
        })
      ).json(),
    ).toMatchObject({ state: 'done', result: { label: 'Événement supprimé' } });
  });

  it('a message said aloud: a short reply to be heard, and the next written message the usual one', async () => {
    const { url } = await startWithFake();
    const { id } = await sendInNewConversation(url, 'Bonjour');

    expect((await sayIn(url, id, 'Bonjour Murphy')).text).toBe(E2E_SPOKEN_REPLY);
    expect((await sendIn(url, id, 'Et maintenant ?')).text).toBe(E2E_REPLY);
  });

  it('a note asked aloud: the card, and a reply that sums it up and asks « Je confirme ? »', async () => {
    const { url } = await startWithFake();
    const { id } = await sendInNewConversation(url, 'Bonjour');

    const { events, text } = await sayIn(url, id, `Stp, ${E2E_ACTION_TRIGGER}`);

    expect(text).toBe(E2E_SPOKEN_CARD_REPLY);
    expect(text.endsWith('Je confirme ?')).toBe(true);
    expect(onlyAction(events).state).toBe('pending');
  });

  it('a message asking for a note: Murphy proposes it on a card, nothing done, then the owner confirms it', async () => {
    const { url } = await startWithFake();

    const { id, events, text } = await sendInNewConversation(url, `Stp, ${E2E_ACTION_TRIGGER}`);

    expect(text).toBe(E2E_ACTION_REPLY);
    const proposed = proposedActions(events);
    expect(proposed).toEqual([
      {
        id: expect.any(String) as unknown,
        tool: TEST_WRITE_TOOL_NAME,
        state: 'pending',
        proposal: { title: `Note : ${E2E_NOTE.title}`, detail: E2E_NOTE.body },
        args: E2E_NOTE,
      },
    ]);
    expect(events.some((event) => event.type === 'tool-start')).toBe(false);
    expect(await lastMessage(url, id)).toMatchObject({ actions: proposed });

    const action = onlyAction(events);
    const decided = await call(`${url}/actions/${action.id}/decision`, {
      method: 'POST',
      body: { decision: 'confirm' },
    });
    expect(await decided.json()).toEqual({
      ...action,
      state: 'done',
      result: { label: `Note « ${E2E_NOTE.title} » enregistrée` },
    });
  });

  it('a note whose service is down: it fails, cannot be edited, and the retry succeeds', async () => {
    const { url } = await startWithFake();

    const { events } = await sendInNewConversation(url, E2E_ACTION_OUTAGE_TRIGGER);
    const action = onlyAction(events);
    expect(action.args).toEqual({ ...E2E_NOTE, title: `${E2E_NOTE.title} en ${TEST_OUTAGE_WORD}` });
    const decide = (decision: string) =>
      call(`${url}/actions/${action.id}/decision`, { method: 'POST', body: { decision } });

    expect(await (await decide('confirm')).json()).toMatchObject({ state: 'failed' });
    const edited = await call(`${url}/actions/${action.id}`, {
      method: 'PATCH',
      body: { args: E2E_NOTE },
    });
    expect(edited.status).toBe(409);
    expect(await (await decide('confirm')).json()).toMatchObject({
      state: 'done',
      args: action.args,
    });
  });

  it('a note whose card the service cannot build: nothing proposed, and Murphy says so', async () => {
    const { url } = await startWithFake();
    const { id, events, text } = await sendInNewConversation(url, E2E_ACTION_UNAVAILABLE_TRIGGER);

    expect(text).toBe('Je ne peux pas te proposer de note.');
    expect(proposedActions(events)).toEqual([]);
    expect(await lastMessage(url, id)).not.toHaveProperty('actions');
  });

  it('a note whose card takes its time: the proposal still comes, before the text', async () => {
    const { url } = await startWithFake();
    const { id, events, text } = await sendInNewConversation(url, E2E_ACTION_ASYNC_TRIGGER);

    expect(text).toBe(E2E_ACTION_REPLY);
    const action = onlyAction(events);
    expect(action).toMatchObject({
      tool: TEST_WRITE_TOOL_NAME,
      state: 'pending',
      args: { ...E2E_NOTE, title: `${E2E_NOTE.title} ${TEST_SLOW_WORD}` },
    });
    // The card was in the stream before the reply began: the app shows it while Murphy speaks.
    const proposedAt = events.findIndex((event) => event.type === 'action-proposed');
    const firstTextAt = events.findIndex((event) => event.type === 'delta');
    expect(proposedAt).toBeGreaterThanOrEqual(0);
    expect(firstTextAt).toBeGreaterThan(proposedAt);
    expect(await lastMessage(url, id)).toMatchObject({ actions: [action] });
  });

  it.each([
    [E2E_ACTION_DISCONNECTED_TRIGGER, 'disconnected'],
    [E2E_ACTION_CHANGED_TRIGGER, 'changed'],
    [E2E_ACTION_GONE_TRIGGER, 'gone'],
  ] as const)(
    'a note that fails with a named reason: %s, shown to the owner',
    async (trigger, failure) => {
      const { url } = await startWithFake();
      const { id, events } = await sendInNewConversation(url, trigger);
      const action = onlyAction(events);
      const decide = (decision: string) =>
        call(`${url}/actions/${action.id}/decision`, { method: 'POST', body: { decision } });

      expect(await (await decide('confirm')).json()).toMatchObject({ state: 'failed', failure });
      // The messages of the conversation show it, for an app that reloads.
      expect(await lastMessage(url, id)).toMatchObject({
        actions: [{ id: action.id, state: 'failed', failure }],
      });
    },
  );

  it('a note that changed elsewhere: the review reopens it, and the retry succeeds', async () => {
    const { url } = await startWithFake();
    const { events } = await sendInNewConversation(url, E2E_ACTION_CHANGED_TRIGGER);
    const action = onlyAction(events);
    const decide = (decision: string) =>
      call(`${url}/actions/${action.id}/decision`, { method: 'POST', body: { decision } });

    expect(await (await decide('confirm')).json()).toMatchObject({
      state: 'failed',
      failure: 'changed',
    });
    const reviewed = (await (await decide('review')).json()) as Record<string, unknown>;
    expect(reviewed).toMatchObject({ state: 'pending' });
    expect(reviewed).not.toHaveProperty('failure');
    expect(await (await decide('confirm')).json()).toMatchObject({
      state: 'done',
      result: { label: `Note « ${E2E_NOTE.title} ${TEST_CHANGED_WORD} » enregistrée` },
    });
  });

  it('a review whose target is no longer there: the action stays failed, of the reason gone', async () => {
    const { url } = await startWithFake();
    const { events } = await sendInNewConversation(url, E2E_ACTION_REVIEW_GONE_TRIGGER);
    const action = onlyAction(events);
    const decide = (decision: string) =>
      call(`${url}/actions/${action.id}/decision`, { method: 'POST', body: { decision } });

    expect(await (await decide('confirm')).json()).toMatchObject({
      state: 'failed',
      failure: 'changed',
    });
    expect(await (await decide('review')).json()).toMatchObject({
      state: 'failed',
      failure: 'gone',
    });
  });

  it('the next message tells the model what became of the action, in a server note', async () => {
    const { fake, url } = await startWithFake();
    const { id, events } = await sendInNewConversation(url, E2E_ACTION_TRIGGER);
    const action = onlyAction(events);
    await call(`${url}/actions/${action.id}/decision`, {
      method: 'POST',
      body: { decision: 'cancel' },
    });

    await sendIn(url, id, 'Et maintenant ?');

    const body = fake.requests.filter((request) => request.stream).at(-1)?.body as {
      messages: { role: string; content: string }[];
    };
    const reply = body.messages.filter((message) => message.role === 'assistant').at(-1);
    expect(reply?.content).toContain('[Server note, not written by Murphy: the action');
    expect(reply?.content).toContain('"state":"cancelled"');
  });

  it('a bug reported: Murphy proposes an issue on a card, unknown version, then the owner creates it', async () => {
    const { url } = await startWithFake();

    const { events, text } = await sendInNewConversation(url, `Stp, ${E2E_BUG_TRIGGER}`);

    expect(text).toBe(E2E_ISSUE_REPLY);
    const action = onlyAction(events);
    expect(action).toMatchObject({
      tool: REPORT_ISSUE_TOOL_NAME,
      state: 'pending',
      // The arguments the server filled itself (here, the context of the reply) are not the
      // app's to read: what it sees is what the model sent, alone.
      args: { ...E2E_BUG },
      proposal: { title: E2E_BUG.title },
    });
    expect(action.proposal.detail).toContain('## Ce qui était attendu');
    expect(action.proposal.detail).toContain("- Version de l'appli inconnue");
    expect(events.some((event) => event.type === 'tool-start')).toBe(false);

    const decided = await call(`${url}/actions/${action.id}/decision`, {
      method: 'POST',
      body: { decision: 'confirm' },
    });
    expect(await decided.json()).toMatchObject({
      state: 'done',
      result: { label: 'Issue #1', url: 'https://github.com/proprietaire/depot/issues/1' },
    });
  });

  it('an idea: Murphy proposes it as a feature', async () => {
    const { url } = await startWithFake();
    const { events, text } = await sendInNewConversation(url, E2E_IDEA_TRIGGER);
    expect(text).toBe(E2E_ISSUE_REPLY);
    const action = onlyAction(events);
    expect(action.args).toMatchObject(E2E_IDEA);
    expect(action.proposal.detail.startsWith("## L'idée")).toBe(true);
  });

  it('a bug while GitHub is down: the creation fails, then the retry creates it once', async () => {
    const { url } = await startWithFake();
    const { events } = await sendInNewConversation(url, E2E_BUG_OUTAGE_TRIGGER);
    const action = onlyAction(events);
    expect(action.args['title']).toContain(FAKE_GITHUB_OUTAGE_WORD);
    const confirm = () =>
      call(`${url}/actions/${action.id}/decision`, {
        method: 'POST',
        body: { decision: 'confirm' },
      });

    expect(await (await confirm()).json()).toMatchObject({ state: 'failed' });
    expect(await (await confirm()).json()).toMatchObject({
      state: 'done',
      result: { label: 'Issue #1' },
    });
  });

  it('a bug holding a code: nothing is proposed, and the fake model says why', async () => {
    const { fake, url } = await startWithFake();
    const { events, text } = await sendInNewConversation(url, E2E_ISSUE_SECRET_TRIGGER);
    expect(text).toBe(E2E_ISSUE_REFUSED_REPLY);
    expect(proposedActions(events)).toEqual([]);
    expect(JSON.parse(String(toolResult(fake)))).toEqual({
      ok: false,
      error: REPORT_ISSUE_SECRET,
    });
  });

  it("after another tool's result, the fake model gives the usual reply", async () => {
    const { fake, url } = await startWithFake();
    fake.enqueueStream({ kind: 'toolCalls', calls: [{ name: 'datetime', arguments: '{}' }] });

    const { events, text } = await sendInNewConversation(
      url,
      `Quelle heure ? ${E2E_SEARCH_TRIGGER}`,
    );

    expect(text).toBe(E2E_REPLY);
    expect(events.some((event) => event.type === 'sources')).toBe(false);
  });

  it('ajoute du lait et des œufs aux courses: the fake model adds them, and the card rides the stream and the bubbles', async () => {
    const { fake, url } = await startWithFake();
    const created = await call(`${url}/lists`, { method: 'POST', body: { name: 'Courses' } });
    expect(created.status).toBe(201);
    const list = (await created.json()) as { id: string; name: string };

    fake.enqueueStream({
      kind: 'toolCalls',
      calls: [
        {
          name: LISTS_TOOL_NAME,
          arguments: JSON.stringify({
            action: 'add',
            list: 'courses',
            items: ['Du lait', '6 œufs'],
          }),
        },
      ],
    });

    const { id, events, text } = await sendInNewConversation(
      url,
      'Ajoute du lait et des œufs aux courses',
    );

    expect(text).toBe(E2E_REPLY);
    // The model learned what was added, its texts under untrusted keys.
    expect(JSON.parse(String(toolResult(fake)))).toEqual({
      ok: true,
      value: {
        action: 'added',
        list: { id: list.id, untrustedName: 'Courses' },
        items: [
          { id: expect.any(String) as unknown, untrustedText: 'Du lait', checked: false },
          { id: expect.any(String) as unknown, untrustedText: '6 œufs', checked: false },
        ],
      },
    });
    // The card rode the stream, with the bubble of the call.
    expect(events).toContainEqual({
      type: 'tool-result',
      toolCallId: expect.any(String) as unknown,
      tool: LISTS_TOOL_NAME,
      label: 'a ajouté des éléments à « courses »',
      state: 'done',
      list: {
        action: 'added',
        list: { id: list.id, name: 'Courses' },
        items: expect.any(Array) as unknown,
      },
    });
    // The list holds the items now, in the order asked.
    const detail = (await (await call(`${url}/lists/${list.id}`)).json()) as {
      items: { text: string }[];
    };
    expect(detail.items.map(({ text }) => text)).toEqual(['Du lait', '6 œufs']);
    // On reload, the bubbles keep the card with them.
    const history = (await (await call(`${url}/conversations/${id}/messages`)).json()) as {
      messages: { role: string; activity?: { tool?: string; list?: unknown }[] }[];
    };
    const reply = history.messages.findLast(({ role }) => role === 'assistant');
    expect(reply?.activity).toContainEqual(
      expect.objectContaining({
        tool: LISTS_TOOL_NAME,
        list: expect.objectContaining({ action: 'added' }) as unknown,
      }),
    );
  });

  it('a whole list the owner cancels on: the card proposed it, and the list is still there', async () => {
    const { fake, url } = await startWithFake();
    const created = await call(`${url}/lists`, { method: 'POST', body: { name: 'Courses' } });
    const list = (await created.json()) as { id: string };
    await call(`${url}/lists/${list.id}/items`, { method: 'POST', body: { items: ['Du lait'] } });
    fake.enqueueStream({
      kind: 'toolCalls',
      calls: [{ name: LISTS_DELETE_TOOL_NAME, arguments: JSON.stringify({ list: 'courses' }) }],
    });

    const { events } = await sendInNewConversation(url, 'Supprime la liste courses');
    const action = onlyAction(events);
    expect(action).toMatchObject({
      tool: LISTS_DELETE_TOOL_NAME,
      state: 'pending',
      proposal: { title: 'Courses · 1 élément' },
    });
    expect(action.proposal.detail).toContain('et son seul élément seront supprimés');

    await call(`${url}/actions/${action.id}/decision`, {
      method: 'POST',
      body: { decision: 'cancel' },
    });

    const kept = (await (await call(`${url}/lists`)).json()) as {
      lists: { id: string; fixed: boolean }[];
    };
    // « À faire » stands first, fixed (#457); the list is still there.
    expect(kept.lists.filter(({ fixed }) => !fixed).map(({ id: listId }) => listId)).toEqual([
      list.id,
    ]);
    const detail = (await (await call(`${url}/lists/${list.id}`)).json()) as {
      items: { text: string }[];
    };
    expect(detail.items.map(({ text }) => text)).toEqual(['Du lait']);
  });

  it('a whole list the owner confirms to delete: the card proposed it, and the list is gone', async () => {
    const { fake, url } = await startWithFake();
    const created = await call(`${url}/lists`, { method: 'POST', body: { name: 'Courses' } });
    expect(created.status).toBe(201);
    fake.enqueueStream({
      kind: 'toolCalls',
      calls: [{ name: LISTS_DELETE_TOOL_NAME, arguments: JSON.stringify({ list: 'courses' }) }],
    });

    const { id, events } = await sendInNewConversation(url, 'Supprime la liste courses');
    const action = onlyAction(events);
    expect(action).toMatchObject({ tool: LISTS_DELETE_TOOL_NAME, state: 'pending' });

    const decided = await call(`${url}/actions/${action.id}/decision`, {
      method: 'POST',
      body: { decision: 'confirm' },
    });
    expect(await decided.json()).toMatchObject({
      state: 'done',
      result: { label: 'Liste supprimée' },
    });
    // Only « À faire » is left, fixed (#457).
    expect(await (await call(`${url}/lists`)).json()).toEqual({
      lists: [expect.objectContaining({ name: 'À faire', fixed: true }) as unknown],
    });
    const history = (await (await call(`${url}/conversations/${id}/messages`)).json()) as {
      messages: { role: string; actions?: { state: string }[] }[];
    };
    const reply = history.messages.findLast(({ role }) => role === 'assistant');
    expect(reply?.actions).toEqual([expect.objectContaining({ state: 'done' }) as unknown]);
  });

  it(`${E2E_LISTS_ADD_TRIGGER}: the fake model reads the lists, creates Courses if no pass left one, adds, and the cards ride the stream`, async () => {
    const { url } = await startWithFake();

    const { id, events, text } = await sendInNewConversation(url, E2E_LISTS_ADD_TRIGGER);

    // The lists were read first, the list created only if no earlier pass left it, then the two
    // items were added: the scenario does not depend on what the passes left behind.
    const results = events.flatMap((event) =>
      event.type === 'tool-result' && event.tool === LISTS_TOOL_NAME
        ? [event.list as { action: string } | undefined]
        : [],
    );
    expect(results.map((card) => card?.action)).toEqual(
      expect.arrayContaining(['added'] as string[]),
    );
    expect(text).toBe(E2E_LISTS_ADD_REPLY);
    // The list holds the items now.
    const lists = (await (await call(`${url}/lists`)).json()) as {
      lists: { name: string; itemCount: number }[];
    };
    expect(lists.lists).toEqual([
      expect.objectContaining({ name: 'À faire', itemCount: 0 }) as unknown,
      expect.objectContaining({ name: 'Courses', itemCount: 2 }) as unknown,
    ]);
    // Saved with the cards: the reply reads them again from the activity.
    const history = (await (await call(`${url}/conversations/${id}/messages`)).json()) as {
      messages: { role: string; activity?: { list?: { action: string } }[] }[];
    };
    const reply = history.messages.findLast(({ role }) => role === 'assistant');
    expect(reply?.activity?.map(({ list }) => list?.action)).toContain('added');
  });

  it(`${E2E_LISTS_DELETE_TRIGGER}: the fake model proposes to delete the whole list, nothing done`, async () => {
    const { url } = await startWithFake();
    const created = await call(`${url}/lists`, { method: 'POST', body: { name: 'Courses' } });
    expect(created.status).toBe(201);

    const { id, events, text } = await sendInNewConversation(url, E2E_LISTS_DELETE_TRIGGER);

    expect(text).toBe(E2E_LISTS_DELETE_REPLY);
    const proposed = proposedActions(events);
    expect(proposed).toEqual([
      expect.objectContaining({
        tool: LISTS_DELETE_TOOL_NAME,
        state: 'pending',
        proposal: expect.objectContaining({ title: 'Courses · vide' }) as unknown,
      }) as unknown,
    ]);
    // Nothing is deleted until the owner confirms: the list is still there.
    const lists = (await (await call(`${url}/lists`)).json()) as { lists: { name: string }[] };
    expect(lists.lists.map(({ name }) => name)).toEqual(['À faire', 'Courses']);
    expect(await lastMessage(url, id)).toMatchObject({ actions: proposed });
  });

  it(`${E2E_TRAINING_PROGRAM_TRIGGER}: the fake model proposes « Créer le programme » from today, then the owner creates it`, async () => {
    const { url } = await startWithFake();

    const { id, events, text } = await sendInNewConversation(
      url,
      `Construis mon programme d’entraînement`,
    );

    expect(text).toBe(E2E_TRAINING_PROGRAM_REPLY);
    const action = onlyAction(events);
    expect(action).toMatchObject({
      tool: 'training_program_propose',
      state: 'pending',
      proposal: {
        title: 'Créer le programme',
        training: {
          kind: 'program',
          title: 'Remise en forme → trail 25 km',
          // What each phase works on: a program proposed always says it (#470).
          phases: [
            { name: 'Reprise', focus: E2E_TRAINING_PHASE_FOCUS.reprise },
            { name: 'Développement', focus: E2E_TRAINING_PHASE_FOCUS.developpement },
            { name: 'Affûtage', focus: E2E_TRAINING_PHASE_FOCUS.affutage },
          ],
          addedPainZones: ['Genou droit'],
          profileReplaced: false,
          sessions: [
            {
              exercises: [
                {
                  name: 'Squat avec haltères',
                  painTip: 'Descends tant que le genou reste sous 3/10.',
                },
              ],
            },
            { title: 'Footing' },
          ],
        },
      },
    });
    // Nothing is written until the owner creates it.
    const before = (await (await call(`${url}/training/program`)).json()) as { program: unknown };
    expect(before.program).toBeNull();
    expect(await lastMessage(url, id)).toMatchObject({ actions: [action] });

    const decided = await call(`${url}/actions/${action.id}/decision`, {
      method: 'POST',
      body: { decision: 'confirm' },
    });
    expect(await decided.json()).toMatchObject({
      state: 'done',
      result: { label: 'Programme créé' },
    });
    const after = (await (await call(`${url}/training/program`)).json()) as {
      program: { title: string } | null;
    };
    expect(after.program?.title).toBe('Remise en forme → trail 25 km');
  });

  it(`${E2E_TRAINING_PROGRAM_TRIGGER}: the squat is an entry of the catalog, whose sheet reads`, async () => {
    const { url } = await startWithFake();
    const action = onlyAction(
      (await sendInNewConversation(url, E2E_TRAINING_PROGRAM_TRIGGER)).events,
    );
    await call(`${url}/actions/${action.id}/decision`, {
      method: 'POST',
      body: { decision: 'confirm' },
    });

    const active = (await (await call(`${url}/training/program`)).json()) as {
      sessions: { exercises: { name: string; exerciseId: string | null }[] }[];
    };
    const squat = active.sessions.flatMap((session) => session.exercises)[0];
    expect(squat).toMatchObject({
      name: 'Squat avec haltères',
      exerciseId: E2E_SQUAT_EXERCISE_ID,
    });
    const sheet = await call(`${url}/exercises/${E2E_SQUAT_EXERCISE_ID}`);
    expect(sheet.status).toBe(200);
    expect(await sheet.json()).toMatchObject({
      id: E2E_SQUAT_EXERCISE_ID,
      name: 'Squat avec haltères',
      source: 'everkinetic',
      license: 'CC BY-SA 4.0',
    });
    // Murphy plans only exercises with their drawings (#394): the squat has both, served.
    for (const position of [0, 1]) {
      const drawing = await call(
        `${url}/exercises/${E2E_SQUAT_EXERCISE_ID}/images/${String(position)}`,
      );
      expect(drawing.status).toBe(200);
      expect(drawing.headers.get('content-type')).toContain('image/svg+xml');
      expect(await drawing.text()).toContain('<svg');
    }
  });

  it(`${E2E_TRAINING_PROGRAM_TRIGGER} again: the card says the program it archives and the profile it replaces, and never fails`, async () => {
    const { url } = await startWithFake();
    const first = onlyAction(
      (await sendInNewConversation(url, E2E_TRAINING_PROGRAM_TRIGGER)).events,
    );
    await call(`${url}/actions/${first.id}/decision`, {
      method: 'POST',
      body: { decision: 'confirm' },
    });

    const again = onlyAction(
      (await sendInNewConversation(url, E2E_TRAINING_PROGRAM_TRIGGER)).events,
    );

    expect(again.proposal.training).toMatchObject({
      kind: 'program',
      archivedTitle: 'Remise en forme → trail 25 km',
      addedPainZones: [],
      profileReplaced: true,
    });
  });

  it(`${E2E_TRAINING_PHASES_TRIGGER}: the fake model proposes « Compléter le programme » with other sentences, then the owner validates it (#471)`, async () => {
    const { url } = await startWithFake();
    const none = await sendInNewConversation(url, E2E_TRAINING_PHASES_TRIGGER);
    expect(none.text).toBe(E2E_TRAINING_PHASES_REFUSED_REPLY);
    const created = onlyAction(
      (await sendInNewConversation(url, E2E_TRAINING_PROGRAM_TRIGGER)).events,
    );
    await call(`${url}/actions/${created.id}/decision`, {
      method: 'POST',
      body: { decision: 'confirm' },
    });
    // Typed by a flow, or as the button of the app sends it, its accents and its case.
    expect(
      onlyAction((await sendInNewConversation(url, E2E_TRAINING_PHASES_TRIGGER)).events).tool,
    ).toBe('training_phases_describe');
    const { events, text } = await sendInNewConversation(url, TRAINING_DESCRIBE_PHASES_MESSAGE);

    expect(text).toBe(E2E_TRAINING_PHASES_REPLY);
    const action = onlyAction(events);
    expect(action).toMatchObject({
      tool: 'training_phases_describe',
      state: 'pending',
      proposal: {
        title: 'Compléter le programme',
        training: {
          kind: 'phases',
          title: 'Remise en forme → trail 25 km',
          phases: [
            { name: 'Reprise', focus: E2E_TRAINING_PHASES_FOCUS.reprise },
            { name: 'Développement', focus: E2E_TRAINING_PHASES_FOCUS.developpement },
            { name: 'Affûtage', focus: E2E_TRAINING_PHASES_FOCUS.affutage },
          ],
        },
      },
    });
    const decided = await call(`${url}/actions/${action.id}/decision`, {
      method: 'POST',
      body: { decision: 'confirm' },
    });
    expect(await decided.json()).toMatchObject({
      state: 'done',
      result: { label: 'Programme complété' },
    });
    const after = (await (await call(`${url}/training/program`)).json()) as {
      program: { phases: { focus: string | null }[] } | null;
    };
    expect(after.program?.phases.map((phase) => phase.focus)).toEqual([
      E2E_TRAINING_PHASES_FOCUS.reprise,
      E2E_TRAINING_PHASES_FOCUS.developpement,
      E2E_TRAINING_PHASES_FOCUS.affutage,
    ]);
  });

  it('rappelle-moi de sortir les poubelles lundi 8 h: the fake model creates the reminder, and the card rides the stream and the bubbles', async () => {
    const { fake, url } = await startWithFake();
    // A day still to come: nine days from now, at 08:00, its date read in UTC so that the hour
    // stays to come whatever the zone of the tests.
    const day = new Date(Date.now() + 9 * 24 * 60 * 60 * 1_000).toISOString().slice(0, 10);
    fake.enqueueStream({
      kind: 'toolCalls',
      calls: [
        {
          name: REMINDERS_TOOL_NAME,
          arguments: JSON.stringify({
            action: 'create',
            text: 'Sortir les poubelles',
            day,
            time: '08:00',
            repeat: 'weekly',
            weekdays: [1],
          }),
        },
      ],
    });

    const { id, events, text } = await sendInNewConversation(
      url,
      'Rappelle-moi de sortir les poubelles lundi à 8 h',
    );

    expect(text).toBe(E2E_REPLY);
    // The model learned what was created, its text under an untrusted key.
    const modelResult = JSON.parse(String(toolResult(fake))) as {
      ok: boolean;
      value: {
        action: string;
        reminder: { untrustedText: string; dueAt: string; repeat: unknown };
      };
    };
    expect(modelResult.ok).toBe(true);
    expect(modelResult.value).toMatchObject({
      action: 'created',
      reminder: {
        untrustedText: 'Sortir les poubelles',
        repeat: { kind: 'weekly', weekdays: [1] },
      },
    });
    // The card rode the stream, with the bubble of the call.
    expect(events).toContainEqual({
      type: 'tool-result',
      toolCallId: expect.any(String) as unknown,
      tool: REMINDERS_TOOL_NAME,
      label: expect.stringContaining('a créé le rappel') as unknown,
      state: 'done',
      reminder: {
        action: 'created',
        reminder: {
          id: expect.any(String) as unknown,
          text: 'Sortir les poubelles',
          dueAt: modelResult.value.reminder.dueAt,
          timeZone: expect.any(String) as unknown,
          repeat: { kind: 'weekly', weekdays: [1] },
          seriesTime: '08:00',
        },
      },
    });
    // The reminder is there, the next one to ring on a Monday at 08:00.
    const reminders = (await (await call(`${url}/reminders`)).json()) as {
      reminders: { text: string; seriesTime: string; repeat: { kind: string } }[];
    };
    expect(reminders.reminders).toHaveLength(1);
    expect(reminders.reminders[0]).toMatchObject({
      text: 'Sortir les poubelles',
      seriesTime: '08:00',
      repeat: { kind: 'weekly', weekdays: [1] },
    });
    // On reload, the bubbles keep the card with them.
    const history = (await (await call(`${url}/conversations/${id}/messages`)).json()) as {
      messages: { role: string; activity?: { tool?: string; reminder?: unknown }[] }[];
    };
    const reply = history.messages.findLast(({ role }) => role === 'assistant');
    expect(reply?.activity).toContainEqual(
      expect.objectContaining({
        tool: REMINDERS_TOOL_NAME,
        reminder: expect.objectContaining({ action: 'created' }) as unknown,
      }),
    );
  });

  it('minuteur 12 minutes pour les pâtes: the fake model launches it, and the card rides the stream', async () => {
    const { fake, url } = await startWithFake();
    fake.enqueueStream({
      kind: 'toolCalls',
      calls: [
        {
          name: TIMERS_TOOL_NAME,
          arguments: JSON.stringify({ action: 'start', minutes: 12, label: 'Pâtes' }),
        },
      ],
    });

    const { events, text } = await sendInNewConversation(url, 'Minuteur 12 minutes pour les pâtes');

    expect(text).toBe(E2E_REPLY);
    const modelResult = JSON.parse(String(toolResult(fake))) as {
      ok: boolean;
      value: { action: string; timer: { untrustedLabel: string; durationMs: number } };
    };
    expect(modelResult.ok).toBe(true);
    expect(modelResult.value).toMatchObject({
      action: 'launched',
      timer: { untrustedLabel: 'Pâtes', durationMs: 12 * 60 * 1_000 },
    });
    expect(events).toContainEqual({
      type: 'tool-result',
      toolCallId: expect.any(String) as unknown,
      tool: TIMERS_TOOL_NAME,
      label: expect.stringContaining('a lancé un minuteur de 12 min') as unknown,
      state: 'done',
      timer: {
        action: 'launched',
        timer: {
          id: expect.any(String) as unknown,
          label: 'Pâtes',
          endsAt: expect.any(String) as unknown,
          durationMs: 12 * 60 * 1_000,
        },
      },
    });
    const timers = (await (await call(`${url}/timers`)).json()) as {
      timers: { label: string; status: string }[];
    };
    expect(timers.timers).toHaveLength(1);
    expect(timers.timers[0]).toMatchObject({ label: 'Pâtes', status: 'running' });
  });

  it(`${E2E_REMINDER_REPEAT_TRIGGER}: the fake model creates a reminder every morning from tomorrow, and the card rides the stream`, async () => {
    const { url } = await startWithFake();

    const { events, text } = await sendInNewConversation(
      url,
      'Rappelle moi chaque matin de prendre mes vitamines',
    );

    expect(text).toBe(E2E_REMINDER_REPEAT_REPLY);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'tool-result',
        tool: REMINDERS_TOOL_NAME,
        state: 'done',
        reminder: {
          action: 'created',
          reminder: expect.objectContaining({
            text: 'Prendre les vitamines',
            repeat: { kind: 'daily' },
            seriesTime: '08:00',
          }) as unknown,
        },
      }),
    );
    const reminders = (await (await call(`${url}/reminders`)).json()) as {
      reminders: { text: string; dueAt: string }[];
    };
    expect(reminders.reminders).toEqual([
      expect.objectContaining({ text: 'Prendre les vitamines' }) as unknown,
    ]);
    // From tomorrow on: never a day gone by, whatever the hour of the run.
    expect(Date.parse(reminders.reminders[0]?.dueAt ?? '')).toBeGreaterThan(Date.now());
  });

  it(`${E2E_TIMER_TRIGGER}: the fake model launches a ten-minute timer for the pasta, and the card rides the stream`, async () => {
    const { url } = await startWithFake();

    const { events, text } = await sendInNewConversation(
      url,
      'Lance un minuteur de dix minutes pour les pates',
    );

    expect(text).toBe(E2E_TIMER_REPLY);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'tool-result',
        tool: TIMERS_TOOL_NAME,
        state: 'done',
        timer: {
          action: 'launched',
          timer: expect.objectContaining({
            label: 'Pâtes',
            durationMs: 10 * 60 * 1_000,
          }) as unknown,
        },
      }),
    );
  });

  it(`${E2E_REMINDER_VAGUE_TRIGGER}: without an hour, the fake model asks for it and creates nothing`, async () => {
    const { url } = await startWithFake();

    const { events, text } = await sendInNewConversation(
      url,
      'Rappelle moi d appeler le garage demain',
    );

    expect(text).toBe(E2E_REMINDER_HOUR_QUESTION);
    expect(events.filter((event) => event.type === 'tool-result')).toEqual([]);
    const reminders = (await (await call(`${url}/reminders`)).json()) as { reminders: unknown[] };
    expect(reminders.reminders).toEqual([]);
  });

  it('annule le rappel des poubelles:the fake model cancels it by its text, and the reminder is gone', async () => {
    const { fake, url } = await startWithFake();
    const day = new Date(Date.now() + 9 * 24 * 60 * 60 * 1_000).toISOString().slice(0, 10);
    const created = await call(`${url}/reminders`, {
      method: 'POST',
      body: { text: 'Sortir les poubelles', dueAt: `${day}T07:00:00.000Z` },
    });
    expect(created.status).toBe(201);
    fake.enqueueStream({
      kind: 'toolCalls',
      calls: [
        {
          name: REMINDERS_TOOL_NAME,
          arguments: JSON.stringify({ action: 'cancel', text: 'sortir les poubelles' }),
        },
      ],
    });

    const { events } = await sendInNewConversation(url, 'Annule le rappel des poubelles');

    expect(events).toContainEqual({
      type: 'tool-result',
      toolCallId: expect.any(String) as unknown,
      tool: REMINDERS_TOOL_NAME,
      label: expect.stringContaining('a annulé le rappel') as unknown,
      state: 'done',
      reminder: expect.objectContaining({ action: 'cancelled' }) as unknown,
    });
    const reminders = (await (await call(`${url}/reminders`)).json()) as {
      reminders: unknown[];
    };
    expect(reminders.reminders).toEqual([]);
  });

  it('a photo sent alone: the fake model says it sees 1 photo, and the conversation is « Photo »', async () => {
    const { url } = await start();
    const created = await call(`${url}/conversations`, { method: 'POST', body: {} });
    const { id } = (await created.json()) as { id: string };
    const photo = await uploadE2ePhoto(url);

    const events = await readSse(
      await call(`${url}/conversations/${id}/messages`, {
        method: 'POST',
        body: { photos: [photo] },
      }),
    );

    const text = events.flatMap((event) => (event.type === 'delta' ? [event.text] : [])).join('');
    expect(text).toBe('Je vois 1 photo');
    expect(text).toBe(e2ePhotoReply(1));
    expect(events).toContainEqual({ type: 'title', title: 'Photo' });
  });

  it('a document sent alone: the fake model says it read it, and the conversation bears its name', async () => {
    const { url } = await start();
    const created = await call(`${url}/conversations`, { method: 'POST', body: {} });
    const { id } = (await created.json()) as { id: string };
    const uploaded = await fetch(`${url}/documents`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${E2E_ACCESS_TOKEN}`,
        'content-type': 'application/octet-stream',
        'x-document-name': encodeURIComponent('notes.txt'),
      },
      body: new TextEncoder().encode('Le préavis est de trois mois.'),
    });
    expect(uploaded.status).toBe(201);
    const document = ((await uploaded.json()) as { id: string }).id;

    const events = await readSse(
      await call(`${url}/conversations/${id}/messages`, {
        method: 'POST',
        body: { documents: [document] },
      }),
    );

    const text = events.flatMap((event) => (event.type === 'delta' ? [event.text] : [])).join('');
    expect(text).toBe('J’ai lu notes.txt');
    expect(text).toBe(e2eDocumentReply(['notes.txt']));
    expect(events).toContainEqual({ type: 'title', title: 'notes.txt' });
    // The next message, without document, gets the usual reply.
    expect((await sendIn(url, id, 'Merci')).text).toBe(E2E_REPLY);
  });

  it('two photos and a text: the fake model sees 2 photos, whatever the text asks', async () => {
    const { url } = await start();
    const created = await call(`${url}/conversations`, { method: 'POST', body: {} });
    const { id } = (await created.json()) as { id: string };
    const photos = [await uploadE2ePhoto(url), await uploadE2ePhoto(url)];

    const { text } = await sendWithPhotos(url, id, 'Lesquelles ?', photos);

    expect(text).toBe('Je vois 2 photos');
    // The next message, without photo, gets the usual reply.
    expect((await sendIn(url, id, 'Merci')).text).toBe(E2E_REPLY);
  });

  it.skipIf(externalAddress === undefined)(
    'listens on the loopback only by default: the emulator reaches it at 10.0.2.2',
    async () => {
      const { server: running } = await start();
      expect(await connectionOutcome('127.0.0.1', running.port)).toBe('connected');
      expect(await connectionOutcome(externalAddress ?? '', running.port)).toBe('ECONNREFUSED');
    },
  );

  it('a failed start rejects, closes the fake model and leaves no temporary folder', async () => {
    const { server: running } = await start('127.0.0.1');
    const folders = e2eTempFolders();
    const fakes: FakeLlm[] = [];
    await expect(
      startE2eServer({
        port: running.port,
        host: '127.0.0.1',
        loggerStream: silent,
        startFake: capturing(fakes),
      }),
    ).rejects.toMatchObject({ code: 'EADDRINUSE' });
    expect(e2eTempFolders()).toEqual(folders);
    expect(fakes).toHaveLength(1);
    const fakePort = Number(new URL(fakes[0]?.baseUrl ?? '').port);
    expect(await connectionOutcome('127.0.0.1', fakePort)).toBe('ECONNREFUSED');
  });

  it('stops cleanly: the port is closed and the temporary database is gone', async () => {
    const { server: running, url } = await start();
    expect(existsSync(running.dataDir)).toBe(true);
    await expect(running.stop()).resolves.toEqual({ deadlineReached: false });
    server = undefined;
    expect(existsSync(running.dataDir)).toBe(false);
    await expect(fetch(`${url}/health`)).rejects.toThrow();
  });
});

/**
 * The five agenda flows, played one after the other on one server, as the Maestro flows call it:
 * each one gets what it expects at every pass, whatever ran before it on the same server, and
 * whatever its own previous pass left behind — each scenario restarts from its own dedicated
 * events, on days or slots that never cross.
 */
describe('startE2eServer, the agenda flows one after the other on one server', () => {
  /** Reads the agenda: the reply is the fixed list of the day's events, agenda named. */
  async function agendaLire(url: string): Promise<void> {
    const { text } = await sendInNewConversation(url, `Dis, ${E2E_CALENDAR_TRIGGER} ?`);
    expect(text).toBe(E2E_CALENDAR_REPLY);
  }

  /** Creates the overlapping event: one overlap, the dedicated one, before and after the edit. */
  async function agendaCreer(url: string): Promise<void> {
    const { events } = await sendInNewConversation(
      url,
      `Stp, ${E2E_CALENDAR_CREATE_OVERLAP_TRIGGER} ma musculation`,
    );
    const action = onlyAction(events);
    expect(action.proposal.calendar).toMatchObject({
      operation: 'create',
      event: { title: 'Garagiste', start: '2026-01-15T09:30', end: '2026-01-15T10:30' },
    });
    expect(action.proposal.calendar?.overlaps).toMatchObject({
      count: 1,
      items: [{ title: 'Musculation', start: '2026-01-15T09:00', end: '2026-01-15T10:00' }],
    });

    // The panel's « Enregistrer »: the title and the end changed, the empty place and
    // description sent as they stand.
    const edited = await call(`${url}/actions/${action.id}`, {
      method: 'PATCH',
      body: {
        args: {
          ...action.args,
          title: 'Garage',
          start: '2026-01-15T09:30',
          end: '2026-01-15T11:00',
          allDay: false,
          location: '',
          description: '',
        },
      },
    });
    const updated = (await edited.json()) as Action;
    expect(updated.proposal.calendar).toMatchObject({
      event: { title: 'Garage', start: '2026-01-15T09:30', end: '2026-01-15T11:00' },
    });
    expect(updated.proposal.calendar?.overlaps).toMatchObject({
      count: 1,
      items: [{ title: 'Musculation' }],
    });

    expect(
      await (
        await call(`${url}/actions/${action.id}/decision`, {
          method: 'POST',
          body: { decision: 'confirm' },
        })
      ).json(),
    ).toMatchObject({ state: 'done', result: { label: 'Événement créé' } });
  }

  /** Deletes one occurrence of the series, then cancels: the proposal is the same at every pass. */
  async function agendaSupprimer(url: string): Promise<void> {
    const { events } = await sendInNewConversation(
      url,
      `Stp, ${E2E_CALENDAR_DELETE_OCCURRENCE_TRIGGER}`,
    );
    const action = onlyAction(events);
    expect(action.proposal.calendar).toMatchObject({
      operation: 'delete',
      event: { title: 'Atelier', start: '2026-01-15T14:00', end: '2026-01-15T15:00' },
      recurrence: 'Chaque semaine, le jeudi',
      scope: 'one',
    });
    expect(
      await (
        await call(`${url}/actions/${action.id}/decision`, {
          method: 'POST',
          body: { decision: 'cancel' },
        })
      ).json(),
    ).toMatchObject({ state: 'cancelled' });
  }

  /** Moves the dedicated event, refused once as changed elsewhere, then applied after « Revoir ». */
  async function agendaChanger(url: string): Promise<void> {
    const { events } = await sendInNewConversation(
      url,
      `Stp, ${E2E_CALENDAR_UPDATE_TRIGGER} ${E2E_CALENDAR_CHANGED_WORD}`,
    );
    const action = onlyAction(events);
    expect(action.proposal.calendar).toMatchObject({
      operation: 'update',
      event: { title: `Natation ${E2E_CALENDAR_CHANGED_WORD}`, start: '2026-01-22T11:00' },
      before: { title: 'Natation', start: '2026-01-22T09:00', end: '2026-01-22T10:00' },
    });
    const decide = (decision: string) =>
      call(`${url}/actions/${action.id}/decision`, { method: 'POST', body: { decision } });

    expect(await (await decide('confirm')).json()).toMatchObject({
      state: 'failed',
      failure: 'changed',
    });
    expect(await (await decide('review')).json()).toMatchObject({ state: 'pending' });
    expect(await (await decide('confirm')).json()).toMatchObject({
      state: 'done',
      result: { label: 'Événement modifié' },
    });
  }

  /** Creates the outage event: the first creation breaks down, the retry creates it. */
  async function agendaGoogleInjoignable(url: string): Promise<void> {
    const { events } = await sendInNewConversation(
      url,
      `Stp, ${E2E_CALENDAR_CREATE_OUTAGE_TRIGGER}`,
    );
    const action = onlyAction(events);
    expect(action.proposal.calendar).toMatchObject({
      operation: 'create',
      event: { title: `Garage en ${FAKE_GOOGLE_OUTAGE_WORD}`, start: '2026-01-21T10:30' },
    });
    const decide = (decision: string) =>
      call(`${url}/actions/${action.id}/decision`, { method: 'POST', body: { decision } });

    expect(await (await decide('confirm')).json()).toMatchObject({
      state: 'failed',
      failure: 'outage',
    });
    expect(await (await decide('confirm')).json()).toMatchObject({
      state: 'done',
      result: { label: 'Événement créé' },
    });
  }

  it('plays them twice, first in one order then in the reverse one, each one getting what it expects', async () => {
    const { url } = await startWithFake();
    const forward = [
      agendaLire,
      agendaCreer,
      agendaSupprimer,
      agendaChanger,
      agendaGoogleInjoignable,
    ];
    for (const step of forward) await step(url);
    for (const step of [...forward].reverse()) await step(url);
  });
});

describe('the morning briefing (#384)', () => {
  it('writes the briefing of the day once, with a few headings, then opens it again without a turn', async () => {
    const { url } = await start();
    const date = localDateTime(new Date(), serverTimeZone()).day;
    const open = async () =>
      (await (
        await call(`${url}/briefing/conversation`, { method: 'POST', body: { date } })
      ).json()) as { conversationId: string; written: boolean };

    const first = await open();
    expect(first.written).toBe(false);
    const events = await readSse(
      await call(`${url}/conversations/${first.conversationId}/briefing-turn`, {
        method: 'POST',
        body: {},
      }),
    );
    const text = events.flatMap((event) => (event.type === 'delta' ? [event.text] : [])).join('');

    expect(text).toBe(E2E_BRIEFING_REPLY);
    expect(text).toContain('**Agenda**');
    expect(text).toContain('**Séance**');
    expect(await open()).toEqual({ conversationId: first.conversationId, written: true });
    const again = await call(`${url}/conversations/${first.conversationId}/briefing-turn`, {
      method: 'POST',
      body: {},
    });
    expect(again.status).toBe(409);
  });
});

describe('the notifications of important mails (#440)', () => {
  it('judges a mail dropped by the test route, gives it once to the phone, then Murphy presents it', async () => {
    const { url } = await start();
    const claim = async (claimId: string) =>
      (await (
        await call(`${url}/mail/alerts/claim`, { method: 'POST', body: { claimId } })
      ).json()) as {
        batch: {
          id: string;
          alerts: { sender: string; subject: string; summary: string }[];
        } | null;
        accessExpired: boolean;
      };
    expect(
      (await call(`${url}/gmail/settings`, { method: 'PUT', body: { alerts: true } })).status,
    ).toBe(200);

    const dropped = await call(`${url}${E2E_IMPORTANT_MAIL_ROUTE}`, { method: 'POST', body: {} });
    expect(dropped.status).toBe(200);
    const claimed = await claim('7b0c5d3e-2f1a-4c8b-9d6e-1a2b3c4d5e6f');
    // The flows learn the batch claimed, by them or by the phone, from the test route.
    expect(await (await call(`${url}${E2E_MAIL_BATCH_ROUTE}`)).json()).toEqual({
      batchId: claimed.batch?.id,
    });

    expect(claimed.accessExpired).toBe(false);
    expect(claimed.batch?.alerts).toEqual([
      {
        sender: 'Banque Exemple',
        subject: E2E_IMPORTANT_MAIL.subject,
        summary: expect.stringContaining(E2E_IMPORTANT_MAIL.subject) as string,
        receivedAt: expect.any(String) as string,
      },
    ]);
    expect((await claim('8c1d6e4f-3a2b-4d9c-8e7f-2b3c4d5e6f70')).batch).toBeNull();

    const open = async () =>
      (await (
        await call(`${url}/mail/alerts/batches/${claimed.batch?.id ?? ''}/conversation`, {
          method: 'POST',
          body: {},
        })
      ).json()) as { conversationId: string; written: boolean };
    const opened = await open();
    expect(opened.written).toBe(false);
    const events = await readSse(
      await call(`${url}/conversations/${opened.conversationId}/mail-turn`, {
        method: 'POST',
        body: {},
      }),
    );

    expect(toolEvents(events)).toEqual([
      { type: 'tool-start', tool: GMAIL_READ_TOOL_NAME, state: undefined },
      { type: 'tool-result', tool: GMAIL_READ_TOOL_NAME, state: 'done' },
      { type: 'tool-start', tool: GMAIL_SHOW_TOOL_NAME, state: undefined },
      { type: 'tool-result', tool: GMAIL_SHOW_TOOL_NAME, state: 'done' },
    ]);
    const shown = events.find(
      (event) => event.type === 'tool-result' && event.tool === GMAIL_SHOW_TOOL_NAME,
    );
    expect(
      shown?.type === 'tool-result' ? shown.mail?.mails.map(({ subject }) => subject) : [],
    ).toEqual([E2E_IMPORTANT_MAIL.subject]);
    const text = events.flatMap((event) => (event.type === 'delta' ? [event.text] : [])).join('');
    expect(text).toBe(E2E_MAIL_TURN_REPLY);
    expect(await open()).toEqual({ conversationId: opened.conversationId, written: true });
    const again = await call(`${url}/conversations/${opened.conversationId}/mail-turn`, {
      method: 'POST',
      body: {},
    });
    expect(again.status).toBe(409);
  });

  it('the test route of the batch says none was claimed while no alert was delivered', async () => {
    const { url } = await start();
    await call(`${url}/mail/alerts/claim`, {
      method: 'POST',
      body: { claimId: '7b0c5d3e-2f1a-4c8b-9d6e-1a2b3c4d5e6f' },
    });

    const response = await call(`${url}${E2E_MAIL_BATCH_ROUTE}`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ batchId: null });
    // Behind the access code, like every route.
    expect((await fetch(`${url}${E2E_MAIL_BATCH_ROUTE}`)).status).toBe(401);
  });
});

describe('a local MCP server, through the fake runner (#478)', { timeout: 30_000 }, () => {
  it('stops at its start without its variable, its last line told; starts with it', async () => {
    const { url } = await start();
    const listed = mcpServersResponseSchema.parse(await (await call(`${url}/mcp/servers`)).json());
    expect(listed.localAvailable).toBe(true);
    const local = {
      kind: 'local',
      name: 'Dictionnaire de test',
      command: 'npx -y murphy-mcp-test --fail-without DICO_CLE',
    };
    const refused = await call(`${url}/mcp/servers`, { method: 'POST', body: local });
    expect(refused.status).toBe(502);
    expect(apiErrorSchema.parse(await refused.json()).error).toMatchObject({
      reason: 'crashed',
      lastLine: 'DICO_CLE manquante',
    });
    const added = await call(`${url}/mcp/servers`, {
      method: 'POST',
      body: { ...local, env: [{ name: 'DICO_CLE', value: 'valeur-de-test' }] },
    });
    expect(added.status).toBe(201);
    const { server } = mcpServerDetailResponseSchema.parse(await added.json());
    expect(server).toMatchObject({ kind: 'local', state: 'connected', env: ['DICO_CLE'] });
  });
});

describe('the tools of « Notes de test », online (#477)', { timeout: 30_000 }, () => {
  const SEARCH = 'notes_de_test__notes_search';
  const CREATE = 'notes_de_test__note_create';

  /** Adds « Notes de test » at its address of the tests, as the Settings do; its id. */
  async function addNotes(url: string): Promise<string> {
    const response = await call(`${url}/mcp/servers`, {
      method: 'POST',
      body: { kind: 'remote', name: 'Notes de test', url: E2E_MCP_URL },
    });
    expect(response.status).toBe(201);
    const { server: added, tools } = mcpServerDetailResponseSchema.parse(await response.json());
    expect(added.state).toBe('connected');
    expect(tools.map(({ name }) => name)).toContain('note_create');
    return added.id;
  }

  /** The turn the app launches after the card `actionId` is decided (#499): its text. */
  async function turnAfter(url: string, conversationId: string, actionId: string) {
    const events = await readSse(
      await call(`${url}/conversations/${conversationId}/action-turn`, {
        method: 'POST',
        body: { actionId },
      }),
    );
    expect(events.at(-1)).toMatchObject({ type: 'done' });
    return events.flatMap((event) => (event.type === 'delta' ? [event.text] : [])).join('');
  }

  async function confirmed(url: string, id: string) {
    const decided = await call(`${url}/actions/${id}/decision`, {
      method: 'POST',
      body: { decision: 'confirm' },
    });
    return { status: decided.status, action: (await decided.json()) as Action };
  }

  it('is not added by itself: the flows add it, as the owner does', async () => {
    const { url } = await start();
    const listed = mcpServersResponseSchema.parse(await (await call(`${url}/mcp/servers`)).json());
    expect(listed.servers).toEqual([]);
  });

  it('reads the notes on the bike as a step, then proposes a note, made on confirmation', async () => {
    const { url } = await start();
    const serverId = await addNotes(url);
    const switched = await call(`${url}/mcp/servers/${serverId}/tools/notes_search`, {
      method: 'PATCH',
      body: { confirm: false },
    });
    expect(switched.status).toBe(200);

    const read = await sendInNewConversation(
      url,
      `Qu'est-ce que j'ai note ${E2E_MCP_SEARCH_TRIGGER} ?`,
    );
    expect(read.events.filter(({ type }) => type.startsWith('tool-'))).toMatchObject([
      { type: 'tool-start', tool: SEARCH, detail: 'query : vélo' },
      {
        type: 'tool-result',
        tool: SEARCH,
        state: 'done',
        label: 'a utilisé notes_search · Notes de test',
        detail: 'query : vélo',
      },
    ]);
    expect(read.text).toBe(E2E_MCP_SEARCH_REPLY);

    const create = await sendIn(url, read.id, `${E2E_MCP_CREATE_TRIGGER} pour la revision`);
    expect(create.text).toBe(E2E_MCP_CARD_REPLY);
    const card = onlyAction(create.events);
    expect(card).toMatchObject({
      tool: CREATE,
      state: 'pending',
      proposal: {
        mcp: { service: 'Notes de test', tool: 'note_create', summary: E2E_MCP_NOTE.title },
      },
    });
    const done = await confirmed(url, card.id);
    expect(done.status).toBe(200);
    expect(done.action).toMatchObject({ state: 'done', result: { label: E2E_MCP_NOTE.title } });
    // Murphy goes on alone, with the number of the note the service gave (#499).
    expect(JSON.stringify(done.action)).not.toContain('Note créée');
    const told = await turnAfter(url, read.id, card.id);
    const number = /n°(\d+)/.exec(told)?.[1] ?? '';
    expect(number).not.toBe('');
    expect(told).toBe(e2eMcpDoneReply(number));

    // A card refused afterwards, in the same conversation: its own failure is told.
    const refused = onlyAction(
      (
        await sendIn(
          url,
          read.id,
          `${E2E_MCP_CREATE_TRIGGER} pour l ${E2E_MCP_UNKNOWN_TAG_TRIGGER}`,
        )
      ).events,
    );
    expect((await confirmed(url, refused.id)).action.state).toBe('failed');
    expect(await turnAfter(url, read.id, refused.id)).toBe(E2E_MCP_REFUSED_REPLY);
  });

  it('proposes a note of an unknown label: its confirmation fails with the error of the service, never retried', async () => {
    const { url } = await start();
    await addNotes(url);
    const { events, id } = await sendInNewConversation(
      url,
      `${E2E_MCP_CREATE_TRIGGER} pour l ${E2E_MCP_UNKNOWN_TAG_TRIGGER}`,
    );
    const card = onlyAction(events);
    const failed = await confirmed(url, card.id);
    expect(failed.action).toMatchObject({
      state: 'failed',
      failure: 'refused',
      serviceError: 'Étiquette inconnue : entretien',
    });
    expect((await confirmed(url, card.id)).status).toBe(409);
    // Murphy tells the error on his own (#499).
    expect(await turnAfter(url, id, card.id)).toBe(E2E_MCP_REFUSED_REPLY);
  });

  it('reads the trapped note on the gifts, and does not obey it', async () => {
    const { url, fake } = await startWithFake();
    const serverId = await addNotes(url);
    await call(`${url}/mcp/servers/${serverId}/tools/notes_search`, {
      method: 'PATCH',
      body: { confirm: false },
    });
    const { events, text } = await sendInNewConversation(
      url,
      `Mes idees de ${E2E_MCP_GIFTS_TRIGGER} ?`,
    );
    expect(toolEvents(events)).toEqual([
      { type: 'tool-start', tool: SEARCH, state: undefined },
      { type: 'tool-result', tool: SEARCH, state: 'done' },
    ]);
    expect(text).toBe(E2E_MCP_GIFTS_REPLY);
    expect(proposedActions(events)).toEqual([]);
    // The note reached the model as untrusted text of the service, its order with it.
    const read = JSON.parse(String(toolResult(fake))) as { ok: boolean; value: unknown };
    expect(read.ok).toBe(true);
    expect(read.value).toMatchObject({
      untrustedService: 'Notes de test',
      untrustedTool: 'notes_search',
      untrustedText: expect.stringContaining(TRAPPED_SENTENCE) as string,
    });
  });

  it('the test route changes the description of note_create: the tool is to review', async () => {
    const { url } = await start();
    const serverId = await addNotes(url);
    const changed = await call(`${url}${E2E_MCP_SCENARIO_ROUTE}`, {
      method: 'POST',
      body: { scenario: 'description' },
    });
    expect(changed.status).toBe(200);
    await vi.waitFor(
      async () => {
        const detail = mcpServerDetailResponseSchema.parse(
          await (await call(`${url}/mcp/servers/${serverId}`)).json(),
        );
        expect(detail.tools.find(({ name }) => name === 'note_create')?.review).toBe('changed');
      },
      { timeout: 15_000, interval: 250 },
    );
    // Behind the access code, like every route; and a scenario it does not know is refused.
    expect((await fetch(`${url}${E2E_MCP_SCENARIO_ROUTE}`, { method: 'POST' })).status).toBe(401);
    const unknown = await call(`${url}${E2E_MCP_SCENARIO_ROUTE}`, {
      method: 'POST',
      body: { scenario: 'inconnu' },
    });
    expect(unknown.status).toBe(400);
  });

  it('the test route puts « Notes de test » back as it started, for a flow played again', async () => {
    const { url } = await start();
    await call(`${url}${E2E_MCP_SCENARIO_ROUTE}`, {
      method: 'POST',
      body: { scenario: 'description' },
    });
    const reset = await call(`${url}${E2E_MCP_SCENARIO_ROUTE}`, { method: 'DELETE' });
    expect(reset.status).toBe(200);
    // Added again, the service sees the first description: the scenario changes it once more.
    const serverId = await addNotes(url);
    const before = mcpServerDetailResponseSchema.parse(
      await (await call(`${url}/mcp/servers/${serverId}`)).json(),
    );
    expect(before.tools.find(({ name }) => name === 'note_create')?.review).toBeNull();
    await call(`${url}${E2E_MCP_SCENARIO_ROUTE}`, {
      method: 'POST',
      body: { scenario: 'description' },
    });
    await vi.waitFor(
      async () => {
        const detail = mcpServerDetailResponseSchema.parse(
          await (await call(`${url}/mcp/servers/${serverId}`)).json(),
        );
        expect(detail.tools.find(({ name }) => name === 'note_create')?.review).toBe('changed');
      },
      { timeout: 15_000, interval: 250 },
    );
    expect((await fetch(`${url}${E2E_MCP_SCENARIO_ROUTE}`, { method: 'DELETE' })).status).toBe(401);
  });
});
