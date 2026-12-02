import { lookup } from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';

import { buildConnector } from 'undici';

import { bareHost, isLocalName, isPublicAddress } from './address.js';

export interface ResolvedAddress {
  address: string;
  /** 4 or 6. */
  family: number;
}

/** Every address of a name. */
type Resolve = (hostname: string) => Promise<readonly ResolvedAddress[]>;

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

/** The host or one of its addresses is not public. Says nothing about which one. */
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

export const systemNetwork: Network = {
  resolve: (hostname) => lookup(hostname, { all: true }),
  // A connector per connection, for its pinned lookup: no second resolution after the check.
  open: (addresses, options, callback) => {
    buildConnector({ lookup: pinnedLookup(addresses) })(options, callback);
  },
};

/** The addresses the host may be reached at, all public; rejects otherwise. */
async function checkedAddresses(
  hostname: string,
  resolve: Resolve,
): Promise<readonly ResolvedAddress[]> {
  const host = bareHost(hostname);
  const family = isIP(host);
  if (family !== 0) {
    // Node never calls `lookup` for an address: it is checked here, as is.
    if (!isPublicAddress(host)) throw new AddressRefusedError();
    return [{ address: host, family }];
  }
  if (isLocalName(host)) throw new AddressRefusedError();
  const addresses = await resolve(host);
  if (addresses.length === 0) throw new Error('No address');
  // Every address, not just the first: the socket may try any of them.
  if (!addresses.every(({ address }) => isPublicAddress(address))) {
    throw new AddressRefusedError();
  }
  return addresses;
}

/**
 * The undici connector of the page reader: before every connection, the host is resolved once
 * and each of its addresses checked; the socket then goes to those addresses only. The URL, the
 * `Host` header and the TLS name keep the host's name.
 */
export function guardedConnector(network: Network): buildConnector.connector {
  return (options, callback) => {
    checkedAddresses(options.hostname, network.resolve).then(
      (addresses) => {
        network.open(addresses, options, callback);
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
