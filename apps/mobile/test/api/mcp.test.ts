import { ApiError, type ApiFailure } from '../../src/api/errors';
import {
  createMcpClient,
  MCP_CONNECT_TIMEOUT_MS,
  MCP_LOCAL_TIMEOUT_MS,
  type McpClient,
} from '../../src/api/mcp';
import { manualTimers, type ManualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';
const ID = '00000000-0000-4000-8000-000000000001';
const SINCE = '2026-12-23T09:12:00.000Z';

const SERVER = {
  id: ID,
  name: 'Notes de test',
  kind: 'remote',
  state: 'connected',
  stateSince: SINCE,
  address: 'notes.exemple.test/mcp',
  hasKey: true,
  env: [],
  toolsActive: 2,
  toolsTotal: 3,
  toReview: 0,
};

const TOOL = {
  name: 'notes_search',
  description: 'Cherche dans les notes.',
  readOnly: true,
  enabled: true,
  confirm: true,
  confirmRestored: false,
  review: null,
  changes: [],
  present: true,
};

const LIST = { servers: [SERVER], localAvailable: false, activeTools: 2, maxActiveTools: 20 };
const DETAIL = { server: SERVER, tools: [TOOL] };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

interface Call {
  url: string;
  init: RequestInit;
}

function setup(respond: (call: Call) => Response | Promise<Response>): {
  client: McpClient;
  calls: Call[];
  timers: ManualTimers;
} {
  const calls: Call[] = [];
  const timers = manualTimers();
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createMcpClient({
    getSettings: () => ({ serverUrl: BASE, accessToken: TOKEN }),
    fetch: fakeFetch,
    timers,
  });
  return { client, calls, timers };
}

async function expectFailure(promise: Promise<unknown>, failure: ApiFailure): Promise<void> {
  const error: unknown = await promise.then(
    () => {
      throw new Error('la promesse aurait dû échouer');
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).failure).toEqual(failure);
}

/** A request that never answers, until its signal aborts it. */
function hanging(call: Call): Promise<Response> {
  return new Promise((_resolve, reject) => {
    call.init.signal?.addEventListener('abort', () => {
      reject(new Error('aborted'));
    });
  });
}

function bodyOf(call: Call | undefined): unknown {
  return JSON.parse(call?.init.body as string);
}

describe('client des serveurs MCP (#479)', () => {
  it('lit la liste des serveurs, sans clé ni valeur', async () => {
    const { client, calls } = setup(() => json(LIST));
    await expect(client.list()).resolves.toEqual(LIST);
    expect(calls[0]?.url).toBe(`${BASE}/mcp/servers`);
    expect(calls[0]?.init.method).toBe('GET');
  });

  it('refuse une liste illisible', async () => {
    const { client } = setup(() => json({ servers: 'non' }));
    await expectFailure(client.list(), { kind: 'invalid-response' });
  });

  it('lit un serveur et ses outils, l’identifiant encodé', async () => {
    const { client, calls } = setup(() => json(DETAIL));
    await expect(client.server(ID)).resolves.toEqual(DETAIL);
    expect(calls[0]?.url).toBe(`${BASE}/mcp/servers/${ID}`);
  });

  it('ajoute un serveur en ligne : 201 avec le serveur et ses outils', async () => {
    const { client, calls } = setup(() => json(DETAIL, 201));
    const body = {
      kind: 'remote' as const,
      name: 'Notes de test',
      url: 'https://notes.exemple.test/mcp',
      key: 'cle',
    };
    await expect(client.add(body)).resolves.toEqual(DETAIL);
    expect(calls[0]?.url).toBe(`${BASE}/mcp/servers`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(bodyOf(calls[0])).toEqual(body);
  });

  it('laisse à un ajout en ligne le temps de joindre le serveur', async () => {
    const { client, timers } = setup(hanging);
    const adding = client.add({ kind: 'remote', name: 'N', url: 'https://n.test/mcp' });
    await Promise.resolve();
    timers.advance(MCP_CONNECT_TIMEOUT_MS - 1);
    timers.advance(1);
    await expectFailure(adding, { kind: 'offline' });
    expect(MCP_CONNECT_TIMEOUT_MS).toBeGreaterThan(15_000);
  });

  it('laisse 2 min 30 à un ajout local, le temps du premier téléchargement', async () => {
    const { client, timers } = setup(hanging);
    let settled = false;
    const adding = client.add({ kind: 'local', name: 'D', command: 'uvx dico', env: [] });
    void adding.then(
      () => (settled = true),
      () => (settled = true),
    );
    await Promise.resolve();
    timers.advance(MCP_LOCAL_TIMEOUT_MS - 1);
    await Promise.resolve();
    expect(settled).toBe(false);
    timers.advance(1);
    await expectFailure(adding, { kind: 'offline' });
    expect(MCP_LOCAL_TIMEOUT_MS).toBe(150_000);
  });

  it('garde le motif d’un ajout refusé', async () => {
    const { client } = setup(() =>
      json(
        {
          error: {
            code: 'conflict',
            message: 'Les serveurs locaux ne sont pas installés.',
            reason: 'local_unavailable',
          },
        },
        409,
      ),
    );
    await expectFailure(client.add({ kind: 'local', name: 'D', command: 'uvx d', env: [] }), {
      kind: 'server',
      status: 409,
      code: 'conflict',
      message: 'Les serveurs locaux ne sont pas installés.',
      reason: 'local_unavailable',
    });
  });

  it('écrit l’interrupteur d’un outil, son nom encodé, et rend l’outil', async () => {
    const { client, calls } = setup(() => json({ ...TOOL, confirm: false }));
    await expect(client.updateTool(ID, 'notes.search/x', { confirm: false })).resolves.toEqual({
      ...TOOL,
      confirm: false,
    });
    expect(calls[0]?.url).toBe(`${BASE}/mcp/servers/${ID}/tools/notes.search%2Fx`);
    expect(calls[0]?.init.method).toBe('PATCH');
    expect(bodyOf(calls[0])).toEqual({ confirm: false });
  });

  it('dit « J’ai lu » pour un outil', async () => {
    const { client, calls } = setup(() => json(TOOL));
    await expect(client.ack(ID, 'note_create')).resolves.toEqual(TOOL);
    expect(calls[0]?.url).toBe(`${BASE}/mcp/servers/${ID}/tools/note_create/ack`);
    expect(calls[0]?.init.method).toBe('POST');
  });

  it('remplace la clé d’un serveur en ligne', async () => {
    const { client, calls } = setup(() => json(DETAIL));
    await expect(client.replaceKey(ID, { key: 'k', header: 'X-API-Key' })).resolves.toEqual(DETAIL);
    expect(calls[0]?.url).toBe(`${BASE}/mcp/servers/${ID}/key`);
    expect(calls[0]?.init.method).toBe('PUT');
    expect(bodyOf(calls[0])).toEqual({ key: 'k', header: 'X-API-Key' });
  });

  it('modifie un serveur local : une variable sans valeur garde la sienne', async () => {
    const { client, calls } = setup(() => json(DETAIL));
    const body = { command: 'uvx dico', env: [{ name: 'DICO_CLE' }, { name: 'A', value: 'b' }] };
    await expect(client.updateLocal(ID, body)).resolves.toBeUndefined();
    expect(calls[0]?.url).toBe(`${BASE}/mcp/servers/${ID}/local`);
    expect(calls[0]?.init.method).toBe('PATCH');
    expect(bodyOf(calls[0])).toEqual(body);
  });

  it('laisse 30 s au nouvel essai d’un serveur en ligne, 2 min 30 à la relance d’un local', async () => {
    const { client, timers } = setup(hanging);
    const remote = client.retry(ID, 'remote');
    let localSettled = false;
    const local = client.retry(ID, 'local');
    void local.then(
      () => (localSettled = true),
      () => (localSettled = true),
    );
    await Promise.resolve();
    timers.advance(MCP_CONNECT_TIMEOUT_MS);
    await expectFailure(remote, { kind: 'offline' });
    expect(localSettled).toBe(false);
    timers.advance(MCP_LOCAL_TIMEOUT_MS - MCP_CONNECT_TIMEOUT_MS);
    await expectFailure(local, { kind: 'offline' });
  });

  it('réessaie un serveur et rend son état', async () => {
    const { client, calls } = setup(() => json({ ...SERVER, state: 'unreachable' }));
    await expect(client.retry(ID, 'remote')).resolves.toMatchObject({ state: 'unreachable' });
    expect(calls[0]?.url).toBe(`${BASE}/mcp/servers/${ID}/retry`);
    expect(calls[0]?.init.method).toBe('POST');
  });

  it('retire un serveur (204)', async () => {
    const { client, calls } = setup(() => new Response(null, { status: 204 }));
    await expect(client.remove(ID)).resolves.toBeUndefined();
    expect(calls[0]?.url).toBe(`${BASE}/mcp/servers/${ID}`);
    expect(calls[0]?.init.method).toBe('DELETE');
  });
});
