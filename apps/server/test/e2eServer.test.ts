import { existsSync, readdirSync } from 'node:fs';
import { connect } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunningServer } from '../src/start.js';
import { E2E_ACCESS_TOKEN, E2E_REPLY, e2eTitle, startE2eServer } from './e2eServer.js';
import { closedPortUrl, startFakeLlm, type FakeLlm } from './fakeLlm.js';
import { FAKE_WEATHER_REPORT } from './fakeWeather.js';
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

  it('answers the weather from a fake service, never from Open-Meteo', async () => {
    const fakes: FakeLlm[] = [];
    server = await startE2eServer({
      port: 0,
      loggerStream: silent,
      startFake: async (options) => {
        const fake = await startFakeLlm(options);
        fakes.push(fake);
        return fake;
      },
    });
    const [fake] = fakes;
    if (fake === undefined) throw new Error('the fake model should have started');
    fake.enqueueStream({
      kind: 'toolCalls',
      calls: [{ name: 'weather', arguments: '{"city":"Villefictive"}' }],
    });
    const url = `http://127.0.0.1:${String(server.port)}`;
    const created = await call(`${url}/conversations`, { method: 'POST', body: {} });
    const { id } = (await created.json()) as { id: string };

    const reply = await call(`${url}/conversations/${id}/messages`, {
      method: 'POST',
      body: { content: 'Quel temps fait-il ?' },
    });
    const events = await readSse(reply);
    const text = events.flatMap((event) => (event.type === 'delta' ? [event.text] : [])).join('');
    expect(text).toBe(E2E_REPLY);
    const followUp = fake.requests.filter((request) => request.stream)[1]?.body as {
      messages: { role: string; content: unknown }[];
    };
    const result = followUp.messages.find((message) => message.role === 'tool');
    expect(result?.content).toBe(JSON.stringify({ ok: true, value: FAKE_WEATHER_REPORT }));
  });

  it('offers no web search: no service is injected, and SEARXNG_URL is never read from the environment', async () => {
    vi.stubEnv('SEARXNG_URL', 'http://127.0.0.1:9');
    const fakes: FakeLlm[] = [];
    server = await startE2eServer({
      port: 0,
      loggerStream: silent,
      startFake: async (options) => {
        const fake = await startFakeLlm(options);
        fakes.push(fake);
        return fake;
      },
    });
    const url = `http://127.0.0.1:${String(server.port)}`;
    const created = await call(`${url}/conversations`, { method: 'POST', body: {} });
    const { id } = (await created.json()) as { id: string };
    await readSse(
      await call(`${url}/conversations/${id}/messages`, {
        method: 'POST',
        body: { content: 'Cherche des crêpes' },
      }),
    );

    const first = fakes[0]?.requests.find((request) => request.stream)?.body as {
      tools: { function: { name: string } }[];
    };
    expect(first.tools.map((tool) => tool.function.name)).toEqual(['datetime', 'weather']);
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
        startFake: async (options) => {
          const fake = await startFakeLlm(options);
          fakes.push(fake);
          return fake;
        },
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
