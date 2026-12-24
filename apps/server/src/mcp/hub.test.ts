import { fileURLToPath } from 'node:url';

import { type McpTestServer, SERVER_NAME, startMcpTestServer } from '@murphy/mcp-test-server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { mcpTestNetwork, type McpTestNetwork } from '../../test/mcpNetwork.js';
import { manualTimers, type ManualTimers } from '../../test/timers.js';
import { createDb, type Db } from '../db/client.js';
import {
  CALL_TIMEOUT_MS,
  CONFIRM_CALL_TIMEOUT_MS,
  CHANGE_DELAY_MS,
  createMcpHub,
  type McpHub,
  McpCallError,
  McpHubError,
  REFRESH_MS,
  RETRY_MS,
} from './hub.js';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

const NOTES_URL = 'https://notes.exemple.test/mcp';
const KEY = 'cle-zqxjkv';

const closing: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

type Hosts = Record<
  string,
  { port: number } | { addresses: { address: string; family: number }[] }
>;

interface Setup {
  db: Db;
  hub: McpHub;
  hosts: Hosts;
  network: McpTestNetwork;
  timers: ManualTimers;
  server: McpTestServer;
  lines: { level: string; fields: Record<string, unknown>; message: string }[];
}

async function setup(
  options: Parameters<typeof startMcpTestServer>[0] = {},
  db?: Db,
): Promise<Setup> {
  const server = await startMcpTestServer(options);
  closing.push(() => server.close());
  const base = db ?? createDb(':memory:', { migrationsFolder });
  if (db === undefined) {
    closing.push(() => {
      base.close();
    });
  }
  const hosts: Hosts = { 'notes.exemple.test': { port: server.port } };
  const network = mcpTestNetwork(hosts);
  const timers = manualTimers();
  const lines: Setup['lines'] = [];
  const record = (level: string) => (fields: Record<string, unknown>, message: string) => {
    lines.push({ level, fields, message });
  };
  const hub = createMcpHub({
    db: base,
    network,
    timers,
    log: { info: record('info'), warn: record('warn') },
    runner: null,
  });
  closing.push(() => hub.close());
  return { db: base, hub, hosts, network, timers, server, lines };
}

/** Lets the notifications and answers on their way arrive. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

/** The reason `work` failed with. */
async function reason(work: Promise<unknown>): Promise<string> {
  const error: unknown = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(McpHubError);
  return (error as McpHubError).reason;
}

