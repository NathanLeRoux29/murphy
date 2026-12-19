import { describe, expect, it } from 'vitest';

import { buildPdf } from '../../test/documents.js';
import { DocumentError } from './errors.js';
import { extractPdf } from './pdf.js';

async function reason(bytes: Uint8Array, maxPages = 10): Promise<string | undefined> {
  try {
    await extractPdf(bytes, maxPages);
    return undefined;
  } catch (error) {
    if (error instanceof DocumentError) return error.reason;
    throw error;
  }
}

describe('extractPdf', () => {
  it('gives the text of each page, line by line, accents included', async () => {
    const pdf = buildPdf([
      ['Contrat de location', 'Article 1 : (objet)'],
      ['Préavis : trois mois.'],
    ]);
    expect(await extractPdf(pdf, 10)).toEqual({
      pageCount: 2,
      pages: ['Contrat de location\nArticle 1 : (objet)', 'Préavis : trois mois.'],
    });
  });

  it('gives an empty text for a page without any, as a scan has', async () => {
    expect(await extractPdf(buildPdf([[], ['Texte']]), 10)).toEqual({
      pageCount: 2,
      pages: ['', 'Texte'],
    });
  });

  it('reads the first pages only, and counts them all', async () => {
    const pages = Array.from({ length: 5 }, (_, i) => [`Page ${String(i + 1)}`]);
    expect(await extractPdf(buildPdf(pages), 3)).toEqual({
      pageCount: 5,
      pages: ['Page 1', 'Page 2', 'Page 3'],
    });
  });

  it('leaves the bytes it was given whole', async () => {
    const pdf = buildPdf([['a']]);
    const copy = Buffer.from(pdf);
    await extractPdf(pdf, 10);
    expect(pdf.equals(copy)).toBe(true);
  });

  it('tells a PDF protected by a password', async () => {
    expect(await reason(buildPdf([['Secret']], { encrypted: true }))).toBe('password');
  });

  it.each([
    ['a signature and nothing else', Buffer.from('%PDF-1.7\n')],
    ['a PDF cut in half', buildPdf([['a']]).subarray(0, 40)],
  ])('finds %s unreadable', async (_case, bytes) => {
    expect(await reason(bytes)).toBe('unreadable');
  });
});
