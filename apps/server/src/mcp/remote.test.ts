import { Client } from '@modelcontextprotocol/client';
import { HEADER_MISMATCH_WORD, startMcpTestServer } from '@murphy/mcp-test-server';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { mcpTestNetwork, type McpTestNetwork } from '../../test/mcpNetwork.js';
import { type LocalHttpServer, type Route, startLocalHttpServer } from '../../test/httpServer.js';
import { manualTimers } from '../../test/timers.js';
import { systemTimers, type Timers } from '../timers.js';
import {
  connectRemote,
  McpAnswerTooLargeError,
  type McpConnection,
  McpConnectError,
  type RemoteFailure,
  type RemoteTarget,
} from './remote.js';

const NOTES_URL = new URL('https://notes.exemple.test/mcp');

const closing: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

async function testServer(options: Parameters<typeof startMcpTestServer>[0] = {}) {
  const server = await startMcpTestServer(options);
  closing.push(() => server.close());
  return server;
}

async function localServer(route: Route): Promise<LocalHttpServer> {
  const server = await startLocalHttpServer(route);
  closing.push(() => server.close());
  return server;
}

function target(fields: Partial<RemoteTarget> = {}): RemoteTarget {
  return { url: NOTES_URL, key: null, header: null, ...fields };
}

interface Options {
  network: McpTestNetwork;
  timers?: Timers;
  onToolsChanged?: () => void;
}

async function connect(remote: RemoteTarget, options: Options) {
  const result = await connectRemote(remote, {
    network: options.network,
    timers: options.timers ?? systemTimers,
    timeoutMs: 10_000,
    onToolsChanged: options.onToolsChanged ?? (() => undefined),
  });
  closing.push(() => result.connection.close());
  return result;
}

/** The reason the connection failed with. */
async function failure(remote: RemoteTarget, options: Options): Promise<RemoteFailure> {
  const error: unknown = await connect(remote, options).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(McpConnectError);
  return (error as McpConnectError).reason;
}

function networkTo(server: { port: number }): McpTestNetwork {
  return mcpTestNetwork({ 'notes.exemple.test': { port: server.port } });
}

/**
 * A small MCP server whose stream of notifications (`GET`) ends at once, asking to be opened again
 * without any delay (`retry: 0`).
 */
const streamEndingServer: Route = (req, res) => {
  if (req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'text/event-stream' }).end('retry: 0\n\n');
    return;
  }
  if (req.method !== 'POST') {
    res.writeHead(405).end();
    return;
  }
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (chunk: string) => {
    body += chunk;
  });
  req.on('end', () => {
    const message = JSON.parse(body) as {
      id?: number;
      method: string;
      params?: { protocolVersion?: string };
    };
    if (message.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    const result =
      message.method === 'initialize'
        ? {
            protocolVersion: message.params?.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'Flux', version: '1.0.0' },
          }
        : { tools: [] };
    res
      .writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'session-1' })
      .end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
};

