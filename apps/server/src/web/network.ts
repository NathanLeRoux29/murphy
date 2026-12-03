import { Resolver } from 'node:dns/promises';
import type { LookupFunction } from 'node:net';

import { buildConnector } from 'undici';

import { classifyHost, isPublicAddress, type ResolvedAddress } from './address.js';

/** How long the resolver waits for one answer, and how many times it asks. */
const DNS_TIMEOUT_MS = 2_000;
const DNS_TRIES = 2;

/** Every address of a name; rejects once the signal aborts. */
type Resolve = (hostname: string, signal: AbortSignal) => Promise<readonly ResolvedAddress[]>;

/**
 * Opens the connection to one of these addresses, already checked: the options keep the
 * name of the host, for TLS (SNI and certificate).
 */
type Open = (
  addresses: readonly ResolvedAddress[],
  options: buildConnector.Options,
  callback: buildConnector.Callback,
) => void;

/**
 * Where the guarded connector resolves names and opens sockets. Only the tests replace it,
 * from code: no setting reaches it. It never decides what may be reached: `guardedConnector`
 * checks the addresses whatever network it is given.
 */
export interface Network {
  resolve: Resolve;
  open: Open;
}

/** The host is a local name or an address other than public. Says nothing about which one. */
export class AddressRefusedError extends Error {
  constructor() {
    super('Address refused');
    this.name = 'AddressRefusedError';
  }
}

/**
 * A `lookup` that resolves nothing: it gives back the addresses already checked, all of them
 * when Node asks for all (Happy Eyeballs), so the socket can only reach one of them.
 */
export function pinnedLookup(addresses: readonly ResolvedAddress[]): LookupFunction {
  return (_hostname, options, callback) => {
    const [first] = addresses;
    if (options.all === true) callback(null, [...addresses]);
    else if (first !== undefined) callback(null, first.address, first.family);
  };
}

/**
 * The real network. Names are asked to the DNS servers of the system (or `servers`, for the
 * tests), IPv4 and IPv6 together, by a resolver the page's signal cancels: `dns.lookup` could
 * not be, and would hold a thread of libuv after the deadline. It reads no hosts file, which
 * only matters for local names, refused anyway.
 */
export function createSystemNetwork(options: { servers?: readonly string[] } = {}): Network {
  return {
    async resolve(hostname, signal) {
      signal.throwIfAborted();
      const resolver = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: DNS_TRIES });
      if (options.servers !== undefined) resolver.setServers(options.servers);
      const cancel = (): void => {
        resolver.cancel();
      };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        const [v4, v6] = await Promise.allSettled([
          resolver.resolve4(hostname),
          resolver.resolve6(hostname),
        ]);
        // IPv4 first: a home connection, or a container, often has no IPv6 route.
        const addresses = [
          ...(v4.status === 'fulfilled' ? v4.value.map((address) => ({ address, family: 4 })) : []),
          ...(v6.status === 'fulfilled' ? v6.value.map((address) => ({ address, family: 6 })) : []),
        ];
        if (addresses.length === 0) throw new Error('No address');
        return addresses;
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    },
    // A connector per connection, for its pinned lookup: no second resolution after the check.
    open(addresses, connectOptions, callback) {
      buildConnector({ lookup: pinnedLookup(addresses) })(connectOptions, callback);
    },
  };
}

export const systemNetwork = createSystemNetwork();

/**
 * The addresses the host may be reached at, all public. A name with an address other than
 * public is refused like a local name: a refusal of the reader, not a breakdown of the site.
 * The tools give the model the same message for a refusal and for a name that does not resolve:
 * it still cannot tell `nas.lan`, which exists, from `box.lan`, which does not.
 */
async function checkedAddresses(
  hostname: string,
  network: Network,
  signal: AbortSignal,
): Promise<readonly ResolvedAddress[]> {
  const host = classifyHost(hostname);
  if (host.kind === 'refused') throw new AddressRefusedError();
  if (host.kind === 'address') return [host.address];
  const addresses = await network.resolve(host.name, signal);
  // Every address, not just the first: the socket may try any of them.
  if (addresses.length === 0) throw new Error('No address');
  if (!addresses.every(({ address }) => isPublicAddress(address))) {
    throw new AddressRefusedError();
  }
  return addresses;
}

/**
 * The undici connector of the page reader: before every connection, the host is resolved once
 * and each of its addresses checked; the socket then goes to those addresses only. The URL, the
 * `Host` header and the TLS name keep the host's name. Once the page's signal aborts, no socket
 * is opened.
 */
export function guardedConnector(network: Network, signal: AbortSignal): buildConnector.connector {
  return (options, callback) => {
    checkedAddresses(options.hostname, network, signal).then(
      (addresses) => {
        if (signal.aborted) callback(new Error('Page abandoned'), null);
        else network.open(addresses, options, callback);
      },
      (error: unknown) => {
        // A resolver error names the host: only a fixed message goes on.
        callback(
          error instanceof AddressRefusedError ? error : new Error('Host unreachable'),
          null,
        );
      },
    );
  };
}
