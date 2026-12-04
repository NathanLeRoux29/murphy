import { describe, expect, it } from 'vitest';

import { addressesIn } from './addressesInText.js';

describe('addressesIn', () => {
  it('finds every http and https address of a text, in order', () => {
    expect(
      addressesIn('Lis https://exemple.test/page puis http://autre.exemple.test/a?b=1#c stp'),
    ).toEqual(['https://exemple.test/page', 'http://autre.exemple.test/a?b=1#c']);
  });

  it('finds an address in capitals, and one alone', () => {
    expect(addressesIn('HTTPS://EXEMPLE.TEST/Page')).toEqual(['HTTPS://EXEMPLE.TEST/Page']);
  });

  it('leaves out the punctuation that follows an address', () => {
    expect(addressesIn('Va sur https://x.exemple.test/page.')).toEqual([
      'https://x.exemple.test/page',
    ]);
    expect(addressesIn('https://x.exemple.test/a, https://x.exemple.test/b; fini')).toEqual([
      'https://x.exemple.test/a',
      'https://x.exemple.test/b',
    ]);
    expect(addressesIn('Et https://x.exemple.test/page?! Ou https://x.exemple.test/c...')).toEqual([
      'https://x.exemple.test/page',
      'https://x.exemple.test/c',
    ]);
    expect(
      addressesIn("C'est https://x.exemple.test/d\u2026 ou https://x.exemple.test/e :"),
    ).toEqual(['https://x.exemple.test/d', 'https://x.exemple.test/e']);
  });

  it('keeps the punctuation inside an address', () => {
    expect(addressesIn('https://x.exemple.test/a.b/c,d?e=f;g')).toEqual([
      'https://x.exemple.test/a.b/c,d?e=f;g',
    ]);
  });

  it('leaves out a closing bracket the address does not open, and keeps one it opens', () => {
    expect(addressesIn('(voir https://x.exemple.test/page)')).toEqual([
      'https://x.exemple.test/page',
    ]);
    expect(addressesIn('[https://x.exemple.test/page].')).toEqual(['https://x.exemple.test/page']);
    expect(addressesIn('https://wiki.exemple.test/Crêpe_(cuisine).')).toEqual([
      'https://wiki.exemple.test/Crêpe_(cuisine)',
    ]);
    expect(addressesIn('(https://wiki.exemple.test/Crêpe_(cuisine))')).toEqual([
      'https://wiki.exemple.test/Crêpe_(cuisine)',
    ]);
  });

  it('stops at a space, a quote, an angle bracket or a French quotation mark', () => {
    expect(
      addressesIn(
        '\u00AB https://x.exemple.test/a \u00BB "https://x.exemple.test/b" <https://x.exemple.test/c>',
      ),
    ).toEqual(['https://x.exemple.test/a', 'https://x.exemple.test/b', 'https://x.exemple.test/c']);
    expect(addressesIn('\u00ABhttps://x.exemple.test/d\u00BB')).toEqual([
      'https://x.exemple.test/d',
    ]);
  });

  it('stops at an invisible character', () => {
    expect(addressesIn('https://x.exemple.test/a\u200Bsuite')).toEqual([
      'https://x.exemple.test/a',
    ]);
  });

  it('keeps an apostrophe inside an address, and leaves out one that follows it', () => {
    expect(addressesIn("Lis https://wiki.exemple.test/Côte_d'Ivoire stp")).toEqual([
      "https://wiki.exemple.test/Côte_d'Ivoire",
    ]);
    expect(addressesIn("'https://x.exemple.test/a' et https://x.exemple.test/b\u2019.")).toEqual([
      'https://x.exemple.test/a',
      'https://x.exemple.test/b',
    ]);
  });

  it('tells apart two quoted addresses glued by a comma or a semicolon', () => {
    expect(addressesIn("'https://x.exemple.test/a','https://x.exemple.test/b'")).toEqual([
      'https://x.exemple.test/a',
      'https://x.exemple.test/b',
    ]);
    expect(
      addressesIn('\u2018https://x.exemple.test/a\u2019,\u2018https://x.exemple.test/b\u2019'),
    ).toEqual(['https://x.exemple.test/a', 'https://x.exemple.test/b']);
    expect(addressesIn("'https://x.exemple.test/a';'http://x.exemple.test/b'.")).toEqual([
      'https://x.exemple.test/a',
      'http://x.exemple.test/b',
    ]);
    expect(
      addressesIn("'https://wiki.exemple.test/Côte_d'Ivoire','https://x.exemple.test/b'"),
    ).toEqual(["https://wiki.exemple.test/Côte_d'Ivoire", 'https://x.exemple.test/b']);
  });

  it('tells apart two quoted addresses glued by a comma, their scheme in capitals', () => {
    expect(addressesIn("'HTTPS://x.exemple.test/a','Http://x.exemple.test/b'")).toEqual([
      'HTTPS://x.exemple.test/a',
      'Http://x.exemple.test/b',
    ]);
  });

  it('keeps an address written inside another one whole', () => {
    expect(addressesIn('https://x.exemple.test/?suite=https://y.exemple.test/b')).toEqual([
      'https://x.exemple.test/?suite=https://y.exemple.test/b',
    ]);
  });

  it('finds no address with credentials: it would show one site and lead to another', () => {
    // Built in two parts: written whole, the scanner of secrets would take it for a real one.
    const withPassword = ['https://moi', 'secret@x.exemple.test/'].join(':');
    expect(addressesIn(`${withPassword} et https://moi@x.exemple.test/`)).toEqual([]);
  });

  it('trims the punctuation in a time that grows with the text, not with its square', () => {
    const closers = ')'.repeat(200_000);
    const started = performance.now();
    expect(addressesIn(`https://x.exemple.test/${closers}`)).toEqual(['https://x.exemple.test/']);
    expect(addressesIn(`https://x.exemple.test/${'.'.repeat(200_000)}`)).toEqual([
      'https://x.exemple.test/',
    ]);
    // About 25 ms on a laptop, 40 ms with coverage, up to 350 ms on a busy CI with coverage.
    // Quadratic, it took seconds for a tenth of this, so minutes for this: 5 s still tells them
    // apart.
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('finds no address without its scheme, nor one without a host', () => {
    expect(addressesIn('exemple.test/page, www.exemple.test, ftp://exemple.test/')).toEqual([]);
    expect(addressesIn('https:// et http://.')).toEqual([]);
    expect(addressesIn('')).toEqual([]);
  });
});
