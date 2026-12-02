import { type AddressInfo, createServer, Socket } from 'node:net';
import type { buildConnector } from 'undici';
import { afterEach, describe, expect, it, type Mock, vi } from 'vitest';

import { type FakeDns, startFakeDns } from '../../test/fakeDns.js';
import type { ResolvedAddress } from './address.js';
import {
  AddressRefusedError,
  createSystemNetwork,
  guardedConnector,
  type Network,
  pinnedLookup,
  systemNetwork,
} from './network.js';

const PUBLIC_V4: ResolvedAddress = { address: '93.184.215.14', family: 4 };
const PUBLIC_V6: ResolvedAddress = { address: '2606:4700:4700::1111', family: 6 };

const SIGNAL = new AbortController().signal;

function options(hostname: string): buildConnector.Options {
  return { hostname, host: hostname, protocol: 'https:', port: '', servername: hostname };
}

interface FakeNetwork extends Network {
  resolve: Mock<Network['resolve']>;
  open: Mock<Network['open']>;
}

/** A network whose resolver answers from a table, and whose `open` only records its calls. */
function fakeNetwork(table: Record<string, readonly ResolvedAddress[]>) {
  const socket = new Socket();
  const network: FakeNetwork = {
    resolve: vi.fn<Network['resolve']>((hostname) => {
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
function connect(network: Network, hostname: string, signal = SIGNAL) {
  return new Promise<{ error: Error | null; socket: unknown }>((resolve) => {
    guardedConnector(network, signal)(options(hostname), (error, socket) => {
      resolve({ error, socket });
    });
  });
}

describe('guardedConnector', () => {
  it('resolves a name once and connects to the addresses it checked, the name unchanged', async () => {
    const { network, socket } = fakeNetwork({ 'page.test': [PUBLIC_V4, PUBLIC_V6] });
    const result = await connect(network, 'page.test');
    expect(result).toEqual({ error: null, socket });
    expect(network.resolve).toHaveBeenCalledTimes(1);
    expect(network.resolve).toHaveBeenCalledWith('page.test', SIGNAL);
    expect(network.open).toHaveBeenCalledTimes(1);
    // The name stays in the options: TLS checks the certificate against it (SNI).
    expect(network.open.mock.calls[0]?.slice(0, 2)).toEqual([
      [PUBLIC_V4, PUBLIC_V6],
      options('page.test'),
    ]);
  });

  it.each([
    ['a private address among public ones', [PUBLIC_V4, { address: '10.0.0.1', family: 4 }]],
    ['a loopback address', [{ address: '127.0.0.1', family: 4 }]],
    ['an IPv4-mapped loopback address', [{ address: '::ffff:127.0.0.1', family: 6 }]],
    ['an IPv6 loopback address', [{ address: '::1', family: 6 }]],
    ['a link-local address', [{ address: 'fe80::1', family: 6 }]],
  ])(
    'fails on a name that resolves to %s exactly as on a name that does not exist',
    async (_case, addresses) => {
      const { network } = fakeNetwork({ 'nas.lan': addresses });
      const lan = await connect(network, 'nas.lan');
      const unknown = await connect(network, 'unknown.lan');
      // Nothing tells a LAN name from a missing one: the model cannot map the network.
      expect(lan.error).not.toBeInstanceOf(AddressRefusedError);
      expect(lan.error).toEqual(unknown.error);
      expect(lan.error?.message).toBe('Host unreachable');
      expect(lan.socket).toBeNull();
      expect(network.open).not.toHaveBeenCalled();
    },
  );

  it.each(['localhost', 'localhost.', 'app.localhost'])(
    'refuses %s without resolving it',
    async (hostname) => {
      const { network } = fakeNetwork({ [hostname]: [PUBLIC_V4] });
      expect((await connect(network, hostname)).error).toBeInstanceOf(AddressRefusedError);
      expect(network.resolve).not.toHaveBeenCalled();
      expect(network.open).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['93.184.215.14', PUBLIC_V4],
    ['2606:4700:4700::1111', PUBLIC_V6],
    ['[2606:4700:4700::1111]', PUBLIC_V6],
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

  it('fails with a fixed message when the name does not resolve', async () => {
    const { network } = fakeNetwork({});
    const result = await connect(network, 'unknown.test');
    expect(result.error).not.toBeInstanceOf(AddressRefusedError);
    // The resolver's message names the host: it is not passed on.
    expect(result.error?.message).toBe('Host unreachable');
    expect(network.open).not.toHaveBeenCalled();
  });

  it('fails when the name resolves to nothing', async () => {
    const { network } = fakeNetwork({ 'empty.test': [] });
    expect((await connect(network, 'empty.test')).error?.message).toBe('Host unreachable');
    expect(network.open).not.toHaveBeenCalled();
  });

  it('opens no socket once the page is abandoned during the resolution', async () => {
    const { network } = fakeNetwork({});
    let answer!: (addresses: readonly ResolvedAddress[]) => void;
    network.resolve.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const controller = new AbortController();
    const pending = connect(network, 'page.test', controller.signal);
    await vi.waitFor(() => {
      expect(network.resolve).toHaveBeenCalled();
    });
    controller.abort();
    answer([PUBLIC_V4]);
    const result = await pending;
    expect(result.error).toBeInstanceOf(Error);
    expect(result.socket).toBeNull();
    expect(network.open).not.toHaveBeenCalled();
  });

  it('opens no socket for an address once the page is abandoned', async () => {
    const { network } = fakeNetwork({});
    expect((await connect(network, '93.184.215.14', AbortSignal.abort())).error).toBeInstanceOf(
      Error,
    );
    expect(network.open).not.toHaveBeenCalled();
  });
});

describe('pinnedLookup', () => {
  const addresses = [PUBLIC_V6, PUBLIC_V4];

  it('gives every checked address when all are asked for, whatever the name', () => {
    const callback = vi.fn();
    pinnedLookup(addresses)('other.test', { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, addresses);
  });

  it('gives the first checked address when one is asked for', () => {
    const callback = vi.fn();
    pinnedLookup(addresses)('other.test', {}, callback);
    expect(callback).toHaveBeenCalledWith(null, PUBLIC_V6.address, PUBLIC_V6.family);
  });
});

describe('AddressRefusedError', () => {
  it('says nothing about the address', () => {
    const error = new AddressRefusedError();
    expect(error.message).toBe('Address refused');
    expect(error.name).toBe('AddressRefusedError');
  });
});

describe('createSystemNetwork: resolve', () => {
  let dns: FakeDns | undefined;

  afterEach(async () => {
    await dns?.close();
    dns = undefined;
  });

  async function resolverOn(table: Parameters<typeof startFakeDns>[0]) {
    dns = await startFakeDns(table);
    return createSystemNetwork({ servers: [dns.server] }).resolve;
  }

  it('asks for the IPv4 and IPv6 addresses of a name, IPv4 first', async () => {
    const resolve = await resolverOn({
      'page.test': { A: ['93.184.215.14', '93.184.216.34'], AAAA: ['2606:4700:4700::1111'] },
    });
    expect(await resolve('page.test', SIGNAL)).toEqual([
      PUBLIC_V4,
      { address: '93.184.216.34', family: 4 },
      PUBLIC_V6,
    ]);
    expect(dns?.queries.map(({ type }) => type).sort()).toEqual(['A', 'AAAA']);
  });

  it.each([
    ['IPv4', { A: ['93.184.215.14'] }, [PUBLIC_V4]],
    ['IPv6', { AAAA: ['2606:4700:4700::1111'] }, [PUBLIC_V6]],
  ])('resolves a name with %s addresses only', async (_case, records, expected) => {
    const resolve = await resolverOn({ 'page.test': records });
    expect(await resolve('page.test', SIGNAL)).toEqual(expected);
  });

  it.each([
    ['does not exist', {}],
    ['has no address', { 'page.test': {} }],
  ])('rejects a name that %s', async (_case, table) => {
    const resolve = await resolverOn(table);
    await expect(resolve('page.test', SIGNAL)).rejects.toThrow();
  });

  it('gives up on the abort of the page, without waiting for the server', async () => {
    const resolve = await resolverOn({ 'slow.test': 'hang' });
    const controller = new AbortController();
    const pending = resolve('slow.test', controller.signal);
    await vi.waitFor(() => {
      expect(dns?.queries.length).toBeGreaterThan(0);
    });
    controller.abort();
    await expect(pending).rejects.toThrow();
  });

  it('asks nothing once the page is abandoned', async () => {
    const resolve = await resolverOn({ 'page.test': { A: ['93.184.215.14'] } });
    await expect(resolve('page.test', AbortSignal.abort())).rejects.toThrow();
    expect(dns?.queries).toEqual([]);
  });
});

describe('systemNetwork: open', () => {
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
