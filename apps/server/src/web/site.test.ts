import { describe, expect, it } from 'vitest';

import { readableSite } from './site.js';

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
