import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';

import { directLauncher, type DirectLauncher } from '../test/directLauncher.js';
import { type RunningRunner, startRunner } from './runner.js';

const TOKEN = 'jeton-du-runner-de-test-0123456789abcdef';
const ID = '3f2b8c1e-5d4a-4c1b-9e7f-0a1b2c3d4e5f';
const NOTES = ['npx', '-y', 'murphy-mcp-test'];

const closing: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

interface Setup {
  runner: RunningRunner;
  launcher: DirectLauncher;
  lines: { level: string; fields: Record<string, unknown>; message: string }[];
  clock: { now: number };
  api: (method: string, path: string, body?: unknown, token?: string | null) => Promise<Response>;
}

async function setup(options: { stopGraceMs?: number } = {}): Promise<Setup> {
  const launcher = directLauncher();
  closing.push(() => {
    launcher.dispose();
  });
  const lines: Setup['lines'] = [];
  const record = (level: string) => (fields: Record<string, unknown>, message: string) => {
    lines.push({ level, fields, message });
  };
  const clock = { now: 1_000_000 };
  const runner = await startRunner({
    token: TOKEN,
    host: '127.0.0.1',
    port: 0,
    launcher,
    log: { info: record('info'), warn: record('warn') },
    now: () => clock.now,
    ...options,
  });
  closing.push(() => runner.close());
  const api = (method: string, path: string, body?: unknown, token: string | null = TOKEN) =>
    fetch(`${runner.url}${path}`, {
      method,
      headers: {
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { runner, launcher, lines, clock, api };
}

/** An MCP client on the relay of the server `id`. */
async function connect(runner: RunningRunner, id = ID): Promise<Client> {
  const client = new Client({ name: 'essai', version: '1.0.0' }, { logger: {} });
  closing.push(() => client.close());
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${runner.url}/servers/${id}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
    }),
  );
  return client;
}

