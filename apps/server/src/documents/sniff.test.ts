import { describe, expect, it } from 'vitest';

import { buildCfb, buildDocx, buildPdf, buildZip } from '../../test/documents.js';
import { documentName, sniffDocument } from './sniff.js';

const utf8 = (text: string) => Buffer.from(text, 'utf8');

describe('sniffDocument', () => {
  it('knows a PDF by its signature, whatever its name', () => {
    expect(sniffDocument(buildPdf([['Bonjour']]), 'notes.txt')).toEqual({ format: 'pdf' });
    // A few bytes before the signature, as some writers leave.
    const late = Buffer.concat([Buffer.from('\r\n  '), buildPdf([['Bonjour']])]);
    expect(sniffDocument(late, 'scan')).toEqual({ format: 'pdf' });
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf, 0]), buildPdf([['Bonjour']])]);
    expect(sniffDocument(bom, 'scan')).toEqual({ format: 'pdf' });
  });

  it('keeps a text that quotes the signature of a PDF a text', () => {
    expect(sniffDocument(utf8('Un PDF commence par %PDF-1.7.\n'), 'notes.txt')).toEqual({
      format: 'text',
      flavor: 'plain',
    });
    expect(sniffDocument(utf8('a %PDF-1.7\n'), 'notes.txt')).toEqual({
      format: 'text',
      flavor: 'plain',
    });
    // Blanks before it, but too many: not a PDF's head.
    expect(sniffDocument(utf8(`${' '.repeat(20)}%PDF-1.7\n`), 'notes.txt')).toEqual({
      format: 'text',
      flavor: 'plain',
    });
  });

  it('takes a ZIP archive for what its parts will say', () => {
    expect(sniffDocument(buildDocx(['Bonjour']), 'lettre.pdf')).toEqual({ format: 'zip' });
    expect(sniffDocument(buildZip({ 'a.txt': 'a' }), 'a.zip')).toEqual({ format: 'zip' });
  });

  it.each([
    ['notes.txt', 'plain'],
    ['LISEZMOI', 'plain'],
    ['README.md', 'markdown'],
    ['notes.markdown', 'markdown'],
    ['comptes.CSV', 'csv'],
    ['export.tsv', 'tsv'],
  ] as const)('reads valid UTF-8 named %s as a text, %s', (name, flavor) => {
    expect(sniffDocument(utf8('Prénom;Âge\nAlix;30\n'), name)).toEqual({ format: 'text', flavor });
  });

  it('takes a text with a byte order mark, tabs and form feeds', () => {
    const text = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8('a\tb\r\nc\f')]);
    expect(sniffDocument(text, 'a.txt')).toEqual({ format: 'text', flavor: 'plain' });
  });

  it.each([
    ['Latin-1 bytes', Buffer.from('Prénom', 'latin1')],
    ['a NUL byte', utf8('abc\u0000def')],
    ['an escape character', utf8('abc\u001b[31m')],
    ['a PNG image', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])],
    ['an old Word document', buildCfb({ encrypted: false })],
  ])('refuses %s', (_name, bytes) => {
    expect(sniffDocument(bytes, 'fichier.txt')).toEqual({ format: 'unknown' });
  });

  it('tells an Office document protected by a password', () => {
    expect(sniffDocument(buildCfb({ encrypted: true }), 'budget.xlsx')).toEqual({
      format: 'encrypted-office',
    });
  });

  it('tells an empty file, or one of blanks only', () => {
    expect(sniffDocument(Buffer.alloc(0), 'vide.txt')).toEqual({ format: 'empty' });
    expect(sniffDocument(utf8(' \n\t\n'), 'vide.txt')).toEqual({ format: 'empty' });
  });
});

describe('documentName', () => {
  it('decodes the percent-encoded UTF-8 of the header', () => {
    expect(documentName(encodeURIComponent('contrat location 2026.pdf'))).toBe(
      'contrat location 2026.pdf',
    );
    expect(documentName(encodeURIComponent('Résumé — été.docx'))).toBe('Résumé — été.docx');
  });

  it('keeps only the last part of a path, never a folder', () => {
    expect(documentName(encodeURIComponent('../../etc/passwd'))).toBe('passwd');
    expect(documentName(encodeURIComponent('C:\\Users\\x\\note.txt'))).toBe('note.txt');
  });

  it('removes what a reader cannot see, and line breaks', () => {
    expect(documentName(encodeURIComponent('fac\u202eture\n.pdf\u0000'))).toBe('facture .pdf');
  });

  it('cuts a long name in the middle, keeping its extension', () => {
    const name = documentName(encodeURIComponent(`${'a'.repeat(300)}.xlsx`));
    expect(Array.from(name)).toHaveLength(200);
    expect(name.endsWith('….xlsx')).toBe(true);
  });

  it.each([
    ['no header', undefined],
    ['an empty one', ''],
    ['blanks only', '%20%20'],
    ['a folder alone', '..%2F'],
    ['several headers', ['a.pdf', 'b.pdf']],
  ])('names a document "document" for %s', (_case, header) => {
    expect(documentName(header)).toBe('document');
  });

  it('keeps a header that is not percent-encoded as it came', () => {
    expect(documentName('100%.txt')).toBe('100%.txt');
  });
});
