import { afterEach, describe, expect, it } from 'vitest';

import { startFakeRunner } from '../../test/fakeRunner.js';
import { type Route, startLocalHttpServer } from '../../test/httpServer.js';
import { systemTimers } from '../timers.js';
import { connectLocal } from './remote.js';
import { createRunnerClient, RunnerError } from './runnerClient.js';

const ID = '3f2b8c1e-5d4a-4c1b-9e7f-0a1b2c3d4e5f';
const NOTES = ['npx', '-y', 'murphy-mcp-test'];

const closing: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

async function fakeRunner() {
  const runner = await startFakeRunner();
  closing.push(() => runner.close());
  return { runner, client: createRunnerClient({ url: runner.url, token: runner.token }) };
}

async function until(check: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('never happened');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('createRunnerClient', () => {
  it('starts a server, tells its state, lists it, then stops it', async () => {
    const { client } = await fakeRunner();
    expect(await client.put(ID, NOTES, { DICO_CLE: 'secret' })).toBe('starting');
    expect(await client.status(ID)).toEqual({ state: 'starting' });
    expect(await client.ids()).toEqual([ID]);
    await client.remove(ID);
    expect(await client.status(ID)).toBeNull();
    expect(await client.ids()).toEqual([]);
    await client.remove(ID);
  });

  it('tells a server that stopped, with its last line', async () => {
    const { client } = await fakeRunner();
    await client.put(ID, [...NOTES, '--fail-without', 'DICO_CLE'], {});
    await until(async () => (await client.status(ID))?.state === 'failed');
    expect(await client.status(ID)).toEqual({
      state: 'failed',
      exitCode: 1,
      lastLine: 'DICO_CLE manquante',
    });
  });

  it('tells when the 3 slots are taken', async () => {
    const { client } = await fakeRunner();
    for (const id of ['a1', 'a2', 'a3']) expect(await client.put(id, NOTES, {})).toBe('starting');
    expect(await client.put('a4', NOTES, {})).toBe('no_slot');
  });

  it('fails with a fixed reason when the runner is not there or refuses', async () => {
    const { runner } = await fakeRunner();
    const wrong = createRunnerClient({ url: runner.url, token: 'x'.repeat(40) });
    await expect(wrong.ids()).rejects.toEqual(new RunnerError('refused'));
    const gone = createRunnerClient({ url: 'http://127.0.0.1:9', token: runner.token });
    await expect(gone.status(ID)).rejects.toEqual(new RunnerError('unreachable'));
    const { client } = await fakeRunner();
    await expect(client.put(ID, ['sh', '-c', 'id'], {})).rejects.toEqual(
      new RunnerError('refused'),
    );
  });

  it('never follows a redirect, nor reads past a small answer', async () => {
    const redirect: Route = (_req, res) => {
      res.writeHead(302, { location: 'http://127.0.0.1:9/servers' }).end();
    };
    const huge: Route = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          servers: Array.from({ length: 20_000 }, (_, index) => `id-${String(index)}`),
        }),
      );
    };
    for (const route of [redirect, huge]) {
      const server = await startLocalHttpServer(route);
      closing.push(() => server.close());
      const client = createRunnerClient({ url: server.url, token: 'x'.repeat(40) });
      await expect(client.ids()).rejects.toEqual(new RunnerError('unreachable'));
    }
  });

  it('cleans and cuts the last line the runner tells, and drops one left empty', async () => {
    const answers = [
      { state: 'failed', exitCode: 1, lastLine: `a\u0007b\u202E\tc\n${'d'.repeat(500)}` },
      { state: 'failed', lastLine: '\u200B\u0001' },
    ];
    const server = await startLocalHttpServer((_req, res) => {
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify(answers.shift()));
    });
    closing.push(() => server.close());
    const client = createRunnerClient({ url: server.url, token: 'x'.repeat(40) });
    expect(await client.status(ID)).toEqual({
      state: 'failed',
      exitCode: 1,
      lastLine: `ab c ${'d'.repeat(195)}`,
    });
    expect(await client.status(ID)).toEqual({ state: 'failed' });
  });

  it('sends its token to the runner alone', async () => {
    const seen: (string | undefined)[] = [];
    const server = await startLocalHttpServer((req, res) => {
      seen.push(req.headers.authorization);
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"servers":[]}');
    });
    closing.push(() => server.close());
    const client = createRunnerClient({ url: server.url, token: 't'.repeat(40) });
    expect(await client.ids()).toEqual([]);
    expect(seen).toEqual([`Bearer ${'t'.repeat(40)}`]);
    expect(client.relayUrl(ID).href).toBe(`${server.url}/servers/${ID}/mcp`);
  });
});

describe('connectLocal', () => {
  it('reaches a local server through the relay of the runner, behind its token', async () => {
    const { runner, client } = await fakeRunner();
    await client.put(ID, NOTES, {});
    const { connection, tools } = await connectLocal(
      { url: client.relayUrl(ID), token: runner.token },
      { timers: systemTimers, timeoutMs: 10_000, onToolsChanged: () => undefined },
    );
    closing.push(() => connection.close());
    expect(tools.map((tool) => tool.name)).toEqual(['notes_search', 'note_create', 'note_delete']);
    const result = await connection.callTool(
      'notes_search',
      { query: 'vélo' },
      AbortSignal.timeout(5_000),
    );
    expect(JSON.stringify(result.content)).toContain('Révision du vélo');
  });

  it('fails with the wrong token', async () => {
    const { client } = await fakeRunner();
    await client.put(ID, NOTES, {});
    await expect(
      connectLocal(
        { url: client.relayUrl(ID), token: 'mauvais-jeton-de-quarante-caracteres-xx' },
        { timers: systemTimers, timeoutMs: 10_000, onToolsChanged: () => undefined },
      ),
    ).rejects.toThrow();
  });
});
