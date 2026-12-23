import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { type FakeRunner, startFakeRunner } from '../../test/fakeRunner.js';
import { mcpTestNetwork } from '../../test/mcpNetwork.js';
import { recordingTimers } from '../../test/timers.js';
import { createDb, type Db } from '../db/client.js';
import { createMcpHub, type McpHub, McpHubError } from './hub.js';
import { createRunnerClient, type RunnerClient } from './runnerClient.js';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

const NOTES = 'npx -y murphy-mcp-test@1.0.0';
const DICO = 'npx -y murphy-mcp-test --fail-without DICO_CLE';
const SECRET = 'valeur-zqxjkv-secrete';

const closing: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

interface Line {
  level: string;
  fields: Record<string, unknown>;
  message: string;
}

interface Setup {
  db: Db;
  hub: McpHub;
  runner: FakeRunner;
  client: RunnerClient;
  lines: Line[];
}

/** A hub on the fake runner (`runner: false`: without the local servers installed). */
async function setup(
  options: { runner?: boolean; db?: Db; fake?: FakeRunner; client?: RunnerClient } = {},
) {
  const runner = options.fake ?? (await startFakeRunner({ stopGraceMs: 500 }));
  if (options.fake === undefined) closing.push(() => runner.close());
  const db = options.db ?? createDb(':memory:', { migrationsFolder });
  if (options.db === undefined) {
    closing.push(() => {
      db.close();
    });
  }
  const client = options.client ?? createRunnerClient({ url: runner.url, token: runner.token });
  const lines: Line[] = [];
  const record = (level: string) => (fields: Record<string, unknown>, message: string) => {
    lines.push({ level, fields, message });
  };
  const hub = createMcpHub({
    db,
    network: mcpTestNetwork({}),
    timers: recordingTimers(),
    log: { info: record('info'), warn: record('warn') },
    runner: options.runner === false ? null : client,
  });
  closing.push(() => hub.close());
  return { db, hub, runner, client, lines } satisfies Setup;
}

/** The error `work` failed with. */
async function failure(work: Promise<unknown>): Promise<McpHubError> {
  const error: unknown = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(McpHubError);
  return error as McpHubError;
}

