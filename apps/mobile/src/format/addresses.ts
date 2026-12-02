import ipaddr from 'ipaddr.js';

/**
 * Whether a link leads to a public web site. A source that Murphy cited without reading it never
 * went through the server's check of addresses, and a link in a reply was written by a model:
 * either may lead to the phone itself or to the home network (`http://192.168.1.1`,
 * `http://[::1]`, `http://box.local`). The phone does not resolve a name here: only the names and
 * IP addresses that are local by themselves are found.
 *
 * The host is read by the URL parser, as the browser will read it: in the app, Expo's WHATWG
 * `URL` (installed over React Native's), which turns `127.1`, `2130706433`, `0x7f.0.0.1`,
 * `%31%32%37.0.0.1` or full-width digits into `127.0.0.1`.
 */

/** Characters nothing shows (soft hyphen, zero-width space…): dropped before the address is read. */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/gu;
/** The dots that may end a host name: `localhost..` is `localhost`. */
const TRAILING_DOTS = /\.+$/;

/** Global unicast IPv6 (RFC 4291): anything outside, IPv4 inside IPv6 included, is not public. */
const GLOBAL_UNICAST_V6 = ipaddr.parseCIDR('2000::/3');

/** Names that never lead to a public site: the device itself, the home network. */
const LOCAL_SUFFIXES = [
  'localhost',
  'local',
  'lan',
  'home',
  'home.arpa',
  'internal',
  'intranet',
  'localdomain',
];

/** A web address (`http`, `https`) read by the URL parser, invisible characters dropped. */
function parseWebUrl(url: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(url.replace(INVISIBLE, ''));
  } catch {
    return null;
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
}

/**
 * A web address (`http`, `https`) as the URL parser writes it, `null` otherwise: the value to
 * check and to open, so that the browser never reads another host than the one checked
 * (`https://exemple.fr\@127.0.0.1/` becomes `https://exemple.fr/@127.0.0.1/`).
 */
export function webHref(url: string): string | null {
  return parseWebUrl(url)?.href ?? null;
}

/** The host of a web address (`http`, `https`) as the URL parser reads it, `null` otherwise. */
function webHostOf(url: string): string | null {
  return parseWebUrl(url)?.hostname.replace(TRAILING_DOTS, '') ?? null;
}

/**
 * Whether an IP address is an ordinary public one, as the server's page reader requires it:
 * `ipaddr.js` knows the private, loopback, link local, shared (Tailscale), multicast, reserved
 * and documentation ranges; IPv6 must also be global unicast, which leaves out IPv4 hidden in it.
 */
function isPublicIp(address: ipaddr.IPv4 | ipaddr.IPv6): boolean {
  if (address.range() !== 'unicast') return false;
  return address.kind() === 'ipv4' || address.match(GLOBAL_UNICAST_V6);
}

function isPublicName(host: string): boolean {
  // A name of one label (`http://box/`) is found on the home network.
  if (!host.includes('.')) return false;
  return !LOCAL_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/**
 * Whether a web address (`http`, `https`) leads to a public site, as far as the phone can tell
 * without resolving its name. `false` for an address it cannot read.
 */
export function isPublicWebAddress(url: string): boolean {
  const host = webHostOf(url);
  if (host === null || host === '') return false;
  if (host.startsWith('[')) {
    const address = host.slice(1, -1);
    return ipaddr.IPv6.isValid(address) && isPublicIp(ipaddr.IPv6.parse(address));
  }
  // The URL parser writes every IPv4 address in four decimal parts.
  if (ipaddr.IPv4.isValidFourPartDecimal(host)) return isPublicIp(ipaddr.IPv4.parse(host));
  return isPublicName(host);
}
