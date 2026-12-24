import {
  apiErrorSchema,
  type McpServerDetailResponse,
  mcpServerDetailResponseSchema,
  mcpServerSchema,
  mcpServersResponseSchema,
  mcpToolSchema,
} from '@murphy/shared';
import { type McpTestServer, SERVER_NAME, startMcpTestServer } from '@murphy/mcp-test-server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildTestApp, type TestApp } from '../../test/helpers.js';
import { startLocalHttpServer } from '../../test/httpServer.js';
import { mcpTestNetwork } from '../../test/mcpNetwork.js';
import { manualTimers, type ManualTimers, recordingTimers } from '../../test/timers.js';
import { startFakeRunner } from '../../test/fakeRunner.js';
import { CHANGE_DELAY_MS } from '../mcp/hub.js';

const NOTES_URL = 'https://notes.exemple.test/mcp';
const KEY = 'cle-route-zqxjkv';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

const closing: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

interface Setup extends TestApp {
  server: McpTestServer;
  hosts: Parameters<typeof mcpTestNetwork>[0] & Record<string, unknown>;
  timers: ManualTimers;
  lines: string[];
  /** Every body the routes answered, to look for the key in. */
  bodies: string[];
  request(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    payload?: unknown,
  ): Promise<{
    statusCode: number;
    json(): unknown;
  }>;
}

