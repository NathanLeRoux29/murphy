import { type Mock, vi } from 'vitest';

import type { ResolvedAddress } from '../src/web/address.js';
import { type Network, systemNetwork } from '../src/web/network.js';

/** The public address every name of the tests resolves to, unless told otherwise. */
const PUBLIC_ADDRESS: ResolvedAddress = { address: '93.184.215.14', family: 4 };

/**
 * Where a name of the tests leads: a local server on `port` (behind a public address), or the
 * addresses given, which the guard checks as it would real ones.
 */
type Host = { port: number } | { addresses: readonly ResolvedAddress[] };

export interface McpTestNetwork extends Network {
  resolve: Mock<Network['resolve']>;
  open: Mock<Network['open']>;
}

/**
 * The network of the online MCP servers in the tests: the real guarded connector runs on it,
 * with two differences only. A name resolves from `hosts` (any other does not exist), and a
 * socket to a checked public address goes to the local server of that name, in plain HTTP: the
 * address stays `https://notes.exemple.test/mcp`, its `Host` header too. Only code gives it to the
 * server (`AppDeps.mcpNetwork`): no setting does.
 */
export function mcpTestNetwork(hosts: Readonly<Record<string, Host>>): McpTestNetwork {
  return {
    resolve: vi.fn<Network['resolve']>((hostname) => {
      const host = hosts[hostname];
      if (host === undefined) return Promise.reject(new Error('ENOTFOUND'));
      return Promise.resolve('port' in host ? [PUBLIC_ADDRESS] : host.addresses);
    }),
    open: vi.fn<Network['open']>((_addresses, options, callback) => {
      const host = hosts[options.hostname];
      // A host without a local server (a public address given as is): a closed port.
      const port = host !== undefined && 'port' in host ? String(host.port) : '1';
      systemNetwork.open(
        [{ address: '127.0.0.1', family: 4 }],
        { ...options, protocol: 'http:', port },
        callback,
      );
    }),
  };
}
