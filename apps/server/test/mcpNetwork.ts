import { type Mock, vi } from 'vitest';

import type { Network } from '../src/web/network.js';
import { mcpLocalNetwork, type McpTestHost } from './mcpLocalNetwork.js';

export interface McpTestNetwork extends Network {
  resolve: Mock<Network['resolve']>;
  open: Mock<Network['open']>;
}

/**
 * The network of the online MCP servers in the tests (`mcpLocalNetwork`), each of its two
 * functions spied on.
 */
export function mcpTestNetwork(hosts: Readonly<Record<string, McpTestHost>>): McpTestNetwork {
  const network = mcpLocalNetwork(hosts);
  return {
    resolve: vi.fn<Network['resolve']>(network.resolve),
    open: vi.fn<Network['open']>(network.open),
  };
}
