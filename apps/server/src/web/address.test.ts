import { describe, expect, it } from 'vitest';

import { checkUrl, isLocalName, isPublicAddress } from './address.js';

/** A URL with credentials, built so that none appears in the source (secretlint). */
function withCredentials(url: string, username: string, password: string): string {
  const parsed = new URL(url);
  parsed.username = username;
  parsed.password = password;
  return parsed.href;
}

describe('isPublicAddress', () => {
  it.each([
    '93.184.215.14',
    '1.1.1.1',
    '8.8.4.4',
    '2606:4700:4700::1111',
    '2a00:1450:4007:80a::200e',
  ])('lets the public unicast address %s pass', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    // This network, unspecified, loopback.
    '0.0.0.0',
    '0.1.2.3',
    '127.0.0.1',
    '127.255.255.254',
    // Private networks, shared address space (Tailscale), link local (cloud metadata).
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '100.64.0.1',
    '100.127.255.254',
    '169.254.169.254',
    // Multicast, broadcast, reserved, documentation, benchmarking.
    '224.0.0.1',
    '239.255.255.250',
    '255.255.255.255',
    '240.0.0.1',
    '192.0.0.8',
    '192.0.2.1',
    '198.51.100.1',
    '203.0.113.1',
    '198.18.0.1',
    '198.19.255.255',
    '192.88.99.1',
  ])('refuses the IPv4 address %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    '::',
    '::1',
    // IPv4 inside IPv6: mapped, translated, compatible, NAT64, 6to4, Teredo, even for a public IPv4.
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    '::ffff:93.184.215.14',
    '::ffff:0:7f00:1',
    '::7f00:1',
    '::93.184.215.14',
    '64:ff9b::7f00:1',
    '64:ff9b::5db8:d70e',
    '64:ff9b:1::1',
    '2002:7f00:1::1',
    '2002:5db8:d70e::1',
    '2001::1',
    '2001:0:5db8:d70e::1',
    // Documentation, benchmarking, ORCHID, reserved.
    '2001:db8::1',
    '2001:2::1',
    '2001:10::1',
    '3fff::1',
    // Site local, unique local, link local, multicast, discard, segment routing.
    'fec0::1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
    '100::1',
    '5f00::1',
  ])('refuses the IPv6 address %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(['example.com', '', '127.1', '0x7f.1', '[::1]', '::1%eth0'])(
    'refuses %j, which is not an address in canonical form',
    (address) => {
      expect(isPublicAddress(address)).toBe(false);
    },
  );
});

describe('isLocalName', () => {
  it.each([
    'localhost',
    'localhost.',
    'LOCALHOST',
    'LocalHost.',
    'app.localhost',
    'a.b.localhost.',
  ])('recognizes %s', (name) => {
    expect(isLocalName(name)).toBe(true);
  });

  it.each(['example.com', 'localhost.example.com', 'mylocalhost', 'example.com.'])(
    'lets %s pass',
    (name) => {
      expect(isLocalName(name)).toBe(false);
    },
  );
});

describe('checkUrl', () => {
  it.each([
    'http://example.com/',
    'https://example.com/page?q=1#part',
    'http://example.com:80/',
    'https://example.com:443/',
    'http://example.com:443/',
    'https://example.com:80/',
    'HTTPS://EXAMPLE.COM/',
    'http://example.com./',
    'http://93.184.215.14/',
    'https://[2606:4700:4700::1111]/',
  ])('accepts %s', (url) => {
    expect(checkUrl(url)?.href).toBe(new URL(url).href);
  });

  it('accepts a URL object', () => {
    const url = new URL('https://example.com/');
    expect(checkUrl(url)?.href).toBe('https://example.com/');
  });

  it.each([
    'ftp://example.com/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,hello',
    'ws://example.com/',
    'blob:https://example.com/x',
    'example.com',
    'not a url',
    '',
  ])('refuses %j: not an http or https address', (url) => {
    expect(checkUrl(url)).toBeNull();
  });

  it.each([
    'http://user@example.com/',
    withCredentials('http://example.com/', 'user', 'pass'),
    withCredentials('http://example.com/', '', 'pass'),
  ])('refuses %s: credentials', (url) => {
    expect(checkUrl(url)).toBeNull();
  });

  it.each([
    'http://example.com:8080/',
    'https://example.com:8443/',
    'http://example.com:22/',
    'http://example.com:0/',
    'http://example.com:65535/',
  ])('refuses %s: port other than 80 and 443', (url) => {
    expect(checkUrl(url)).toBeNull();
  });

  it.each([
    'http://0/',
    'http://0177.0.0.1/',
    'http://0x7f.1/',
    'http://2130706433/',
    'http://127.1/',
    'http://127.0.0.1/',
    'http://[::ffff:7f00:1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::]/',
    'http://[::1]/',
    'http://[fe80::1]/',
    'http://192.168.1.1/',
    'http://10.0.0.1/',
    'http://100.100.100.100/',
    'http://169.254.169.254/latest/meta-data/',
    'http://localhost./',
    'http://localhost/',
    'http://LOCALHOST:80/',
    'http://murphy.localhost/',
  ])('refuses %s: a local host', (url) => {
    expect(checkUrl(url)).toBeNull();
  });
});