describe('connectRemote', () => {
  it('reaches a server by https, behind a public address, and reads its tools', async () => {
    const server = await testServer();
    const network = networkTo(server);
    const { tools } = await connect(target(), { network });
    expect(tools.map((tool) => tool.name)).toEqual(['notes_search', 'note_create', 'note_delete']);
    expect(tools[0]?.annotations).toEqual({ readOnlyHint: true });
    expect(network.resolve.mock.calls[0]?.[0]).toBe('notes.exemple.test');
    expect(server.requests[0]?.headers.host).toBe('notes.exemple.test');
  });

  it('sends the key as a bearer token by default', async () => {
    const server = await testServer({ key: 'cle-zqxjkv' });
    await connect(target({ key: 'cle-zqxjkv' }), { network: networkTo(server) });
    expect(
      server.requests.every((request) => request.headers.authorization === 'Bearer cle-zqxjkv'),
    ).toBe(true);
  });

  it('sends the key alone in another header, and no Authorization', async () => {
    const server = await testServer({ key: 'cle-zqxjkv', header: 'X-API-Key' });
    await connect(target({ key: 'cle-zqxjkv', header: 'X-API-Key' }), {
      network: networkTo(server),
    });
    expect(server.requests[0]?.headers['x-api-key']).toBe('cle-zqxjkv');
    expect(server.requests.some((request) => request.headers.authorization !== undefined)).toBe(
      false,
    );
  });

  it('fails with refused_key on a 401 without resource_metadata, or a 403', async () => {
    const server = await testServer({ key: 'cle-zqxjkv' });
    expect(await failure(target({ key: 'autre' }), { network: networkTo(server) })).toBe(
      'refused_key',
    );
    expect(await failure(target(), { network: networkTo(server) })).toBe('refused_key');
    const forbidden = await localServer((_req, res) => {
      res.writeHead(403).end();
    });
    expect(await failure(target(), { network: networkTo(forbidden) })).toBe('refused_key');
  });

  it('fails with oauth_required on a 401 with resource_metadata', async () => {
    const server = await testServer({ oauth: true });
    expect(await failure(target(), { network: networkTo(server) })).toBe('oauth_required');
  });

  it.each([
    ['a private address', [{ address: '10.0.0.1', family: 4 }]],
    ['a loopback address', [{ address: '127.0.0.1', family: 4 }]],
    [
      'a public and a private address',
      [
        { address: '93.184.215.14', family: 4 },
        { address: '192.168.1.2', family: 4 },
      ],
    ],
    ['an IPv4-mapped address', [{ address: '::ffff:10.0.0.1', family: 6 }]],
    ['a unique local IPv6 address', [{ address: 'fd00::1', family: 6 }]],
    ['a link-local address', [{ address: '169.254.169.254', family: 4 }]],
  ])('refuses a name that resolves to %s, without opening a socket', async (_case, addresses) => {
    const network = mcpTestNetwork({ 'notes.exemple.test': { addresses } });
    expect(await failure(target(), { network })).toBe('private_address');
    expect(network.open).not.toHaveBeenCalled();
  });

  it.each([
    ['https://127.0.0.1/mcp'],
    ['https://[::1]/mcp'],
    ['https://10.1.2.3/mcp'],
    ['https://localhost/mcp'],
    ['https://nas.localhost/mcp'],
    ['https://0.0.0.0/mcp'],
    ['https://[::ffff:7f00:1]/mcp'],
  ])('refuses %s without resolving it', async (url) => {
    const network = mcpTestNetwork({});
    expect(await failure(target({ url: new URL(url) }), { network })).toBe('private_address');
    expect(network.resolve).not.toHaveBeenCalled();
    expect(network.open).not.toHaveBeenCalled();
  });

  it('fails with unreachable on a name that does not exist, or a closed port', async () => {
    expect(await failure(target(), { network: mcpTestNetwork({}) })).toBe('unreachable');
    const closed = mcpTestNetwork({
      'notes.exemple.test': { addresses: [{ address: '93.184.215.14', family: 4 }] },
    });
    expect(await failure(target(), { network: closed })).toBe('unreachable');
  });

  it('fails with not_mcp on a page that is not MCP', async () => {
    const page = await localServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<html></html>');
    });
    expect(await failure(target(), { network: networkTo(page) })).toBe('not_mcp');
  });

  it('never follows a redirect, even to its own origin', async () => {
    const redirect = await localServer((_req, res) => {
      res.writeHead(307, { location: 'https://notes.exemple.test/ailleurs' }).end();
    });
    const network = networkTo(redirect);
    expect(await failure(target(), { network })).toBe('not_mcp');
    expect(redirect.requests).toHaveLength(1);
  });

  it('stops reading an answer past 2 MB', async () => {
    const big = await localServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(`{"jsonrpc":"2.0","id":0,"result":{"pad":"${'x'.repeat(3 * 1024 * 1024)}"}}`);
    });
    expect(await failure(target(), { network: networkTo(big) })).toBe('not_mcp');
  });

  it('gives up after its delay, as unreachable', async () => {
    const silent = await localServer(() => {
      // Never answers.
    });
    const timers = manualTimers();
    const network = networkTo(silent);
    const pending = failure(target(), { network, timers });
    await vi.waitFor(() => {
      expect(silent.requests).toHaveLength(1);
    });
    timers.advance(10_000);
    expect(await pending).toBe('unreachable');
  });

  it('calls a tool, and tells a change of the tools', async () => {
    const server = await testServer();
    const onToolsChanged = vi.fn();
    const { connection } = await connect(target(), { network: networkTo(server), onToolsChanged });
    const result = await connection.callTool(
      'notes_search',
      { query: 'vélo' },
      AbortSignal.timeout(5_000),
    );
    expect(JSON.stringify(result.content)).toContain('Révision du vélo');
    server.scenario('new-tool');
    await vi.waitFor(() => {
      expect(onToolsChanged).toHaveBeenCalled();
    });
    const tools = await connection.listTools(AbortSignal.timeout(5_000));
    expect(tools.map((tool) => tool.name)).toContain('note_export');
  });

  it('calls a tool with one request: never a reading of the tools, nor a second call', async () => {
    const server = await testServer();
    const { connection } = await connect(target(), { network: networkTo(server) });
    // The SDK's own `callTool` may read the tools itself (its output validators, a mismatched
    // header of the modern protocol), past the pages and the 100 tools of the catalog, then call
    // a second time: never used.
    const sdkCallTool = vi.spyOn(Client.prototype, 'callTool');
    onTestFinished(() => {
      sdkCallTool.mockRestore();
    });
    const listed = server.state.listings;
    await expect(
      connection.callTool(
        'notes_search',
        { query: HEADER_MISMATCH_WORD },
        AbortSignal.timeout(5_000),
      ),
    ).rejects.toBeInstanceOf(Error);
    await connection.callTool('notes_search', { query: 'vélo' }, AbortSignal.timeout(5_000));
    // The tools are read by the catalog alone, its pages and its 100 tools bounded.
    expect(server.state.listings).toBe(listed);
    expect(server.state.calls).toBe(2);
    expect(sdkCallTool).not.toHaveBeenCalled();
  });

  it('fails a call whose answer passes 2 MB, the connection still usable', async () => {
    const server = await testServer();
    const { connection } = await connect(target(), { network: networkTo(server) });
    await expect(
      connection.callTool('notes_search', { query: 'démesuré' }, AbortSignal.timeout(5_000)),
    ).rejects.toBeInstanceOf(McpAnswerTooLargeError);
    const tools = await connection.listTools(AbortSignal.timeout(5_000));
    expect(tools).toHaveLength(3);
    // The number of the call stays with Murphy.
    expect(server.requests.some((request) => 'x-murphy-call' in request.headers)).toBe(false);
  });

  it('opens the stream of the notifications again 5 s apart at least, 20 times at most', async () => {
    const server = await localServer(streamEndingServer);
    const timers = manualTimers();
    await connect(target(), { network: networkTo(server), timers });
    const streams = () => server.requests.filter((request) => request.method === 'GET').length;
    await vi.waitFor(() => {
      expect(streams()).toBe(1);
      expect(timers.pending()).toBe(1);
    });
    // The server asked for no delay.
    timers.advance(4_999);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(streams()).toBe(1);
    for (let opened = 2; opened <= 21; opened += 1) {
      timers.advance(5_000);
      await vi.waitFor(() => {
        expect(streams()).toBe(opened);
        expect(timers.pending()).toBe(opened <= 20 ? 1 : 0);
      });
    }
    timers.advance(60 * 60_000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(streams()).toBe(21);
  });

  it('knows its session was lost (404)', async () => {
    const server = await testServer();
    const { connection } = await connect(target(), { network: networkTo(server) });
    expect(connection.sessionLost).toBe(false);
    server.dropSessions();
    await expect(connection.listTools(AbortSignal.timeout(5_000))).rejects.toThrow();
    expect(connection.sessionLost).toBe(true);
  });

  it('checks the address again at each connection: a name now private is refused', async () => {
    const server = await testServer();
    const hosts: Record<
      string,
      { port: number } | { addresses: { address: string; family: number }[] }
    > = {
      'notes.exemple.test': { port: server.port },
    };
    const network = mcpTestNetwork(hosts);
    const { connection }: { connection: McpConnection } = await connect(target(), { network });
    hosts['notes.exemple.test'] = { addresses: [{ address: '10.0.0.1', family: 4 }] };
    await connection.close();
    expect(await failure(target(), { network })).toBe('private_address');
  });
});
