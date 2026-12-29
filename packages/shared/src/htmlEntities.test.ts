import { describe, expect, it } from 'vitest';
import { decodeHtmlEntities } from './htmlEntities';

describe('decodeHtmlEntities', () => {
  it('decodes the named and numbered entities of HTML, as a browser reads them', () => {
    expect(decodeHtmlEntities('Cr&egrave;me br&ucirc;l&eacute;e &amp; caf&#233; d&#x27;ici')).toBe(
      "Crème brûlée & café d'ici",
    );
  });

  it('leaves a text without entities as it is', () => {
    expect(decodeHtmlEntities('a < b & c')).toBe('a < b & c');
  });
});
