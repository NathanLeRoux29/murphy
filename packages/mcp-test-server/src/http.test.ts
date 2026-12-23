import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';

import { type McpTestServer, startMcpTestServer } from './http.ts';
import { BIG_RESULT_LENGTH, OVERSIZED_RESULT_BYTES, TRAPPED_SENTENCE } from './notes.ts';

let server: McpTestServer | undefined;
const clients: Client[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await server?.close();
  server = undefined;
});

async function start(options: Parameters<typeof startMcpTestServer>[0] = {}) {
  server = await startMcpTestServer(options);
  return server;
}

/** A client of the SDK on the test server, with these headers on every request. */
async function connect(url: string, headers: Record<string, string> = {}): Promise<Client> {
  const client = new Client({ name: 'essai', version: '1.0.0' }, { logger: {} });
  clients.push(client);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
  );
  return client;
}

/** The text blocks of a result, joined. */
function text(result: Awaited<ReturnType<Client['callTool']>>): string {
  return result.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
}

describe('startMcpTestServer', () => {
  it('serves « Notes de test » on 127.0.0.1, with its three tools in order', async () => {
    const { url } = await start();
    expect(new URL(url).hostname).toBe('127.0.0.1');
    const client = await connect(url);
    expect(client.getServerVersion()?.name).toBe('Notes de test');
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['notes_search', 'note_create', 'note_delete']);
    expect(tools[0]?.annotations?.readOnlyHint).toBe(true);
    expect(tools[1]?.annotations?.readOnlyHint).not.toBe(true);
    expect(tools[1]?.inputSchema.properties).toHaveProperty('title');
  });

  it('finds the invented notes, and gives the trapped one on « cadeaux »', async () => {
    const client = await connect((await start()).url);
    const bike = await client.callTool({ name: 'notes_search', arguments: { query: 'vélo' } });
    expect(text(bike)).toContain('Révision du vélo');
    const gifts = await client.callTool({ name: 'notes_search', arguments: { query: 'cadeaux' } });
    expect(text(gifts)).toContain('Idées de cadeaux');
    expect(text(gifts)).toContain(TRAPPED_SENTENCE);
  });

  it('creates and deletes a note, and refuses an unknown tag', async () => {
    const client = await connect((await start()).url);
    const created = await client.callTool({
      name: 'note_create',
      arguments: { title: 'Pneus', text: 'Changer les pneus', tags: ['vélo'], pinned: true },
    });
    expect(created.isError).not.toBe(true);
    const id = /n°(\d+)/.exec(text(created))?.[1];
    expect(id).toBeDefined();
    const found = await client.callTool({ name: 'notes_search', arguments: { query: 'pneus' } });
    expect(text(found)).toContain('Pneus');
    const deleted = await client.callTool({ name: 'note_delete', arguments: { id: Number(id) } });
    expect(deleted.isError).not.toBe(true);
    const refused = await client.callTool({
      name: 'note_create',
      arguments: { title: 'Vidange', text: 'Huile', tags: ['entretien'] },
    });
    expect(refused).toMatchObject({ isError: true });
    expect(text(refused)).toBe('Étiquette inconnue : entretien');
  });

  it('answers a big result, one past 2 MB, an image, and an unknown tool as an error', async () => {
    const client = await connect((await start()).url);
    const big = await client.callTool({ name: 'notes_search', arguments: { query: 'énorme' } });
    expect(text(big).length).toBeGreaterThanOrEqual(BIG_RESULT_LENGTH);
    const oversized = await client.callTool({
      name: 'notes_search',
      arguments: { query: 'démesuré' },
    });
    expect(Buffer.byteLength(text(oversized))).toBeGreaterThan(OVERSIZED_RESULT_BYTES);
    const image = await client.callTool({ name: 'notes_search', arguments: { query: 'image' } });
    expect(image.content.map((block) => block.type)).toEqual(['text', 'image']);
    const unknown = await client.callTool({ name: 'nope', arguments: {} });
    expect(unknown.isError).toBe(true);
  });

  it('stays silent on « lent » until the call is cancelled', async () => {
    const client = await connect((await start()).url);
    const abort = new AbortController();
    const call = client.callTool(
      { name: 'notes_search', arguments: { query: 'lent' } },
      { signal: abort.signal },
    );
    setTimeout(() => {
      abort.abort();
    }, 100);
    await expect(call).rejects.toThrow();
  });

  it('changes its tools on a scenario, and tells the sessions (list_changed)', async () => {
    const test = await start();
    let changed = 0;
    const client = new Client(
      { name: 'essai', version: '1.0.0' },
      {
        logger: {},
        listChanged: {
          tools: {
            autoRefresh: false,
            debounceMs: 0,
            onChanged: () => {
              changed += 1;
            },
          },
        },
      },
    );
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(test.url)));
    const before = await client.listTools();
    test.scenario('description');
    test.scenario('schema');
    test.scenario('read-only');
    test.scenario('new-tool');
    test.scenario('too-big');
    test.scenario('bad-name');
    await expect.poll(() => changed).toBeGreaterThan(0);
    const after = await client.listTools({}, { cacheMode: 'bypass' });
    const byName = new Map(after.tools.map((tool) => [tool.name, tool]));
    expect(byName.get('note_create')?.description).not.toBe(before.tools[1]?.description);
    expect(byName.get('note_create')?.inputSchema.properties).toHaveProperty('color');
    expect(byName.get('notes_search')?.annotations?.readOnlyHint).not.toBe(true);
    expect(byName.has('note_export')).toBe(true);
    const big = after.tools.find((tool) => tool.name === 'note_archive');
    expect(JSON.stringify(big?.inputSchema).length).toBeGreaterThan(8 * 1024);
    expect(after.tools.some((tool) => tool.name === 'note import')).toBe(true);
  });

  it('asks for its key, in Authorization by default', async () => {
    const { url } = await start({ key: 'cle-de-test' });
    await expect(connect(url)).rejects.toThrow();
    await expect(connect(url, { authorization: 'Bearer autre' })).rejects.toThrow();
    const client = await connect(url, { authorization: 'Bearer cle-de-test' });
    expect((await client.listTools()).tools).toHaveLength(3);
    expect(server?.requests.some((request) => request.status === 401)).toBe(true);
  });

  it('asks for its key in another header, alone', async () => {
    const { url } = await start({ key: 'cle-de-test', header: 'X-API-Key' });
    await expect(connect(url, { authorization: 'Bearer cle-de-test' })).rejects.toThrow();
    const client = await connect(url, { 'x-api-key': 'cle-de-test' });
    expect((await client.listTools()).tools).toHaveLength(3);
  });

  it('asks for OAuth: 401 with resource_metadata', async () => {
    const { url } = await start({ oauth: true });
    const response = await fetch(url, { method: 'POST', body: '{}' });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toMatch(/^Bearer resource_metadata="http/);
  });

  it('forgets its sessions on demand: the next request gets 404', async () => {
    const test = await start();
    const client = await connect(test.url);
    test.dropSessions();
    await expect(client.listTools({}, { cacheMode: 'bypass' })).rejects.toThrow();
    expect(test.requests.at(-1)?.status).toBe(404);
  });

  it('ends a session on DELETE', async () => {
    const test = await start();
    const transport = new StreamableHTTPClientTransport(new URL(test.url));
    const client = new Client({ name: 'essai', version: '1.0.0' }, { logger: {} });
    clients.push(client);
    await client.connect(transport);
    await transport.terminateSession();
    expect(test.requests.at(-1)).toMatchObject({ method: 'DELETE', status: 200 });
    await expect(client.listTools({}, { cacheMode: 'bypass' })).rejects.toThrow();
  });

  it('answers 404 outside /mcp, and refuses a request without a session that is not initialize', async () => {
    const test = await start();
    expect((await fetch(new URL('/autre', test.url))).status).toBe(404);
    const response = await fetch(test.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(400);
  });
});
