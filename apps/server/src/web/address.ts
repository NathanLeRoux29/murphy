import { isIP } from 'node:net';

import ipaddr from 'ipaddr.js';

export interface ResolvedAddress {
  address: string;
  /** 4 or 6. */
  family: number;
}

/**
 * What a host is: a public address, checked as is; a name, whose addresses are checked once
 * resolved; or refused outright (a local name, an address other than public).
 */
type HostClass =
  | { kind: 'address'; address: ResolvedAddress }
  | { kind: 'name'; name: string }
  | { kind: 'refused' };

const REFUSED: HostClass = { kind: 'refused' };

/** Global unicast IPv6 (RFC 4291): anything outside, IPv4 inside IPv6 included, never passes. */
const GLOBAL_UNICAST_V6 = ipaddr.parseCIDR('2000::/3');

/** The only ports a page may be read from. */
const ALLOWED_PORTS = new Set(['', '80', '443']);

/**
 * Whether the server may connect to this address: an allowlist, only an ordinary public
 * unicast address passes. `ipaddr.js` knows the special-purpose ranges of the IANA registries
 * (private, loopback, link local, shared address space, multicast, reserved, documentation…).
 * IPv6 must also be global unicast (`2000::/3`): this refuses every IPv4 address hidden in IPv6
 * (mapped, compatible, NAT64), which `range()` alone lets through in some forms.
 * The address must be in canonical form, as the URL parser and the resolver give it.
 */
export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 0) return false;
  const parsed = ipaddr.parse(address);
  if (parsed.range() !== 'unicast') return false;
  return version === 4 || (parsed as ipaddr.IPv6).match(GLOBAL_UNICAST_V6);
}

/** `localhost` and its subdomains (RFC 6761), refused without being resolved. */
export function isLocalName(name: string): boolean {
  const host = name.toLowerCase().replace(/\.$/, '');
  return host === 'localhost' || host.endsWith('.localhost');
}

/**
 * The one place that tells what a host is, for the URL check and the connector alike. An IPv6
 * host may keep the brackets of a URL. Node never resolves an address: it is checked here, as is.
 */
export function classifyHost(hostname: string): HostClass {
  const host = hostname.startsWith('[') ? hostname.slice(1, -1) : hostname;
  const family = isIP(host);
  if (family !== 0) {
    return isPublicAddress(host)
      ? { kind: 'address', address: { address: host, family } }
      : REFUSED;
  }
  return isLocalName(host) ? REFUSED : { kind: 'name', name: host };
}

/**
 * The address, if a page may be read from it: `http` or `https`, no credentials, port 80 or
 * 443, and a host that is neither a local name nor an address other than public. A host that
 * is a name is only resolved, and checked, when connecting. The URL parser has already turned
 * the odd IPv4 forms (`0x7f.1`, `2130706433`, `127.1`…) into the canonical one.
 */
export function checkUrl(input: string | URL): URL | null {
  const url = URL.parse(input);
  if (url === null) return null;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (!ALLOWED_PORTS.has(url.port)) return null;
  return classifyHost(url.hostname).kind === 'refused' ? null : url;
}

/** Where a redirect may lead: an address `checkUrl` accepts, never from https down to http. */
export function checkRedirect(from: URL, to: URL): URL | null {
  if (from.protocol === 'https:' && to.protocol !== 'https:') return null;
  return checkUrl(to);
}
