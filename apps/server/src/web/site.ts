import { isIP } from 'node:net';
import { domainToUnicode } from 'node:url';

/** A leading `www.`, dropped only when a name with a dot remains after it. */
const WWW = /^www\.(?=[^.]+\.)/;

/** Whether `name` is `parent` with labels in front, and `parent` a name with a dot. */
function isSubdomain(name: string, parent: string): boolean {
  return parent.includes('.') && name.endsWith(`.${parent}`);
}

/** Whether a host name, as the URL parser writes them (IPv6 in brackets), is an IP address. */
function isIpHost(host: string): boolean {
  return isIP(host.replace(/^\[|\]$/g, '')) !== 0;
}

/**
 * Whether a page read at `host` (the reader's `Page.site`, as the URL parser writes host names)
 * belongs to the site of `url`, the address asked for: the same host, a leading `www.` aside, or a
 * subdomain of it, or the host it is a subdomain of (`exemple.fr` and `fr.exemple.fr`, `m.` or
 * `amp.`). Subdomains are compared on the hosts as they are: without its `www.`, a host may be a
 * public suffix (`www.github.io`), whose subdomains are other sites. Two sibling subdomains are two
 * sites too: on a hosting service, `alice.` and `bob.` are two authors. The site of `url` vouches
 * for where it redirects within its own domain, nothing more. IP addresses are compared exactly.
 */
export function sameSite(url: string, host: string): boolean {
  const asked = URL.parse(url)?.hostname ?? '';
  if (asked === '' || host === '') return false;
  if (asked === host) return true;
  if (isIpHost(asked) || isIpHost(host)) return false;
  return (
    asked.replace(WWW, '') === host.replace(WWW, '') ||
    isSubdomain(host, asked) ||
    isSubdomain(asked, host)
  );
}

/**
 * The site of an address as the owner reads it, in the bubbles and the sources: the host name in
 * Unicode (never punycode), without brackets for IPv6 and without a leading `www.`. Display only:
 * an address is always compared and opened from its URL, never from this. Empty for a text that
 * is not an address.
 */
export function readableSite(url: string): string {
  const hostname = URL.parse(url)?.hostname ?? '';
  if (hostname.startsWith('[')) return hostname.slice(1, -1);
  // A hostname the URL parser produced is already lowercased and valid: this never fails on it.
  return (domainToUnicode(hostname) || hostname).replace(WWW, '');
}
