import { type AddressInfo, createServer, Socket } from 'node:net';
import type { buildConnector } from 'undici';
import { describe, expect, it, vi } from 'vitest';

import {
  AddressRefusedError,
  guardedConnector,
  type Network,
  type ResolvedAddress,
  pinnedLookup,
  systemNetwork,
} from './network.js';

const PUBLIC_A: ResolvedAddress = { address: '93.184.215.14', family: 4 };
const PUBLIC_B: ResolvedAddress = { address: '2606:4700:4700::1111', family: 6 };

function options(hostname: string): buildConnector.Options {
  return { hostname, host: hostname, protocol: 'https:', port: '', servername: hostname };
}

/** A network whose resolver answers from a table, and whose `open` only records its calls. */
function fakeNetwork(table: Record<string, readonly ResolvedAddress[]>) {
  const socket = new Socket();
  const network = {
    resolve: vi.fn((hostname: string) => {
      const addresses = table[hostname];
      return addresses === undefined
        ? Promise.reject(new Error(`ENOTFOUND ${hostname}`))
        : Promise.resolve(addresses);
    }),
    open: vi.fn<Network['open']>((_addresses, _options, callback) => {
      callback(null, socket);
    }),
  };
  return { network, socket };
}

/** Runs the connector once and returns what its callback got. */
function connect(network: Network, hostname: string) {
  return new Promise<{ error: Error | null; socket: unknown }>((resolve) => {
    guardedConnector(network)(options(hostname), (error, socket) => {
      resolve({ error, socket });
    });
  });
}

describe('guardedConnector', () => {
  it('resolves a name once and connects to the addresses it checked, the name unchanged', async () => {
    const { network, socket } = fakeNetwork({ 'page.test': [PUBLIC_A, PUBLIC_B] });
    const result = await connect(network, 'page.test');
    expect(result).toEqual({ error: null, socket });
    expect(network.resolve).toHaveBeenCalledTimes(1);
    expect(network.resolve).toHaveBeenCalledWith('page.test');
    expect(network.open).toHaveBeenCalledTimes(1);
    // The name stays in the options: TLS checks the certificate against it (SNI).
    expect(network.open.mock.calls[0]?.slice(0, 2)).toEqual([
      [PUBLIC_A, PUBLIC_B],
      options('page.test'),
    ]);
  });

  it('refuses a name when one of its addresses is private, even among public ones', async () => {
    const { network } = fakeNetwork({
      'mixed.test': [PUBLIC_A, { address: '10.0.0.1', family: 4 }, PUBLIC_B],
    });
    const result = await connect(network, 'mixed.test');
    expect(result.error).toBeInstanceOf(AddressRefusedError);
    expect(result.socket).toBeNull();
    expect(network.open).not.toHaveBeenCalled();
  });

  it.each([
    ['loopback', { address: '127.0.0.1', family: 4 }],
    ['IPv4-mapped loopback', { address: '::ffff:127.0.0.1', family: 6 }],
    ['IPv6 loopback', { address: '::1', family: 6 }],
    ['link local', { address: 'fe80::1', family: 6 }],
  ])('refuses a name that resolves to a %s address', async (_case, address) => {
    const { network } = fakeNetwork({ 'evil.test': [address] });
    expect((await connect(network, 'evil.test')).error).toBeInstanceOf(AddressRefusedError);
    expect(network.open).not.toHaveBeenCalled();
  });

  it.each(['localhost', 'localhost.', 'app.localhost'])(
    'refuses %s without resolving it',
    async (hostname) => {
      const { network } = fakeNetwork({ [hostname]: [PUBLIC_A] });
      expect((await connect(network, hostname)).error).toBeInstanceOf(AddressRefusedError);
      expect(network.resolve).not.toHaveBeenCalled();
      expect(network.open).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['93.184.215.14', PUBLIC_A],
    ['2606:4700:4700::1111', PUBLIC_B],
    ['[2606:4700:4700::1111]', PUBLIC_B],
  ])('connects to the public address %s without resolving it', async (hostname, address) => {
    const { network } = fakeNetwork({});
    expect((await connect(network, hostname)).error).toBeNull();
    expect(network.resolve).not.toHaveBeenCalled();
    expect(network.open.mock.calls[0]?.[0]).toEqual([address]);
  });

  it.each(['127.0.0.1', '0.0.0.0', '::1', '::ffff:7f00:1', '[::]'])(
    'refuses the address %s without resolving it',
    async (hostname) => {
      const { network } = fakeNetwork({});
      expect((await connect(network, hostname)).error).toBeInstanceOf(AddressRefusedError);
      expect(network.resolve).not.toHaveBeenCalled();
      expect(network.open).not.toHaveBeenCalled();
    },
  );

  it('fails without refusing when the name does not resolve', async () => {
    const { network } = fakeNetwork({});
    const result = await connect(network, 'unknown.test');
    expect(result.error).toBeInstanceOf(Error);
    expect(result.error).not.toBeInstanceOf(AddressRefusedError);
    // The resolver's message names the host: it is not passed on.
    expect(result.error?.message).toBe('Host unreachable');
    expect(network.open).not.toHaveBeenCalled();
  });

  it('fails without refusing when the name resolves to nothing', async () => {
    const { network } = fakeNetwork({ 'empty.test': [] });
    const result = await connect(network, 'empty.test');
    expect(result.error).toBeInstanceOf(Error);
    expect(result.error).not.toBeInstanceOf(AddressRefusedError);
    expect(network.open).not.toHaveBeenCalled();
  });
});

describe('pinnedLookup', () => {
  const addresses = [PUBLIC_B, PUBLIC_A];

  it('gives every checked address when all are asked for, whatever the name', () => {
    const callback = vi.fn();
    pinnedLookup(addresses)('other.test', { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, addresses);
  });

  it('gives the first checked address when one is asked for', () => {
    const callback = vi.fn();
    pinnedLookup(addresses)('other.test', {}, callback);
    expect(callback).toHaveBeenCalledWith(null, PUBLIC_B.address, PUBLIC_B.family);
  });
});

describe('AddressRefusedError', () => {
  it('says nothing about the address', () => {
    expect(new AddressRefusedError().message).toBe('Address refused');
  });
});

describe('systemNetwork', () => {
  it('resolves every address of a name', async () => {
    const addresses = await systemNetwork.resolve('localhost');
    expect(addresses.length).toBeGreaterThan(0);
    for (const { address } of addresses) expect(['127.0.0.1', '::1']).toContain(address);
  });

  it('connects to a given address without resolving the name again', async () => {
    let connected!: () => void;
    const accepted = new Promise<void>((resolve) => {
      connected = resolve;
    });
    const server = createServer((socket) => {
      socket.destroy();
      connected();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = String((server.address() as AddressInfo).port);
    try {
      // `page.test` does not resolve: only the given address can be reached.
      const socket = await new Promise<Socket>((resolve, reject) => {
        systemNetwork.open(
          [{ address: '127.0.0.1', family: 4 }],
          { hostname: 'page.test', host: 'page.test', protocol: 'http:', port },
          (error, opened) => {
            if (error === null) resolve(opened);
            else reject(error);
          },
        );
      });
      await accepted;
      expect(socket.remoteAddress).toBe('127.0.0.1');
      socket.destroy();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