describe('McpHub.addRemote', () => {
  it('reaches the server, saves it connected, its tools on without validation', async () => {
    const { db, hub } = await setup({ key: KEY });
    const id = await hub.addRemote({ name: 'Notes de test', url: NOTES_URL, key: KEY });
    expect(db.mcp.server(id)).toMatchObject({
      name: 'Notes de test',
      prefix: 'notes_de_test',
      url: NOTES_URL,
      secret: KEY,
      authHeader: null,
      state: 'connected',
    });
    expect(db.mcp.tools(id).map((tool) => [tool.exposedName, tool.enabled, tool.confirm])).toEqual([
      ['notes_de_test__notes_search', true, false],
      ['notes_de_test__note_create', true, false],
      ['notes_de_test__note_delete', true, false],
    ]);
    const result = await hub.callTool(
      id,
      'notes_search',
      { query: 'vélo' },
      AbortSignal.timeout(5_000),
    );
    expect(JSON.stringify(result.content)).toContain('Révision du vélo');
  });

  it.each([
    ['http://notes.exemple.test/mcp', 'invalid_url'],
    ['https://user:pass@notes/mcp', 'invalid_url'],
    ['pas une adresse', 'invalid_url'],
    ['https://127.0.0.1/mcp', 'private_address'],
    ['https://nas.exemple.test/mcp', 'private_address'],
    ['https://inconnu.exemple.test/mcp', 'unreachable'],
  ])('refuses %s (%s), saving nothing', async (url, expected) => {
    const { db, hub, hosts } = await setup();
    hosts['nas.exemple.test'] = { addresses: [{ address: '10.0.0.1', family: 4 }] };
    expect(await reason(hub.addRemote({ name: 'Notes', url }))).toBe(expected);
    expect(db.mcp.servers()).toEqual([]);
  });

  it('refuses a key the server refuses, and a server asking for OAuth, saving nothing', async () => {
    const keyed = await setup({ key: KEY });
    expect(await reason(keyed.hub.addRemote({ name: 'Notes', url: NOTES_URL, key: 'autre' }))).toBe(
      'refused_key',
    );
    const error = await keyed.hub
      .addRemote({ name: 'Notes', url: NOTES_URL })
      .catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ reason: 'refused_key', status: 401 });
    expect(keyed.db.mcp.servers()).toEqual([]);
    const oauth = await setup({ oauth: true });
    expect(await reason(oauth.hub.addRemote({ name: 'Notes', url: NOTES_URL }))).toBe(
      'oauth_required',
    );
  });

  it('refuses a name taken, without its case, and an 11th server, before any request', async () => {
    const { db, hub, server } = await setup();
    await hub.addRemote({ name: 'Notes de test', url: NOTES_URL });
    const requests = server.requests.length;
    expect(await reason(hub.addRemote({ name: 'NOTES DE TEST', url: NOTES_URL }))).toBe(
      'duplicate_name',
    );
    for (let index = 2; index <= 10; index += 1) {
      await hub.addRemote({ name: `Notes ${String(index)}`, url: NOTES_URL });
    }
    const before = server.requests.length;
    expect(await reason(hub.addRemote({ name: 'Encore', url: NOTES_URL }))).toBe(
      'too_many_servers',
    );
    expect(server.requests.length).toBe(before);
    expect(requests).toBeGreaterThan(0);
    expect(db.mcp.servers()).toHaveLength(10);
    expect(db.mcp.servers().map((saved) => saved.prefix)).toContain('notes_2');
  });

  it('switches on tools only within 20 active, every server together', async () => {
    const { db, hub } = await setup();
    const ids: string[] = [];
    for (let index = 1; index <= 7; index += 1) {
      ids.push(await hub.addRemote({ name: `Notes ${String(index)}`, url: NOTES_URL }));
    }
    expect(db.mcp.activeToolCount()).toBe(20);
    expect(db.mcp.tools(ids[6] ?? '').map((tool) => tool.enabled)).toEqual([true, true, false]);
  });
});

