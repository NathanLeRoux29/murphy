import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunningServer } from '../src/start.js';
import { E2E_ACCESS_TOKEN, E2E_REPLY, startE2eServer } from './e2eServer.js';
import { closedPortUrl } from './fakeLlm.js';
import { readSse } from './helpers.js';

const silent = { write: () => undefined };

let server: (RunningServer & { dataDir: string }) | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  await server?.stop();
  server = undefined;
});

async function start() {
  server = await startE2eServer({ port: 0, host: '127.0.0.1', loggerStream: silent });
  return { server, url: `http://127.0.0.1:${String(server.port)}` };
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

  it('stops cleanly: the port is closed and the temporary database is gone', async () => {
    const { server: running, url } = await start();
    expect(existsSync(running.dataDir)).toBe(true);
    await expect(running.stop()).resolves.toEqual({ deadlineReached: false });
    server = undefined;
    expect(existsSync(running.dataDir)).toBe(false);
    await expect(fetch(`${url}/health`)).rejects.toThrow();
  });
});