/** Waits until `check` holds, 5 s at most. */
async function until(check: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('never happened');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

interface Status {
  state?: string;
  exitCode?: number;
  lastLine?: string;
}

async function stateOf(setup: Setup, id = ID): Promise<Status> {
  return (await (await setup.api('GET', `/servers/${id}`)).json()) as Status;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('the token of the runner', () => {
  it('is asked on every route, compared whole', async () => {
    const { api } = await setup();
    for (const [method, path] of [
      ['GET', '/health'],
      ['GET', '/servers'],
      ['PUT', `/servers/${ID}`],
      ['GET', `/servers/${ID}`],
      ['DELETE', `/servers/${ID}`],
      ['POST', `/servers/${ID}/mcp`],
    ] as const) {
      for (const token of [null, 'mauvais', TOKEN.slice(0, -1), `${TOKEN}x`]) {
        const response = await api(method, path, undefined, token);
        expect(response.status).toBe(401);
        expect(await response.text()).not.toContain(TOKEN);
      }
    }
    expect((await api('GET', '/health')).status).toBe(200);
  });
});

describe('PUT /servers/:id', () => {
  it('starts the server, whose tools answer through the relay', async () => {
    const setup0 = await setup();
    const response = await setup0.api('PUT', `/servers/${ID}`, { argv: NOTES, env: {} });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ state: 'starting' });
    const client = await connect(setup0.runner);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['notes_search', 'note_create', 'note_delete']);
    const result = await client.callTool({ name: 'notes_search', arguments: { query: 'vélo' } });
    expect(JSON.stringify(result.content)).toContain('Révision du vélo');
    expect(await stateOf(setup0)).toEqual({ state: 'running' });
    expect(await (await setup0.api('GET', '/servers')).json()).toEqual({ servers: [ID] });
  });

  it('gives the server an environment made from nothing, its variables alone', async () => {
    const { api, launcher } = await setup();
    await api('PUT', `/servers/${ID}`, { argv: NOTES, env: { DICO_CLE: 'secret' } });
    expect(launcher.started).toHaveLength(1);
    const [start] = launcher.started;
    expect(start?.argv).toEqual(NOTES);
    expect(start?.env).toEqual({
      DICO_CLE: 'secret',
      PATH: '/usr/local/bin:/usr/bin:/bin',
      HOME: launcher.home(1),
      TMPDIR: `${launcher.home(1)}/tmp`,
      npm_config_cache: `${launcher.home(1)}/.npm`,
      npm_config_update_notifier: 'false',
      UV_CACHE_DIR: `${launcher.home(1)}/.cache/uv`,
      UV_PYTHON_INSTALL_DIR: `${launcher.home(1)}/.local/share/uv/python`,
      NODE_OPTIONS: '--max-old-space-size=384',
    });
    expect(JSON.stringify(start?.env)).not.toContain(TOKEN);
  });

  it.each([
    [{ argv: 'npx -y murphy-mcp-test' }, 'invalid_command'],
    [{ argv: ['sh', '-c', 'npx murphy-mcp-test'] }, 'invalid_command'],
    [{ argv: ['npx', '--call', 'id'] }, 'invalid_command'],
    [{ argv: NOTES, env: { LD_PRELOAD: '/x.so' } }, 'invalid_env'],
    [{ argv: NOTES, env: { PATH: '/tmp' } }, 'invalid_env'],
  ])('refuses %j, starting nothing', async (body, reason) => {
    const { api, launcher } = await setup();
    const response = await api('PUT', `/servers/${ID}`, body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: reason });
    expect(launcher.started).toHaveLength(0);
  });

  it('refuses a body that is not JSON, and an identifier that is not one', async () => {
    const { runner, api } = await setup();
    const bad = await fetch(`${runner.url}/servers/${ID}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: '{',
    });
    expect(bad.status).toBe(400);
    expect((await api('PUT', '/servers/..%2Fetc', { argv: NOTES })).status).toBe(404);
    expect((await api('GET', '/ailleurs')).status).toBe(404);
    expect((await api('POST', '/servers')).status).toBe(405);
  });

  it('runs 3 servers at most, one per slot', async () => {
    const { api, launcher } = await setup();
    const ids = ['a1', 'a2', 'a3', 'a4'];
    const statuses: number[] = [];
    for (const id of ids)
      statuses.push((await api('PUT', `/servers/${id}`, { argv: NOTES })).status);
    expect(statuses).toEqual([200, 200, 200, 409]);
    expect(await (await api('PUT', '/servers/a4', { argv: NOTES })).json()).toEqual({
      error: 'no_slot',
    });
    expect(launcher.started.map((start) => start.slot)).toEqual([1, 2, 3]);
    expect((await api('DELETE', '/servers/a2')).status).toBe(204);
    expect((await api('PUT', '/servers/a4', { argv: NOTES })).status).toBe(200);
    expect(launcher.started.at(-1)?.slot).toBe(2);
  });

  it('keeps a server that runs with the same command, starts it again with another', async () => {
    const { api, launcher } = await setup();
    await api('PUT', `/servers/${ID}`, { argv: NOTES, env: { A: '1' } });
    await api('PUT', `/servers/${ID}`, { argv: NOTES, env: { A: '1' } });
    expect(launcher.started).toHaveLength(1);
    const first = launcher.started.length;
    await api('PUT', `/servers/${ID}`, { argv: NOTES, env: { A: '2' } });
    expect(launcher.started).toHaveLength(first + 1);
    expect(launcher.started.at(-1)?.slot).toBe(1);
  });
});

describe('a server that stops', () => {
  it('is started again once, then failed, its last line without the values', async () => {
    const setup0 = await setup();
    const { api, launcher } = setup0;
    await api('PUT', `/servers/${ID}`, {
      argv: [...NOTES, '--fail-without', 'DICO_CLE'],
      env: { AUTRE: 'valeur-cachee' },
    });
    await until(async () => (await stateOf(setup0)).state === 'failed');
    expect(launcher.started).toHaveLength(2);
    expect(await stateOf(setup0)).toEqual({
      state: 'failed',
      exitCode: 1,
      lastLine: 'DICO_CLE manquante',
    });
    // Given up on, its slot is emptied: the processes it left behind ended with it.
    await until(() => launcher.cleared.includes(1));
    expect(launcher.cleared).toEqual([1]);
  });

  it('hides the values of its variables in its last line', async () => {
    const setup0 = await setup();
    await setup0.api('PUT', `/servers/${ID}`, {
      argv: ['npx', 'murphy-fuite'],
      env: { DICO_CLE: 'sk-tres-secret' },
    });
    await until(async () => (await stateOf(setup0)).state === 'failed');
    expect(await stateOf(setup0)).toEqual({
      state: 'failed',
      exitCode: 3,
      lastLine: 'Clé refusée : ••••',
    });
    const logged = JSON.stringify(setup0.lines);
    expect(logged).not.toContain('sk-tres-secret');
    expect(logged).not.toContain('Clé refusée');
    expect(logged).not.toContain('murphy-fuite');
  });

  it('is started again past 10 minutes after the first stop', async () => {
    const setup0 = await setup();
    const { api, launcher, clock, runner } = setup0;
    await api('PUT', `/servers/${ID}`, { argv: [...NOTES, '--crash-after', '1'] });
    const callOnce = async () => {
      const client = await connect(runner);
      await client.callTool({ name: 'notes_search', arguments: { query: 'vélo' } });
    };
    await callOnce();
    await until(() => launcher.started.length === 2);
    clock.now += 10 * 60_000 + 1;
    await callOnce();
    await until(() => launcher.started.length === 3);
    await callOnce();
    await until(async () => (await stateOf(setup0)).state === 'failed');
    expect(launcher.started).toHaveLength(3);
  });

  it('answers the requests it left waiting, at once', async () => {
    const setup0 = await setup();
    await setup0.api('PUT', `/servers/${ID}`, { argv: NOTES });
    const client = await connect(setup0.runner);
    const slow = client.callTool({ name: 'notes_search', arguments: { query: 'lent' } });
    const started = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 200));
    await setup0.api('DELETE', `/servers/${ID}`);
    await expect(slow).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('is stopped by a line past 4 MB', async () => {
    const setup0 = await setup();
    await setup0.api('PUT', `/servers/${ID}`, { argv: ['npx', 'murphy-bavard'] });
    await until(async () => (await stateOf(setup0)).state === 'failed');
    expect(setup0.lines.some((line) => line.message === 'mcp server line too large')).toBe(true);
  });
});

describe('a new client', () => {
  it('gets a server started again, the former session forgotten', async () => {
    const { api, launcher, runner } = await setup();
    await api('PUT', `/servers/${ID}`, { argv: NOTES });
    const first = await connect(runner);
    await first.listTools();
    const second = await connect(runner);
    expect((await second.listTools()).tools).toHaveLength(3);
    expect(launcher.started).toHaveLength(2);
    await expect(first.listTools()).rejects.toThrow();
  });
});

describe('DELETE /servers/:id', () => {
  it('ends the group of the server, deaf ones by SIGKILL, then empties its slot', async () => {
    const setup0 = await setup({ stopGraceMs: 300 });
    const { api, launcher, runner } = setup0;
    await api('PUT', `/servers/${ID}`, { argv: ['npx', 'murphy-sourd'] });
    let child = 0;
    await until(async () => {
      const line = (await stateOf(setup0)).lastLine;
      child = Number(/enfant (\d+)/.exec(String(line))?.[1] ?? 0);
      return child > 0;
    });
    expect(alive(child)).toBe(true);
    const response = await api('DELETE', `/servers/${ID}`);
    expect(response.status).toBe(204);
    await until(() => !alive(child));
    expect(launcher.cleared).toEqual([1]);
    expect((await api('GET', `/servers/${ID}`)).status).toBe(404);
    expect((await api('DELETE', `/servers/${ID}`)).status).toBe(404);
    expect((await api('POST', `/servers/${ID}/mcp`)).status).toBe(404);
    expect(await (await api('GET', '/servers')).json()).toEqual({ servers: [] });
    expect(runner.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });
});

describe('the log of the runner', () => {
  it('holds identifiers, numbers and fixed reasons, never a command nor a value', async () => {
    const setup0 = await setup();
    await setup0.api('PUT', `/servers/${ID}`, {
      argv: [...NOTES, '--fail-without', 'DICO_CLE'],
      env: { AUTRE: 'valeur-cachee' },
    });
    await until(async () => (await stateOf(setup0)).state === 'failed');
    const logged = JSON.stringify(setup0.lines);
    for (const secret of ['valeur-cachee', 'AUTRE', 'murphy-mcp-test', 'manquante', TOKEN]) {
      expect(logged).not.toContain(secret);
    }
    expect(setup0.lines.map((line) => line.message)).toContain('mcp server failed');
  });
});