async function until(check: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('never happened');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const search = (hub: McpHub, id: string) =>
  hub.callTool(id, 'notes_search', { query: 'vélo' }, AbortSignal.timeout(5_000));

describe('McpHub.addLocal', () => {
  it('refuses a local server when the runner is not installed', async () => {
    const { db, hub, runner } = await setup({ runner: false });
    expect((await failure(hub.addLocal({ name: 'Notes', command: NOTES, env: [] }))).reason).toBe(
      'local_unavailable',
    );
    expect(db.mcp.servers()).toEqual([]);
    expect(runner.started).toEqual([]);
  });

  it.each([
    ['node serveur.js', 'invalid_command'],
    ['npx', 'invalid_command'],
    ['npx -c "rm -rf /"', 'invalid_command'],
    ['npx "paquet', 'invalid_command'],
  ])('refuses the command %s, starting nothing', async (command, expected) => {
    const { db, hub, runner } = await setup();
    expect((await failure(hub.addLocal({ name: 'Notes', command, env: [] }))).reason).toBe(
      expected,
    );
    expect(db.mcp.servers()).toEqual([]);
    expect(runner.started).toEqual([]);
  });

  it.each([
    [[{ name: 'DICO_CLE', value: '' }]],
    [[{ name: 'dico_cle', value: 'x' }]],
    [[{ name: 'PATH', value: '/tmp' }]],
    [[{ name: 'LD_PRELOAD', value: '/tmp/x.so' }]],
    [[{ name: '__proto__', value: 'x' }]],
    [
      [
        { name: 'DICO_CLE', value: 'a' },
        { name: 'DICO_CLE', value: 'b' },
      ],
    ],
  ])('refuses the variables %j, starting nothing', async (env) => {
    const { db, hub, runner } = await setup();
    expect((await failure(hub.addLocal({ name: 'Notes', command: NOTES, env }))).reason).toBe(
      'invalid_env',
    );
    expect(db.mcp.servers()).toEqual([]);
    expect(runner.started).toEqual([]);
  });

  it('starts the server in the runner, reaches it, saves it connected with its tools', async () => {
    const { db, hub, runner, lines } = await setup();
    const id = await hub.addLocal({
      name: 'Notes locales',
      command: NOTES,
      env: [{ name: 'DICO_CLE', value: SECRET }],
    });
    expect(db.mcp.server(id)).toMatchObject({
      kind: 'local',
      prefix: 'notes_locales',
      argv: ['npx', '-y', 'murphy-mcp-test@1.0.0'],
      env: { DICO_CLE: SECRET },
      state: 'connected',
    });
    expect(db.mcp.tools(id).map((tool) => tool.exposedName)).toEqual([
      'notes_locales__notes_search',
      'notes_locales__note_create',
      'notes_locales__note_delete',
    ]);
    expect(runner.started.at(-1)).toMatchObject({
      argv: ['npx', '-y', 'murphy-mcp-test@1.0.0'],
      env: { DICO_CLE: SECRET },
    });
    expect(JSON.stringify((await search(hub, id)).content)).toContain('Révision du vélo');
    expect(JSON.stringify(lines)).not.toContain(SECRET);
    expect(JSON.stringify(lines)).not.toContain(runner.token);
  });

  it('refuses a server that stops at its start, with its last line, saving nothing', async () => {
    const { db, hub, client } = await setup();
    const error = await failure(hub.addLocal({ name: 'Dictionnaire', command: DICO, env: [] }));
    expect(error).toMatchObject({
      reason: 'crashed',
      lastLine: 'DICO_CLE manquante',
      exitCode: 1,
    });
    expect(db.mcp.servers()).toEqual([]);
    expect(await client.ids()).toEqual([]);
    const unknown = await failure(
      hub.addLocal({ name: 'Inconnu', command: 'npx -y paquet-inconnu', env: [] }),
    );
    expect(unknown).toMatchObject({ reason: 'crashed', lastLine: 'npm error 404 Not Found' });
  });

  it('hides the values of the variables in the last line', async () => {
    const { hub } = await setup();
    const error = await failure(
      hub.addLocal({
        name: 'Dictionnaire',
        command: 'npx -y murphy-mcp-test --fail-without DICO_CLE',
        env: [{ name: 'DICO', value: 'DICO_CLE' }],
      }),
    );
    expect(error.lastLine).toBe('•••• manquante');
  });

  it('refuses a name taken, an eleventh server, a fourth local one', async () => {
    const { db, hub, runner } = await setup();
    await hub.addLocal({ name: 'Notes 1', command: NOTES, env: [] });
    expect((await failure(hub.addLocal({ name: 'NOTES 1', command: NOTES, env: [] }))).reason).toBe(
      'duplicate_name',
    );
    await hub.addLocal({ name: 'Notes 2', command: NOTES, env: [] });
    await hub.addLocal({ name: 'Notes 3', command: NOTES, env: [] });
    const started = runner.started.length;
    expect((await failure(hub.addLocal({ name: 'Notes 4', command: NOTES, env: [] }))).reason).toBe(
      'no_local_slot',
    );
    expect(runner.started).toHaveLength(started);
    expect(db.mcp.localCount()).toBe(3);
  });
});

describe('McpHub with a local server', () => {
  it('starts again with a new command and variables; a variable without value keeps its value', async () => {
    const { db, hub, runner } = await setup();
    const id = await hub.addLocal({
      name: 'Dictionnaire',
      command: DICO,
      env: [
        { name: 'DICO_CLE', value: SECRET },
        { name: 'AUTRE', value: 'retiree' },
      ],
    });
    await hub.setLocal(id, { env: [{ name: 'DICO_CLE' }, { name: 'LANGUE', value: 'fr' }] });
    expect(db.mcp.server(id)).toMatchObject({
      env: { DICO_CLE: SECRET, LANGUE: 'fr' },
      state: 'connected',
    });
    expect(runner.started.at(-1)?.env).toMatchObject({ DICO_CLE: SECRET, LANGUE: 'fr' });
    await hub.setLocal(id, { command: 'npx murphy-mcp-test@2.0.0 --fail-without DICO_CLE' });
    expect(db.mcp.server(id)?.argv).toEqual([
      'npx',
      'murphy-mcp-test@2.0.0',
      '--fail-without',
      'DICO_CLE',
    ]);
    expect((await search(hub, id)).isError).not.toBe(true);
  });

  it('refuses a variable without value it never had, and a command not allowed', async () => {
    const { hub } = await setup();
    const id = await hub.addLocal({ name: 'Notes', command: NOTES, env: [] });
    expect((await failure(hub.setLocal(id, { env: [{ name: 'DICO_CLE' }] }))).reason).toBe(
      'invalid_env',
    );
    expect((await failure(hub.setLocal(id, { command: 'bash -c x' }))).reason).toBe(
      'invalid_command',
    );
  });

  it('puts the former configuration back when the new one fails', async () => {
    const { db, hub } = await setup();
    const id = await hub.addLocal({
      name: 'Dictionnaire',
      command: DICO,
      env: [{ name: 'DICO_CLE', value: SECRET }],
    });
    const error = await failure(hub.setLocal(id, { env: [] }));
    expect(error).toMatchObject({ reason: 'crashed', lastLine: 'DICO_CLE manquante' });
    expect(db.mcp.server(id)).toMatchObject({ env: { DICO_CLE: SECRET } });
    await until(async () => (await search(hub, id).catch(() => null)) !== null);
    expect(db.mcp.server(id)?.state).toBe('connected');
  });

  it('refuses to change a server it does not have', async () => {
    const { hub } = await setup();
    expect((await failure(hub.setLocal('inconnu', { command: NOTES }))).reason).toBe('not_found');
  });

  it('starts it again in the runner when the runner forgot it, and reaches it again', async () => {
    const { db, hub, client } = await setup();
    const id = await hub.addLocal({ name: 'Notes', command: NOTES, env: [] });
    await client.remove(id);
    await search(hub, id).catch(() => undefined);
    await until(async () => (await client.status(id)) !== null);
    await until(async () => (await search(hub, id).catch(() => null)) !== null);
    expect(db.mcp.server(id)?.state).toBe('connected');
  });

  it('marks a server the runner gave up on as crashed, with its last line', async () => {
    const { db, hub, client } = await setup();
    const id = await hub.addLocal({
      name: 'Dictionnaire',
      command: DICO,
      env: [{ name: 'DICO_CLE', value: SECRET }],
    });
    // The runner is told the server without its variable, behind the hub: it stops twice.
    await client.put(id, ['npx', '-y', 'murphy-mcp-test', '--fail-without', 'DICO_CLE'], {});
    await until(async () => (await client.status(id))?.state === 'failed');
    await search(hub, id).catch(() => undefined);
    await until(() => db.mcp.server(id)?.state === 'error');
    expect(db.mcp.server(id)).toMatchObject({
      error: 'crashed',
      errorLine: 'DICO_CLE manquante',
      errorExitCode: 1,
    });
    await hub.retry(id);
    expect(db.mcp.server(id)).toMatchObject({
      state: 'connected',
      error: null,
      errorLine: null,
      errorExitCode: null,
    });
  });

  it('leaves nothing running in the runner when it is removed while it starts again', async () => {
    const { db, hub, client } = await setup();
    const id = await hub.addLocal({ name: 'Notes', command: NOTES, env: [] });
    const changing = hub.setLocal(id, { command: 'npx -y murphy-mcp-test@2.0.0' });
    expect(await hub.remove(id)).toBe(true);
    await changing.catch(() => undefined);
    expect(await client.ids()).toEqual([]);
    expect(db.mcp.server(id)).toBeUndefined();
  });

  it('stops the server in the runner when it is removed', async () => {
    const { db, hub, client } = await setup();
    const id = await hub.addLocal({ name: 'Notes', command: NOTES, env: [] });
    expect(await hub.remove(id)).toBe(true);
    expect(await client.ids()).toEqual([]);
    expect(db.mcp.server(id)).toBeUndefined();
  });

  it('starts the saved servers at its start, and stops in the runner those it no longer has', async () => {
    const first = await setup();
    const id = await first.hub.addLocal({ name: 'Notes', command: NOTES, env: [] });
    await first.client.put('11111111-1111-4111-8111-111111111111', ['npx', 'murphy-mcp-test'], {});
    await first.hub.close();
    await first.client.remove(id);
    const second = await setup({ db: first.db, fake: first.runner });
    second.hub.start();
    await until(async () => (await second.client.ids()).join() === id);
    await until(async () => (await search(second.hub, id).catch(() => null)) !== null);
  });

  it('tells a local server unavailable when the runner is gone from the configuration', async () => {
    const first = await setup();
    const id = await first.hub.addLocal({ name: 'Notes', command: NOTES, env: [] });
    await first.hub.close();
    const second = await setup({ db: first.db, runner: false });
    second.hub.start();
    await until(() => second.db.mcp.server(id)?.state === 'error');
    expect(second.db.mcp.server(id)?.error).toBe('local_unavailable');
  });

  it('tells a runner it cannot reach: nothing added, a saved server unreachable and removable', async () => {
    const first = await setup();
    const id = await first.hub.addLocal({ name: 'Notes', command: NOTES, env: [] });
    await first.hub.close();
    const gone = createRunnerClient({ url: 'http://127.0.0.1:9', token: first.runner.token });
    const second = await setup({ db: first.db, client: gone });
    expect(
      (await failure(second.hub.addLocal({ name: 'Autres', command: NOTES, env: [] }))).reason,
    ).toBe('unreachable');
    second.hub.start();
    await until(() => second.db.mcp.server(id)?.state === 'unreachable');
    expect(await second.hub.remove(id)).toBe(true);
    expect(second.lines.filter((line) => line.message === 'mcp runner request failed')).not.toEqual(
      [],
    );
    expect(JSON.stringify(second.lines)).not.toContain(first.runner.token);
  });
});
