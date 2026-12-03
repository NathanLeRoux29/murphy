import { existsSync, readdirSync } from 'node:fs';
import { connect } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunningServer } from '../src/start.js';
import {
  E2E_ACCESS_TOKEN,
  E2E_CONVERSATION_NOT_FOUND_REPLY,
  E2E_CONVERSATION_SEARCH_REPLY,
  E2E_CONVERSATION_SEARCH_TRIGGER,
  E2E_REPLY,
  E2E_SEARCH_REPLY,
  E2E_SEARCH_TRIGGER,
  e2eTitle,
  startE2eServer,
} from './e2eServer.js';
import { closedPortUrl, startFakeLlm, type FakeLlm, type FakeLlmOptions } from './fakeLlm.js';
import { FAKE_SEARCH_RESULTS } from './fakeSearxng.js';
import { readSse } from './helpers.js';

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
    ...(host === undefined ? {} : { host }),
  });
  return { server, url: `http://127.0.0.1:${String(server.port)}` };
}

function e2eTempFolders(): string[] {
  return readdirSync(tmpdir()).filter((name) => name.startsWith('murphy-e2e-'));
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

/** Starts the e2e server and keeps its fake model, to queue answers and read its requests. */
async function startWithFake(): Promise<{ fake: FakeLlm; url: string }> {
  const fakes: FakeLlm[] = [];
  server = await startE2eServer({ port: 0, loggerStream: silent, startFake: capturing(fakes) });
  const [fake] = fakes;
  if (fake === undefined) throw new Error('the fake model should have started');
  return { fake, url: `http://127.0.0.1:${String(server.port)}` };
}

/** Creates a conversation, sends `content` in it and reads the whole reply. */
async function sendInNewConversation(url: string, content: string) {
  const created = await call(`${url}/conversations`, { method: 'POST', body: {} });
  const { id } = (await created.json()) as { id: string };
  const events = await readSse(
    await call(`${url}/conversations/${id}/messages`, { method: 'POST', body: { content } }),
  );
  const text = events.flatMap((event) => (event.type === 'delta' ? [event.text] : [])).join('');
  return { id, events, text };
}

/** What the fake model got back from the tool it called, in its request after the call. */
function toolResult(fake: FakeLlm): unknown {
  const followUp = fake.requests.filter((request) => request.stream)[1]?.body as {
    messages: { role: string; content: unknown }[];
  };
  return followUp.messages.find((message) => message.role === 'tool')?.content;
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

  it('gives a bare « Sujet : » without a user message', () => {
    expect(e2eTitle({ messages: [{ role: 'system', content: 'x' }] })).toBe('Sujet : ');
    expect(e2eTitle('pas un objet')).toBe('Sujet : ');
  });
});

describe('startE2eServer', () => {
  it('boots the real server with an obviously fake access code, and answers /health', async () => {
    const { url } = await start();
    expect(E2E_ACCESS_TOKEN).toMatch(/test/);
    const health = await call(`${url}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok', model: 'faux-modele' });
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

  it('offers the model the search in the conversations, the web search and the page reading tools', async () => {
    const { fake, url } = await startWithFake();

    await sendInNewConversation(url, 'Cherche des crêpes');

    const first = fake.requests.find((request) => request.stream)?.body as {
      tools: { function: { name: string } }[];
    };
    expect(first.tools.map((tool) => tool.function.name)).toEqual([
      'datetime',
      'search_conversations',
      'web_search',
      'read_page',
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
