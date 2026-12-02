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

  it('finds no address without its scheme, nor one without a host', () => {
    expect(addressesIn('exemple.test/page, www.exemple.test, ftp://exemple.test/')).toEqual([]);
    expect(addressesIn('https:// et http://.')).toEqual([]);
    expect(addressesIn('')).toEqual([]);
  });
});