describe('McpHub in the background', () => {
  it('connects the saved servers at start, and retries an unreachable one every 5 minutes', async () => {
    const first = await setup();
    const id = await first.hub.addRemote({ name: 'Notes', url: NOTES_URL });
    await first.hub.close();
    const { db, hub, hosts, timers, server } = await setup({}, first.db);
    const port = server.port;
    hosts['notes.exemple.test'] = { addresses: [{ address: '93.184.215.14', family: 4 }] };
    hub.start();
    await vi.waitFor(() => {
      expect(db.mcp.server(id)?.state).toBe('unreachable');
    });
    hosts['notes.exemple.test'] = { port };
    timers.advance(RETRY_MS - 1);
    expect(db.mcp.server(id)?.state).toBe('unreachable');
    timers.advance(1);
    await vi.waitFor(() => {
      expect(db.mcp.server(id)?.state).toBe('connected');
    });
  });

  it('puts in error a server that now refuses its key, without retrying alone', async () => {
    const first = await setup({ key: KEY });
    const id = await first.hub.addRemote({ name: 'Notes', url: NOTES_URL, key: KEY });
    await first.hub.close();
    first.db.mcp.setKey(id, { secret: 'perimee', authHeader: null });
    const { db, hub, timers } = await setup({ key: KEY }, first.db);
    hub.start();
    await vi.waitFor(() => {
      expect(db.mcp.server(id)).toMatchObject({ state: 'error', error: 'refused_key' });
    });
    expect(timers.pending()).toBe(0);
  });

  it('reads the tools again on list_changed: a change pauses, a new tool comes off', async () => {
    const { db, hub, server, timers } = await setup();
    const id = await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    server.scenario('description');
    server.scenario('new-tool');
    await settle();
    timers.advance(CHANGE_DELAY_MS);
    await vi.waitFor(() => {
      expect(db.mcp.tool(id, 'note_export')).toMatchObject({ enabled: false, review: 'new' });
      expect(db.mcp.tool(id, 'note_create')).toMatchObject({
        review: 'changed',
        changes: ['description'],
      });
    });
  });

  it('reads the tools again 5 s after list_changed, and once a minute at most', async () => {
    const { hub, server, timers, lines } = await setup();
    await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    const readings = () => lines.filter((line) => line.message === 'mcp tools read').length;
    server.scenario('description');
    server.scenario('new-tool');
    await settle();
    expect(readings()).toBe(0);
    timers.advance(5_000);
    await vi.waitFor(() => {
      expect(readings()).toBe(1);
    });
    for (let told = 0; told < 10; told += 1) server.scenario('schema');
    await settle();
    timers.advance(50_000);
    await settle();
    expect(readings()).toBe(1);
    timers.advance(10_000);
    await vi.waitFor(() => {
      expect(readings()).toBe(2);
    });
    timers.advance(5 * 60_000);
    await settle();
    expect(readings()).toBe(2);
  });

  it('reads the tools again every hour', async () => {
    const { db, hub, server, timers } = await setup();
    const id = await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    server.state.scenarios.add('schema');
    timers.advance(REFRESH_MS);
    await vi.waitFor(() => {
      expect(db.mcp.tool(id, 'note_create')).toMatchObject({
        review: 'changed',
        changes: ['schema'],
      });
    });
  });

  it('finds a server that stopped answering unreachable at its next reading, and retries it', async () => {
    const { db, hub, server, timers } = await setup();
    const id = await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    await server.close();
    timers.advance(REFRESH_MS);
    await vi.waitFor(() => {
      expect(db.mcp.server(id)?.state).toBe('unreachable');
    });
    expect(timers.pending()).toBe(1);
  });

  it('reads once more a change told during a reading', async () => {
    const { db, hub, server, timers, lines } = await setup();
    const id = await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    timers.advance(REFRESH_MS - CHANGE_DELAY_MS);
    server.scenario('new-tool');
    server.scenario('schema');
    server.scenario('too-big');
    await settle();
    // The reading of the hour, and the one of the change, at the same time: one after the other.
    timers.advance(CHANGE_DELAY_MS);
    await vi.waitFor(() => {
      expect(lines.filter((line) => line.message === 'mcp tools read')).toHaveLength(2);
    });
    expect(db.mcp.tool(id, 'note_archive')).toMatchObject({ refused: 'too_big' });
    expect(db.mcp.tool(id, 'note_create')?.changes).toEqual(['schema']);
  });

  it('opens a lost session again once, silently', async () => {
    const { db, hub, server, timers } = await setup();
    const id = await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    const since = db.mcp.server(id)?.stateSince;
    server.dropSessions();
    server.state.scenarios.add('new-tool');
    timers.advance(REFRESH_MS);
    await vi.waitFor(() => {
      expect(db.mcp.tool(id, 'note_export')).toBeDefined();
    });
    expect(db.mcp.server(id)).toMatchObject({ state: 'connected', stateSince: since });
  });

  it('retries at once on demand, and replaces a key only once accepted', async () => {
    const { db, hub, hosts, server } = await setup({ key: KEY });
    const id = await hub.addRemote({ name: 'Notes', url: NOTES_URL, key: KEY });
    expect(await reason(hub.replaceKey(id, { key: 'autre' }))).toBe('refused_key');
    expect(db.mcp.server(id)).toMatchObject({ secret: KEY, state: 'connected' });
    await hub.replaceKey(id, { key: KEY, header: undefined });
    expect(db.mcp.server(id)).toMatchObject({ secret: KEY, authHeader: null });
    hosts['notes.exemple.test'] = { addresses: [{ address: '93.184.215.14', family: 4 }] };
    await hub.retry(id);
    expect(db.mcp.server(id)?.state).toBe('unreachable');
    hosts['notes.exemple.test'] = { port: server.port };
    await hub.retry(id);
    expect(db.mcp.server(id)?.state).toBe('connected');
    expect(await reason(hub.retry('00000000-0000-4000-8000-000000000000'))).toBe('not_found');
  });

  it('removes a server: its connection closed, its rows and timers gone', async () => {
    const { db, hub, timers } = await setup();
    const id = await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    expect(timers.pending()).toBeGreaterThan(0);
    expect(await hub.remove(id)).toBe(true);
    expect(db.mcp.server(id)).toBeUndefined();
    expect(timers.pending()).toBe(0);
    expect(await hub.remove(id)).toBe(false);
    await expect(
      hub.callTool(id, 'notes_search', {}, AbortSignal.timeout(1_000)),
    ).rejects.toMatchObject({
      reason: 'gone',
    });
  });

  it('cancels the cards of a server removed, pending or failed, never those of another', async () => {
    const { db, hub } = await setup();
    const id = await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    const { id: conversationId } = db.conversations.create();
    const { id: messageId } = db.messages.append({
      conversationId,
      role: 'assistant',
      content: 'Une carte.',
      status: 'complete',
    });
    const propose = (tool: string) =>
      db.actions.propose({
        messageId,
        tool,
        args: { title: 'Vélo' },
        proposal: { title: 'Utiliser un outil de Notes', detail: 'note_create' },
      });
    const pending = propose('notes__note_create');
    const failed = propose('notes__note_delete');
    db.actions.start(failed.id);
    db.actions.finish(failed.id, { state: 'failed', failure: 'outage' });
    const other = propose('autre__note_create');
    expect(await hub.remove(id)).toBe(true);
    expect(db.actions.get(pending.id)?.state).toBe('cancelled');
    expect(db.actions.get(failed.id)?.state).toBe('cancelled');
    expect(db.actions.get(other.id)?.state).toBe('pending');
  });

  it('stops every timer on close', async () => {
    const { hub, timers } = await setup();
    await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    await hub.close();
    expect(timers.pending()).toBe(0);
  });
});

