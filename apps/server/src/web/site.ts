import { domainToUnicode } from 'node:url';

/** A leading `www.`, dropped only when a name with a dot remains after it. */
const WWW = /^www\.(?=[^.]+\.)/;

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
