import { describe, expect, it } from 'vitest';

import { readableSite, sameSite } from './site.js';

describe('sameSite', () => {
  it('accepts the same host, whatever a leading www.', () => {
    expect(sameSite('https://exemple.test/page', 'exemple.test')).toBe(true);
    expect(sameSite('https://www.exemple.test/page', 'exemple.test')).toBe(true);
    expect(sameSite('https://exemple.test/page', 'www.exemple.test')).toBe(true);
    expect(sameSite('https://EXEMPLE.test/page', 'exemple.test')).toBe(true);
  });

  it('accepts a subdomain of the host, and the host of a subdomain: language, mobile, AMP', () => {
    expect(sameSite('https://exemple.test/page', 'fr.exemple.test')).toBe(true);
    expect(sameSite('https://exemple.test/page', 'm.exemple.test')).toBe(true);
    expect(sameSite('https://amp.exemple.test/page', 'exemple.test')).toBe(true);
  });

  it('takes www. as the same site only, never as the parent of other subdomains', () => {
    // Without its www., the host would be a public suffix: its subdomains are other sites.
    expect(sameSite('https://www.github.io/', 'evil.github.io')).toBe(false);
    expect(sameSite('https://www.co.uk/', 'bbc.co.uk')).toBe(false);
    expect(sameSite('https://evil.github.io/', 'www.github.io')).toBe(false);
    expect(sameSite('https://www.exemple.test/page', 'm.exemple.test')).toBe(false);
    expect(sameSite('https://m.exemple.test/page', 'www.exemple.test')).toBe(false);
    expect(sameSite('https://www.exemple.test/page', 'fr.www.exemple.test')).toBe(true);
  });

  it('refuses another site, a sibling subdomain, or a name that only ends the same', () => {
    expect(sameSite('https://exemple.test/page', 'ailleurs.test')).toBe(false);
    expect(sameSite('https://fr.exemple.test/page', 'en.exemple.test')).toBe(false);
    // Two blogs of one hosting service: two authors.
    expect(sameSite('https://alice.hebergeur.test/', 'bob.hebergeur.test')).toBe(false);
    expect(sameSite('https://exemple.test/page', 'faux-exemple.test')).toBe(false);
  });

  it('never accepts a name without a dot as the parent: a top-level domain is no site', () => {
    expect(sameSite('https://exemple.test/page', 'test')).toBe(false);
    expect(sameSite('https://test/page', 'exemple.test')).toBe(false);
  });

  it('compares IP addresses exactly', () => {
    expect(sameSite('http://192.0.2.1/page', '192.0.2.1')).toBe(true);
    expect(sameSite('http://198.51.100.2/page', '100.2')).toBe(false);
    expect(sameSite('http://[2001:db8::1]/page', '[2001:db8::1]')).toBe(true);
    expect(sameSite('http://[2001:db8::1]/page', '[2001:db8::2]')).toBe(false);
  });

  it('refuses everything for something that is not an address', () => {
    expect(sameSite('pas une adresse', 'exemple.test')).toBe(false);
    expect(sameSite('https://exemple.test/', '')).toBe(false);
  });
});

describe('readableSite', () => {
  it('gives the host name of the address', () => {
    expect(readableSite('https://exemple.test/page?q=1#haut')).toBe('exemple.test');
  });

  it('writes an internationalized name in Unicode, not in punycode', () => {
    expect(readableSite('https://xn--crpes-isa.exemple.test/')).toBe('crêpes.exemple.test');
  });

  it('drops a leading www., but keeps a name that would be left without a dot', () => {
    expect(readableSite('https://www.exemple.test/')).toBe('exemple.test');
    expect(readableSite('https://WWW.Exemple.test/')).toBe('exemple.test');
    expect(readableSite('https://www.test/')).toBe('www.test');
  });

  it('writes an IPv6 address without its brackets, an IPv4 address as is', () => {
    expect(readableSite('http://[2001:db8::1]/')).toBe('2001:db8::1');
    expect(readableSite('http://192.0.2.1:8080/')).toBe('192.0.2.1');
  });

  it('gives an empty text for something that is not an address', () => {
    expect(readableSite('pas une adresse')).toBe('');
  });
});
