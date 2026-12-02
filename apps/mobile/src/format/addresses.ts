import { openableUrl } from './links';

/**
 * Whether a source leads to a public web site. A source that Murphy cited without reading it
 * never went through the server's check of addresses: it may lead to the phone itself or to the
 * home network (`http://192.168.1.1`, `http://[::1]`, `http://box.local`). The phone cannot
 * resolve a name here: only the names and IP addresses that are local by themselves are found,
 * read as a browser reads them (`127.1`, `2130706433` or `0x7f.0.0.1` are 127.0.0.1).
 */

/** The authority of a web address: up to the path, the query, the anchor, or a backslash. */
const AUTHORITY = /^https?:\/\/([^/?#\\]*)/i;
/** A port after the host. */
const PORT = /:\d*$/;
/** Full stops a browser reads as dots in a host name. */
const IDEOGRAPHIC_STOPS = /[\u3002\uff0e\uff61]/g;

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

/** The host of a web address as a browser reads it, `null` when it cannot be read. */
function hostOf(url: string): string | null {
  const authority = AUTHORITY.exec(url.trim())?.[1];
  if (authority === undefined) return null;
  const host = authority.slice(authority.lastIndexOf('@') + 1);
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end === -1 ? null : host.slice(0, end + 1).toLowerCase();
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(host.replace(PORT, ''));
  } catch {
    return null;
  }
  return decoded.normalize('NFKC').replace(IDEOGRAPHIC_STOPS, '.').toLowerCase().replace(/\.$/, '');
}

/** One part of an IPv4 address as a browser reads it: decimal, octal (`0177`) or hex (`0x7f`). */
function ipv4Part(part: string): number | null {
  if (/^0x[0-9a-f]*$/.test(part)) return part.length === 2 ? 0 : parseInt(part.slice(2), 16);
  if (/^0[0-7]+$/.test(part)) return parseInt(part, 8);
  if (/^(?:0|[1-9]\d*)$/.test(part)) return Number(part);
  return null;
}

/** An IPv4 address as a number, from one to four parts (`127.1`); `null` if it is none. */
function parseIpv4(host: string): number | null {
  const parts = host.split('.');
  if (parts.length > 4) return null;
  const values = parts.map(ipv4Part);
  let address = 0;
  for (const [index, value] of values.entries()) {
    if (value === null) return null;
    const last = index === values.length - 1;
    // The last part fills the bytes left: `127.1` is 127.0.0.1.
    const limit = last ? 256 ** (5 - values.length) : 256;
    if (value >= limit) return null;
    address = last ? address * limit + value : address * 256 + value;
  }
  return address;
}

/** Whether a host is to be read as an IPv4 address: its last part is a number, as for a browser. */
function endsInNumber(host: string): boolean {
  const last = host.split('.').at(-1) ?? '';
  return /^\d+$/.test(last) || /^0x[0-9a-f]*$/.test(last);
}

function ipv4(a: number, b: number, c: number, d: number): number {
  return ((a * 256 + b) * 256 + c) * 256 + d;
}

/** The IPv4 ranges that are not public: [first address, prefix length]. */
const PRIVATE_IPV4: readonly (readonly [number, number])[] = [
  [ipv4(0, 0, 0, 0), 8],
  [ipv4(10, 0, 0, 0), 8],
  // Shared address space, used by Tailscale.
  [ipv4(100, 64, 0, 0), 10],
  [ipv4(127, 0, 0, 0), 8],
  [ipv4(169, 254, 0, 0), 16],
  [ipv4(172, 16, 0, 0), 12],
  [ipv4(192, 0, 0, 0), 24],
  [ipv4(192, 0, 2, 0), 24],
  [ipv4(192, 88, 99, 0), 24],
  [ipv4(192, 168, 0, 0), 16],
  [ipv4(198, 18, 0, 0), 15],
  [ipv4(198, 51, 100, 0), 24],
  [ipv4(203, 0, 113, 0), 24],
  // Multicast, reserved, broadcast.
  [ipv4(224, 0, 0, 0), 3],
];

function isPublicIpv4(address: number): boolean {
  return PRIVATE_IPV4.every(([first, prefix]) => {
    const size = 2 ** (32 - prefix);
    return address < first || address >= first + size;
  });
}

/** An IPv4 address written as in IPv6 (`::ffff:192.168.1.1`), four decimal parts only. */
const EMBEDDED_IPV4 = /(?:^|:)((?:\d{1,3}\.){3}\d{1,3})$/;
const HEXTET = /^[0-9a-f]{1,4}$/;

function hextets(text: string): number[] | null {
  if (text === '') return [];
  const parts = text.split(':');
  return parts.every((part) => HEXTET.test(part)) ? parts.map((part) => parseInt(part, 16)) : null;
}

/** The eight 16-bit groups of an IPv6 address, written without brackets; `null` if it is none. */
function parseIpv6(text: string): number[] | null {
  let body = text;
  const embedded = EMBEDDED_IPV4.exec(body)?.[1];
  if (embedded !== undefined) {
    const bytes = embedded.split('.').map(Number);
    if (bytes.some((byte) => byte > 255)) return null;
    const [a = 0, b = 0, c = 0, d = 0] = bytes;
    const high = (a * 256 + b).toString(16);
    const low = (c * 256 + d).toString(16);
    body = `${body.slice(0, body.length - embedded.length)}${high}:${low}`;
  }
  const halves = body.split('::');
  if (halves.length > 2) return null;
  const head = hextets(halves[0] ?? '');
  const tail = halves.length === 2 ? hextets(halves[1] ?? '') : [];
  if (head === null || tail === null) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...Array<number>(missing).fill(0), ...tail];
}

/**
 * Whether an IPv6 address is public: in the global unicast range (`2000::/3`), outside the
 * documentation range, Teredo and 6to4, which may hide an IPv4 address.
 */
function isPublicIpv6(groups: readonly number[]): boolean {
  const [first = 0, second = 0] = groups;
  if (first < 0x2000 || first > 0x3fff) return false;
  if (first === 0x2002) return false;
  return !(first === 0x2001 && (second === 0x0db8 || second < 0x0200));
}

function isPublicName(host: string): boolean {
  // A name of one label (`http://box/`) is found on the home network.
  if (!host.includes('.')) return false;
  return !LOCAL_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/**
 * Whether a web address (`http`, `https`) leads to a public site, as far as the phone can tell
 * without resolving its name. `false` for an address it cannot read: the app warns before it
 * opens such an address.
 */
export function isPublicWebAddress(url: string): boolean {
  const openable = openableUrl(url);
  if (openable === null || !/^https?:/.test(openable)) return false;
  const host = hostOf(openable);
  if (host === null || host === '') return false;
  if (host.startsWith('[')) {
    // A zone (`%25wlan0`) is only for local addresses: the parse refuses it.
    const groups = parseIpv6(host.slice(1, -1));
    return groups !== null && isPublicIpv6(groups);
  }
  if (endsInNumber(host)) {
    const address = parseIpv4(host);
    return address !== null && isPublicIpv4(address);
  }
  return isPublicName(host);
}