async function setup(options: Parameters<typeof startMcpTestServer>[0] = {}): Promise<Setup> {
  const server = await startMcpTestServer(options);
  closing.push(() => server.close());
  const hosts: Record<
    string,
    { port: number } | { addresses: { address: string; family: number }[] }
  > = {
    'notes.exemple.test': { port: server.port },
    'nas.exemple.test': { addresses: [{ address: '10.0.0.1', family: 4 }] },
  };
  const lines: string[] = [];
  const timers = manualTimers();
  const test = await buildTestApp({
    mcpNetwork: mcpTestNetwork(hosts),
    mcpTimers: timers,
    logLevel: 'info',
    loggerStream: { write: (line: string) => void lines.push(line) },
  });
  const bodies: string[] = [];
  const request: Setup['request'] = async (method, url, payload) => {
    const response = await test.app.inject({
      method,
      url,
      headers: test.authHeaders,
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    bodies.push(response.body);
    return response;
  };
  return { ...test, server, hosts, timers, lines, bodies, request };
}

async function add(
  test: Setup,
  body: Record<string, unknown> = {},
): Promise<McpServerDetailResponse> {
  const response = await test.request('POST', '/mcp/servers', {
    kind: 'remote',
    name: 'Notes de test',
    url: NOTES_URL,
    ...body,
  });
  expect(response.statusCode).toBe(201);
  return mcpServerDetailResponseSchema.parse(response.json());
}

/** The error envelope of a failed request, with its status. */
async function refusal(response: Promise<{ statusCode: number; json(): unknown }>) {
  const answered = await response;
  return { statusCode: answered.statusCode, ...apiErrorSchema.parse(answered.json()).error };
}

describe('the MCP routes', () => {
  it('ask for the access code', async () => {
    const { app } = await setup();
    expect((await app.inject({ method: 'GET', url: '/mcp/servers' })).statusCode).toBe(401);
  });

  it('list no server at first, local servers unavailable', async () => {
    const test = await setup();
    const response = await test.request('GET', '/mcp/servers');
    expect(mcpServersResponseSchema.parse(response.json())).toEqual({
      servers: [],
      localAvailable: false,
      activeTools: 0,
      maxActiveTools: 20,
    });
  });
});

describe('POST /mcp/servers', () => {
  it('adds an online server and answers it with its tools, never its key', async () => {
    const test = await setup({ key: KEY });
    const detail = await add(test, { key: KEY });
    expect(detail.server).toMatchObject({
      name: 'Notes de test',
      kind: 'remote',
      state: 'connected',
      address: 'notes.exemple.test/mcp',
      hasKey: true,
      env: [],
      toolsActive: 3,
      toolsTotal: 3,
      toReview: 0,
    });
    expect(detail.server.header).toBeUndefined();
    expect(
      detail.tools.map((tool) => [tool.name, tool.readOnly, tool.enabled, tool.confirm]),
    ).toEqual([
      ['notes_search', true, true, false],
      ['note_create', false, true, false],
      ['note_delete', false, true, false],
    ]);
    const list = mcpServersResponseSchema.parse((await test.request('GET', '/mcp/servers')).json());
    expect(list).toMatchObject({ activeTools: 3, servers: [{ id: detail.server.id }] });
    expect(test.bodies.join('')).not.toContain(KEY);
  });

  it('sends the key in another header, and says which', async () => {
    const test = await setup({ key: KEY, header: 'X-API-Key' });
    const detail = await add(test, { key: KEY, header: 'X-API-Key' });
    expect(detail.server).toMatchObject({ hasKey: true, header: 'X-API-Key' });
    expect(test.server.requests[0]?.headers['x-api-key']).toBe(KEY);
  });

  it.each([
    [
      { url: 'http://notes.exemple.test/mcp' },
      400,
      'invalid_url',
      'L’adresse doit commencer par https://.',
    ],
    [
      { url: 'https://nas.exemple.test/mcp' },
      400,
      'private_address',
      'Cette adresse mène au réseau local : ajoute ce serveur en local, par une commande.',
    ],
    [{ url: 'https://192.168.1.10/mcp' }, 400, 'private_address', undefined],
    [
      { url: 'https://inconnu.exemple.test/mcp' },
      502,
      'unreachable',
      'Notes de test ne répond pas.',
    ],
    [{ key: 'k', header: 'Host' }, 400, 'invalid_header', 'Cet en-tête ne peut pas porter la clé.'],
    [{ key: 'k', header: 'Mcp-Session-Id' }, 400, 'invalid_header', undefined],
  ])('refuses %j: %i %s, saving nothing', async (body, status, reason, message) => {
    const test = await setup();
    const error = await refusal(
      test.request('POST', '/mcp/servers', {
        kind: 'remote',
        name: 'Notes de test',
        url: NOTES_URL,
        ...body,
      }),
    );
    expect(error).toMatchObject({ statusCode: status, reason });
    if (message !== undefined) expect(error.message).toBe(message);
    expect(test.db.mcp.servers()).toEqual([]);
  });

  it('says a key refused, a key missing, an OAuth server, a page that is not MCP', async () => {
    const keyed = await setup({ key: KEY });
    expect(
      await refusal(
        keyed.request('POST', '/mcp/servers', {
          kind: 'remote',
          name: 'Notes de test',
          url: NOTES_URL,
          key: 'autre',
        }),
      ),
    ).toEqual({
      statusCode: 502,
      code: 'unavailable',
      reason: 'refused_key',
      message:
        'Notes de test a refusé la clé (erreur 401). Rien n’est enregistré : vérifie la clé et réessaie.',
    });
    expect(
      (
        await refusal(
          keyed.request('POST', '/mcp/servers', {
            kind: 'remote',
            name: 'Notes de test',
            url: NOTES_URL,
          }),
        )
      ).message,
    ).toBe('Notes de test demande une clé (erreur 401).');
    const oauth = await setup({ oauth: true });
    expect(
      await refusal(
        oauth.request('POST', '/mcp/servers', { kind: 'remote', name: 'N', url: NOTES_URL }),
      ),
    ).toMatchObject({
      statusCode: 502,
      reason: 'oauth_required',
      message:
        'Ce serveur demande une connexion par compte (OAuth), que Murphy ne sait pas encore faire.',
    });
    const page = await setup();
    page.hosts['page.exemple.test'] = { port: (await startLocalPage()).port };
    expect(
      await refusal(
        page.request('POST', '/mcp/servers', {
          kind: 'remote',
          name: 'N',
          url: 'https://page.exemple.test/',
        }),
      ),
    ).toMatchObject({
      statusCode: 502,
      reason: 'not_mcp',
      message: 'Ce n’est pas un serveur MCP.',
    });
    expect([
      ...keyed.db.mcp.servers(),
      ...oauth.db.mcp.servers(),
      ...page.db.mcp.servers(),
    ]).toEqual([]);
  });

  it('refuses a name taken and a local server', async () => {
    const test = await setup();
    await add(test);
    expect(
      await refusal(
        test.request('POST', '/mcp/servers', {
          kind: 'remote',
          name: 'notes DE test',
          url: NOTES_URL,
        }),
      ),
    ).toMatchObject({
      statusCode: 400,
      reason: 'duplicate_name',
      message: 'Un serveur porte déjà ce nom.',
    });
    expect(
      await refusal(
        test.request('POST', '/mcp/servers', {
          kind: 'local',
          name: 'Dico',
          command: 'npx -y dico@1.0.0',
        }),
      ),
    ).toMatchObject({
      statusCode: 409,
      reason: 'local_unavailable',
      message:
        'Les serveurs locaux ne sont pas installés sur le serveur de Murphy : voir le guide d’installation, sur le PC.',
    });
  });

  it('refuses a body it cannot read', async () => {
    const test = await setup();
    expect(
      await refusal(
        test.request('POST', '/mcp/servers', { kind: 'remote', name: '', url: NOTES_URL }),
      ),
    ).toMatchObject({ statusCode: 400, code: 'invalid_request' });
  });

  it('takes 10 tries a minute at most', async () => {
    const test = await setup();
    const statuses: number[] = [];
    for (let index = 0; index < 11; index += 1) {
      const response = await test.request('POST', '/mcp/servers', {
        kind: 'remote',
        name: 'N',
        url: 'http://a.exemple.test/',
      });
      statuses.push(response.statusCode);
    }
    expect(statuses.slice(0, 10).every((status) => status === 400)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it('takes 10 tries again a minute at most', async () => {
    const test = await setup();
    const statuses: number[] = [];
    for (let index = 0; index < 11; index += 1) {
      const response = await test.request('POST', `/mcp/servers/${UNKNOWN_ID}/retry`);
      statuses.push(response.statusCode);
    }
    expect(statuses.slice(0, 10).every((status) => status === 404)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});

const SECRET = 'valeur-route-zqxjkv';
const DICO = 'npx -y murphy-mcp-test@1.0.0 --fail-without DICO_CLE';

/** The app with the local servers installed: the fake runner, the real timers. */
async function setupLocal() {
  const runner = await startFakeRunner({ stopGraceMs: 500 });
  closing.push(() => runner.close());
  const lines: string[] = [];
  const test = await buildTestApp({
    env: { MCP_RUNNER_URL: runner.url, MCP_RUNNER_TOKEN: runner.token },
    mcpNetwork: mcpTestNetwork({}),
    mcpTimers: recordingTimers(),
    logLevel: 'info',
    loggerStream: { write: (line: string) => void lines.push(line) },
  });
  const bodies: string[] = [];
  const request = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) => {
    const response = await test.app.inject({
      method,
      url,
      headers: test.authHeaders,
      ...(payload === undefined ? {} : { payload }),
    });
    bodies.push(response.body);
    return response;
  };
  return { ...test, runner, lines, bodies, request };
}

describe('the MCP routes with the local servers', () => {
  it('tell the local servers available', async () => {
    const test = await setupLocal();
    const response = await test.request('GET', '/mcp/servers');
    expect(mcpServersResponseSchema.parse(response.json()).localAvailable).toBe(true);
  });

  it('add a local server: its command and the names of its variables, never their values', async () => {
    const test = await setupLocal();
    const response = await test.request('POST', '/mcp/servers', {
      kind: 'local',
      name: 'Dictionnaire de test',
      command: DICO,
      env: [{ name: 'DICO_CLE', value: SECRET }],
    });
    expect(response.statusCode).toBe(201);
    const { server, tools } = mcpServerDetailResponseSchema.parse(response.json());
    expect(server).toMatchObject({
      kind: 'local',
      state: 'connected',
      command: DICO,
      env: ['DICO_CLE'],
      hasKey: false,
    });
    expect(server.address).toBeUndefined();
    expect(tools).toHaveLength(3);
    const listed = await test.request('GET', '/mcp/servers');
    expect(mcpServersResponseSchema.parse(listed.json()).servers[0]).toEqual(server);
    expect(test.bodies.join()).not.toContain(SECRET);
    expect(test.lines.join()).not.toContain(SECRET);
    expect(test.bodies.join() + test.lines.join()).not.toContain(test.runner.token);
  });

  it('refuse a command, variables, and a server that stops at its start with its last line', async () => {
    const test = await setupLocal();
    expect(
      await refusal(
        test.request('POST', '/mcp/servers', { kind: 'local', name: 'D', command: 'bash -c x' }),
      ),
    ).toMatchObject({
      statusCode: 400,
      reason: 'invalid_command',
      message: 'La commande doit commencer par npx ou uvx.',
    });
    expect(
      await refusal(
        test.request('POST', '/mcp/servers', {
          kind: 'local',
          name: 'D',
          command: DICO,
          env: [{ name: 'PATH', value: '/tmp' }],
        }),
      ),
    ).toMatchObject({ statusCode: 400, reason: 'invalid_env' });
    expect(
      await refusal(
        test.request('POST', '/mcp/servers', {
          kind: 'local',
          name: 'D',
          command: DICO,
          env: [{ name: 'DICO_CLE', value: '' }],
        }),
      ),
    ).toMatchObject({ statusCode: 400, reason: 'invalid_env' });
    expect(
      await refusal(
        test.request('POST', '/mcp/servers', { kind: 'local', name: 'D', command: DICO }),
      ),
    ).toEqual({
      statusCode: 502,
      code: 'unavailable',
      reason: 'crashed',
      message: 'Le serveur s’est arrêté au démarrage.',
      lastLine: 'DICO_CLE manquante',
      exitCode: 1,
    });
    expect(test.db.mcp.servers()).toEqual([]);
    expect(test.lines.join()).not.toContain('DICO_CLE manquante');
  });

  it('change the variables of a local server, a variable without value kept', async () => {
    const test = await setupLocal();
    const added = await test.request('POST', '/mcp/servers', {
      kind: 'local',
      name: 'Dictionnaire',
      command: DICO,
      env: [{ name: 'DICO_CLE', value: SECRET }],
    });
    const { id } = mcpServerDetailResponseSchema.parse(added.json()).server;
    const changed = await test.request('PATCH', `/mcp/servers/${id}/local`, {
      env: [{ name: 'DICO_CLE' }, { name: 'LANGUE', value: 'fr' }],
    });
    expect(changed.statusCode).toBe(200);
    expect(mcpServerDetailResponseSchema.parse(changed.json()).server).toMatchObject({
      env: ['DICO_CLE', 'LANGUE'],
      state: 'connected',
    });
    expect(test.db.mcp.server(id)?.env).toEqual({ DICO_CLE: SECRET, LANGUE: 'fr' });
    expect(
      await refusal(test.request('PATCH', `/mcp/servers/${id}/local`, { env: [] })),
    ).toMatchObject({ statusCode: 502, reason: 'crashed', lastLine: 'DICO_CLE manquante' });
    expect(await refusal(test.request('PATCH', `/mcp/servers/${id}/local`, {}))).toMatchObject({
      statusCode: 400,
      code: 'invalid_request',
    });
    expect(
      await refusal(test.request('PATCH', `/mcp/servers/${UNKNOWN_ID}/local`, { env: [] })),
    ).toMatchObject({ statusCode: 404 });
    expect(test.bodies.join()).not.toContain(SECRET);
  });

  it('show the last line of a local server in error', async () => {
    const test = await setupLocal();
    const added = await test.request('POST', '/mcp/servers', {
      kind: 'local',
      name: 'Dictionnaire',
      command: DICO,
      env: [{ name: 'DICO_CLE', value: SECRET }],
    });
    const { id } = mcpServerDetailResponseSchema.parse(added.json()).server;
    test.db.mcp.setState(id, 'error', 'crashed', { line: 'DICO_CLE manquante', exitCode: 1 });
    const response = await test.request('GET', `/mcp/servers/${id}`);
    expect(mcpServerDetailResponseSchema.parse(response.json()).server).toMatchObject({
      state: 'error',
      error: 'crashed',
      lastLine: 'DICO_CLE manquante',
      exitCode: 1,
    });
  });
});

/** A local HTTP page that is no MCP server, closed after the test. */
async function startLocalPage() {
  const page = await startLocalHttpServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' }).end('<html></html>');
  });
  closing.push(() => page.close());
  return page;
}

describe('a server and its tools', () => {
  it('reads a server, or answers 404', async () => {
    const test = await setup();
    const { server } = await add(test);
    const detail = mcpServerDetailResponseSchema.parse(
      (await test.request('GET', `/mcp/servers/${server.id}`)).json(),
    );
    expect(detail.tools).toHaveLength(3);
    expect((await test.request('GET', `/mcp/servers/${UNKNOWN_ID}`)).statusCode).toBe(404);
    expect((await test.request('GET', '/mcp/servers/pas-un-id')).statusCode).toBe(400);
  });

  it('switches a tool and its validation, within 20 active', async () => {
    const test = await setup();
    const ids: string[] = [];
    for (let index = 1; index <= 7; index += 1) {
      ids.push((await add(test, { name: `Notes ${String(index)}` })).server.id);
    }
    const last = ids[6] ?? '';
    const off = await test.request('PATCH', `/mcp/servers/${last}/tools/note_delete`, {
      enabled: true,
    });
    expect(await refusal(Promise.resolve(off))).toMatchObject({
      statusCode: 409,
      message: '20 outils actifs au plus : coupe-en un autre pour allumer celui-ci.',
    });
    const cut = await test.request('PATCH', `/mcp/servers/${last}/tools/notes_search`, {
      enabled: false,
    });
    expect(mcpToolSchema.parse(cut.json())).toMatchObject({ name: 'notes_search', enabled: false });
    const on = await test.request('PATCH', `/mcp/servers/${last}/tools/note_delete`, {
      enabled: true,
      confirm: false,
    });
    expect(mcpToolSchema.parse(on.json())).toMatchObject({ enabled: true, confirm: false });
    expect(
      (await test.request('PATCH', `/mcp/servers/${last}/tools/nope`, { enabled: true }))
        .statusCode,
    ).toBe(404);
    expect(
      (await test.request('PATCH', `/mcp/servers/${last}/tools/notes_search`, {})).statusCode,
    ).toBe(400);
  });

  it('keeps the validation of a changed tool until « J’ai lu », and clears a new tool by its switch', async () => {
    const test = await setup();
    const { server } = await add(test);
    test.server.scenario('description');
    test.server.scenario('new-tool');
    test.server.scenario('bad-name');
    // The tools are read 5 s after the change is told.
    await new Promise((resolve) => setTimeout(resolve, 50));
    test.timers.advance(CHANGE_DELAY_MS);
    await vi.waitFor(() => {
      expect(test.db.mcp.tool(server.id, 'note_export')).toBeDefined();
      expect(test.db.mcp.tool(server.id, 'note_create')?.review).toBe('changed');
    });
    const summary = mcpServersResponseSchema.parse(
      (await test.request('GET', '/mcp/servers')).json(),
    ).servers[0];
    expect(summary).toMatchObject({ toolsTotal: 5, toolsActive: 3, toReview: 3 });
    const detail = mcpServerDetailResponseSchema.parse(
      (await test.request('GET', `/mcp/servers/${server.id}`)).json(),
    );
    expect(detail.tools.find((tool) => tool.name === 'note_create')).toMatchObject({
      review: 'changed',
      changes: ['description'],
      previousDescription: 'Crée une note, avec un titre, un texte et des étiquettes.',
      // Added without validation: the change puts it back, « Remise par sécurité ».
      confirm: true,
      confirmRestored: true,
    });
    // A new tool comes off, with validation.
    expect(detail.tools.find((tool) => tool.name === 'note_export')).toMatchObject({
      review: 'new',
      enabled: false,
      confirm: true,
    });
    expect(detail.tools.find((tool) => tool.name === 'note import')).toMatchObject({
      refused: 'bad_name',
      enabled: false,
    });
    expect(
      await refusal(
        test.request('PATCH', `/mcp/servers/${server.id}/tools/note_create`, { confirm: false }),
      ),
    ).toMatchObject({
      statusCode: 409,
      message: 'Lis d’abord ce qui a changé : touche « J’ai lu ».',
    });
    expect(
      await refusal(
        test.request(
          'PATCH',
          `/mcp/servers/${server.id}/tools/${encodeURIComponent('note import')}`,
          { enabled: true },
        ),
      ),
    ).toMatchObject({ statusCode: 409, message: 'Murphy ne peut pas utiliser cet outil.' });
    const read = await test.request('POST', `/mcp/servers/${server.id}/tools/note_create/ack`);
    expect(mcpToolSchema.parse(read.json())).toMatchObject({
      review: null,
      changes: [],
      confirm: true,
      confirmRestored: false,
    });
    expect(mcpToolSchema.parse(read.json()).previousDescription).toBeUndefined();
    const switched = await test.request('PATCH', `/mcp/servers/${server.id}/tools/note_export`, {
      enabled: true,
    });
    expect(mcpToolSchema.parse(switched.json())).toMatchObject({ enabled: true, review: null });
    expect(
      (await test.request('POST', `/mcp/servers/${server.id}/tools/nope/ack`)).statusCode,
    ).toBe(404);
  });

  it('refuses to switch on a tool the server no longer lists', async () => {
    const test = await setup();
    const { server } = await add(test);
    test.db.mcp.updateTool(server.id, 'notes_search', { enabled: false });
    test.db.mcp.saveTools(server.id, [
      { ...(test.db.mcp.tool(server.id, 'notes_search') ?? expect.fail()), present: false },
    ]);
    expect(
      await refusal(
        test.request('PATCH', `/mcp/servers/${server.id}/tools/notes_search`, { enabled: true }),
      ),
    ).toMatchObject({ statusCode: 409, message: 'Le serveur ne propose plus cet outil.' });
  });

  it('replaces the key once accepted, and tries again on demand', async () => {
    const test = await setup({ key: KEY });
    const { server } = await add(test, { key: KEY });
    expect(
      await refusal(test.request('PUT', `/mcp/servers/${server.id}/key`, { key: 'autre' })),
    ).toMatchObject({
      statusCode: 502,
      reason: 'refused_key',
    });
    expect(test.db.mcp.server(server.id)?.secret).toBe(KEY);
    const replaced = await test.request('PUT', `/mcp/servers/${server.id}/key`, { key: KEY });
    expect(mcpServerDetailResponseSchema.parse(replaced.json()).server.hasKey).toBe(true);
    const retried = await test.request('POST', `/mcp/servers/${server.id}/retry`);
    expect(mcpServerSchema.parse(retried.json())).toMatchObject({ state: 'connected' });
    expect((await test.request('POST', `/mcp/servers/${UNKNOWN_ID}/retry`)).statusCode).toBe(404);
    expect(
      (await test.request('PUT', `/mcp/servers/${UNKNOWN_ID}/key`, { key: KEY })).statusCode,
    ).toBe(404);
    expect(
      (await test.request('PUT', `/mcp/servers/${server.id}/key`, { key: '' })).statusCode,
    ).toBe(400);
    expect(test.bodies.join('')).not.toContain(KEY);
  });

  it('removes a server and its key', async () => {
    const test = await setup({ key: KEY });
    const { server } = await add(test, { key: KEY });
    expect((await test.request('DELETE', `/mcp/servers/${server.id}`)).statusCode).toBe(204);
    expect(test.db.mcp.server(server.id)).toBeUndefined();
    expect((await test.request('GET', `/mcp/servers/${server.id}`)).statusCode).toBe(404);
    expect((await test.request('DELETE', `/mcp/servers/${server.id}`)).statusCode).toBe(404);
  });
});

describe('the log of the MCP routes', () => {
  it('holds neither a key, a name, an address, nor a name of a tool', async () => {
    const test = await setup({ key: KEY });
    const { server } = await add(test, { key: KEY, name: 'Mes notes privées' });
    await test.request('PATCH', `/mcp/servers/${server.id}/tools/note_create`, { confirm: false });
    await test.request('POST', `/mcp/servers/${server.id}/tools/note_create/ack`);
    await test.request('POST', '/mcp/servers', {
      kind: 'remote',
      name: 'Autre',
      url: NOTES_URL,
      key: 'mauvaise-cle',
    });
    await test.request('DELETE', `/mcp/servers/${server.id}`);
    const text = test.lines.join('');
    expect(text).toContain('mcp server added');
    for (const secret of [
      KEY,
      'mauvaise-cle',
      'Mes notes',
      'notes.exemple.test',
      'note_create',
      SERVER_NAME,
    ]) {
      expect(text).not.toContain(secret);
    }
  });
});