describe('McpHub.callTool', () => {
  it('runs 4 calls at once per server, the others waiting', async () => {
    const { hub, server } = await setup();
    const id = await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    const abort = new AbortController();
    const calls = Array.from({ length: 5 }, () =>
      hub
        .callTool(id, 'notes_search', { query: 'lent' }, abort.signal)
        .catch((error: unknown) => error),
    );
    await vi.waitFor(() => {
      expect(server.state.calls).toBe(4);
    });
    await settle();
    expect(server.state.calls).toBe(4);
    abort.abort();
    expect((await Promise.all(calls)).every((error) => error instanceof McpCallError)).toBe(true);
  });

  it('counts the wait for a place in the delay: past it, the call is never sent', async () => {
    const { hub, server, timers } = await setup();
    const id = await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    const running = new AbortController();
    const busy = Array.from({ length: 4 }, () =>
      hub.callTool(id, 'notes_search', { query: 'lent' }, running.signal).catch(() => undefined),
    );
    await vi.waitFor(() => {
      expect(server.state.calls).toBe(4);
    });
    const waiting = hub.callTool(
      id,
      'notes_search',
      { query: 'vélo' },
      new AbortController().signal,
      CONFIRM_CALL_TIMEOUT_MS,
    );
    timers.advance(CONFIRM_CALL_TIMEOUT_MS);
    await expect(waiting).rejects.toMatchObject({ reason: 'outage' });
    running.abort();
    await Promise.all(busy);
    await settle();
    expect(server.state.calls).toBe(4);
  });

  it('gives up a wait for a place once its signal is cut, its place not taken', async () => {
    const { hub, server } = await setup();
    const id = await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    const running = new AbortController();
    const busy = Array.from({ length: 4 }, () =>
      hub.callTool(id, 'notes_search', { query: 'lent' }, running.signal).catch(() => undefined),
    );
    await vi.waitFor(() => {
      expect(server.state.calls).toBe(4);
    });
    const cut = new AbortController();
    const waiting = hub.callTool(id, 'notes_search', { query: 'vélo' }, cut.signal);
    cut.abort();
    await expect(waiting).rejects.toMatchObject({ reason: 'outage' });
    running.abort();
    await Promise.all(busy);
    // Four places free again: four calls run at once.
    const next = Array.from({ length: 4 }, () =>
      hub.callTool(id, 'notes_search', { query: 'vélo' }, AbortSignal.timeout(5_000)),
    );
    await Promise.all(next);
    expect(server.state.calls).toBe(8);
  });

  it('gives up after 30 s, as an outage', async () => {
    const { hub, server, timers } = await setup();
    const id = await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    const call = hub.callTool(id, 'notes_search', { query: 'lent' }, new AbortController().signal);
    await vi.waitFor(() => {
      expect(server.state.calls).toBe(1);
    });
    timers.advance(CALL_TIMEOUT_MS);
    await expect(call).rejects.toMatchObject({ reason: 'outage' });
  });

  it('gives up after the delay it is given: 25 s at the confirmation of a card', async () => {
    const { hub, server, timers } = await setup();
    const id = await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    const call = hub.callTool(
      id,
      'notes_search',
      { query: 'lent' },
      new AbortController().signal,
      CONFIRM_CALL_TIMEOUT_MS,
    );
    await vi.waitFor(() => {
      expect(server.state.calls).toBe(1);
    });
    expect(CONFIRM_CALL_TIMEOUT_MS).toBe(25_000);
    timers.advance(CONFIRM_CALL_TIMEOUT_MS);
    await expect(call).rejects.toMatchObject({ reason: 'outage' });
  });

  it('fails as an outage on a server that stopped, then finds it unreachable', async () => {
    const { db, hub, server } = await setup();
    const id = await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    await server.close();
    await expect(
      hub.callTool(id, 'notes_search', { query: 'vélo' }, AbortSignal.timeout(5_000)),
    ).rejects.toMatchObject({ reason: 'outage' });
    await vi.waitFor(() => {
      expect(db.mcp.server(id)?.state).toBe('unreachable');
    });
    await expect(
      hub.callTool(id, 'notes_search', { query: 'vélo' }, AbortSignal.timeout(5_000)),
    ).rejects.toMatchObject({ reason: 'gone' });
  });

  it('fails only the call whose answer passes 2 MB, the server staying connected', async () => {
    const { db, hub, lines } = await setup();
    const id = await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    await expect(
      hub.callTool(id, 'notes_search', { query: 'démesuré' }, AbortSignal.timeout(5_000)),
    ).rejects.toMatchObject({ reason: 'outage' });
    await settle();
    expect(db.mcp.server(id)?.state).toBe('connected');
    expect(lines.some((line) => line.level === 'warn')).toBe(false);
    const result = await hub.callTool(
      id,
      'notes_search',
      { query: 'vélo' },
      AbortSignal.timeout(5_000),
    );
    expect(JSON.stringify(result.content)).toContain('Révision du vélo');
  });

  it('gives back the error of the server as a result (isError)', async () => {
    const { hub } = await setup();
    const id = await hub.addRemote({ name: 'Notes', url: NOTES_URL });
    const result = await hub.callTool(
      id,
      'note_create',
      { title: 'Vidange', text: 'Huile', tags: ['entretien'] },
      AbortSignal.timeout(5_000),
    );
    expect(result.isError).toBe(true);
  });
});

describe('the log of the hub', () => {
  it('holds identifiers, numbers and fixed reasons only', async () => {
    const { hub, lines, server, hosts, timers } = await setup({ key: KEY });
    const id = await hub.addRemote({ name: 'Mes notes privées', url: NOTES_URL, key: KEY });
    await hub
      .addRemote({ name: 'Autre', url: NOTES_URL, key: 'mauvaise-cle' })
      .catch(() => undefined);
    server.scenario('description');
    await settle();
    timers.advance(CHANGE_DELAY_MS);
    await vi.waitFor(() => {
      expect(
        lines.some((line) => line.message === 'mcp tools read' && line.fields['changed'] === 1),
      ).toBe(true);
    });
    hosts['notes.exemple.test'] = { addresses: [{ address: '93.184.215.14', family: 4 }] };
    await hub.retry(id);
    const text = JSON.stringify(lines);
    expect(text).toContain(id);
    for (const secret of [
      KEY,
      'mauvaise-cle',
      'Mes notes',
      'notes.exemple.test',
      'note_create',
      SERVER_NAME,
      'Crée',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(lines.map((line) => line.message)).toEqual(
      expect.arrayContaining(['mcp server added', 'mcp tools read', 'mcp server unreachable']),
    );
  });
});
