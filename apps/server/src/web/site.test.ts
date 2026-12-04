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

  it('accepts any host of the same registrable domain: www. to m. or fr., one sibling to another', () => {
    expect(sameSite('https://www.exemple.test/page', 'm.exemple.test')).toBe(true);
    expect(sameSite('https://www.exemple.fr/page', 'fr.exemple.fr')).toBe(true);
    expect(sameSite('https://m.exemple.test/page', 'www.exemple.test')).toBe(true);
    expect(sameSite('https://fr.exemple.test/page', 'en.exemple.test')).toBe(true);
    expect(sameSite('https://www.exemple.test/page', 'fr.www.exemple.test')).toBe(true);
    expect(sameSite('https://www.bbc.co.uk/', 'm.bbc.co.uk')).toBe(true);
  });

  it('refuses two sites under a public suffix, private ones (hosting services) included', () => {
    // Under github.io or co.uk, each name is a site of its own: two authors, two companies.
    expect(sameSite('https://www.github.io/', 'evil.github.io')).toBe(false);
    expect(sameSite('https://evil.github.io/', 'www.github.io')).toBe(false);
    expect(sameSite('https://alice.github.io/', 'bob.github.io')).toBe(false);
    expect(sameSite('https://github.io/', 'evil.github.io')).toBe(false);
    expect(sameSite('https://www.co.uk/', 'bbc.co.uk')).toBe(false);
    expect(sameSite('https://bbc.co.uk/', 'itv.co.uk')).toBe(false);
  });

  it('refuses another site, or a name that only ends the same', () => {
    expect(sameSite('https://exemple.test/page', 'ailleurs.test')).toBe(false);
    expect(sameSite('https://exemple.test/page', 'faux-exemple.test')).toBe(false);
    expect(sameSite('https://exemple.test/page', 'exemple.test.ailleurs.test')).toBe(false);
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

  describe('a name that mixes scripts (homograph) stays in punycode, as Chrome shows it', () => {
    it.each([
      // A Cyrillic a in front of Latin letters.
      ['https://\u0430pple.com/', 'xn--pple-43d.com'],
      // Cyrillic letters that look Latin, and a Latin l.
      ['https://\u0430\u0440\u0440l\u0435.com/', 'xn--l-7sbq6ba.com'],
      // A Greek alpha.
      ['https://\u03b1pple.com/', 'xn--pple-zld.com'],
      // Latin, then a Cyrillic top-level domain that looks Latin: the whole name is read.
      ['https://apple.\u0441\u043em/', 'apple.xn--m-0tbi'],
      // Cyrillic and Latin in two labels.
      ['https://\u043f\u0440\u0438\u043c\u0435\u0440.com/', 'xn--e1afmkfd.com'],
      // Hangul and katakana do not go together.
      ['https://\ud55c\u30c6.kr/', 'xn--ddk6960c.kr'],
      // A fraction slash that imitates a slash: neither a letter nor a digit.
      ['https://exemple.com\u2044faux.fr/', 'exemple.xn--comfaux-3d7c.fr'],
      // A script the server does not know (Cherokee, some of whose letters look Latin).
      ['https://\u13a0\u13c2\u13b3.example/', 'xn--58d2b3b.example'],
      // Latin letters that are not an ASCII letter with accents: script g, alpha, dotless i,
      // dental click, beta. They look like ASCII letters while staying in Latin.
      ['https://\u0261oogle.com/', 'xn--oogle-qmc.com'],
      ['https://\u0251pple.com/', 'xn--pple-p5b.com'],
      ['https://\u0131.com/', 'xn--cfa.com'],
      ['https://\u01c0.com/', 'xn--fja.com'],
      ['https://\ua7b5.com/', 'xn--968a.com'],
    ])('%s gives %s', (url, site) => {
      expect(readableSite(url)).toBe(site);
    });

    it('drops the leading www. of a name in punycode too', () => {
      expect(readableSite('https://www.\u0430pple.com/')).toBe('xn--pple-43d.com');
    });

    it.each([
      ['https://caf\u00e9.fr/', 'caf\u00e9.fr'],
      // An ASCII letter with accents, or a letter of a European language: sharp s, o with a stroke, l with a stroke.
      ['https://stra\u00dfe.de/', 'stra\u00dfe.de'],
      ['https://sm\u00f8rrebr\u00f8d.dk/', 'sm\u00f8rrebr\u00f8d.dk'],
      ['https://\u0142\u00f3d\u017a.pl/', '\u0142\u00f3d\u017a.pl'],
      // Fully Cyrillic, top-level domain included.
      [
        'https://\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444/',
        '\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444',
      ],
      // Japanese: kanji, hiragana, katakana and Latin go together.
      ['https://\u4f8b\u3048.jp/', '\u4f8b\u3048.jp'],
      ['https://\u30c6\u30b9\u30c8\u30fc.example/', '\u30c6\u30b9\u30c8\u30fc.example'],
      // Korean (hangul and Latin) and Chinese (Han and Latin).
      ['https://\ud55c\uad6d\uc5b4.kr/', '\ud55c\uad6d\uc5b4.kr'],
      ['https://\u4e2d\u6587.com/', '\u4e2d\u6587.com'],
    ])('%s stays in Unicode: one script, or a mix allowed', (url, site) => {
      expect(readableSite(url)).toBe(site);
    });
  });
});
