import { describe, expect, it } from 'vitest';

import {
  buildCfb,
  buildDocx,
  buildOds,
  buildPdf,
  buildXlsx,
  buildZip,
} from '../../test/documents.js';
import { EXTRACTION_LIMITS, MAX_DOCUMENT_COUNT, MEDIA_TYPES, type Extraction } from './bounds.js';
import { cleanDocumentText, extractDocument } from './extract.js';

const utf8 = (text: string) => Buffer.from(text, 'utf8');

/** Bounds small enough to be reached by tiny documents. */
const SMALL = { maxPdfPages: 3, maxTextLength: 100, maxZipEntries: 5, maxUnzippedBytes: 4096 };

function expectRefused(extraction: Extraction, reason: string): void {
  expect(extraction).toEqual({ ok: false, reason });
}

describe('extractDocument', () => {
  it('reads a PDF page by page, its pages without text left out', async () => {
    expect(await extractDocument(buildPdf([['Un'], [], ['Trois']]), 'a.pdf')).toEqual({
      ok: true,
      kind: 'pdf',
      mediaType: MEDIA_TYPES.pdf,
      pages: 3,
      parts: [
        { position: 1, text: 'Un' },
        { position: 3, text: 'Trois' },
      ],
    });
  });

  it('knows a PDF without any text as scanned, its pages counted and drawn', async () => {
    const extraction = await extractDocument(buildPdf([[], []]), 'scan.pdf');
    expect(extraction).toEqual({
      ok: true,
      kind: 'pdf-scanned',
      mediaType: MEDIA_TYPES.pdf,
      pages: 2,
      parts: [],
      pageImages: [1, 2].map((position) => ({
        position,
        width: 2,
        height: 3,
        data: expect.any(Uint8Array) as Uint8Array,
      })),
    });
  });

  it('draws no page of a PDF with text; one whose text is blanks alone is a scan', async () => {
    const extraction = await extractDocument(buildPdf([['Un'], []]), 'a.pdf');
    expect(extraction).not.toHaveProperty('pageImages');
    // Its first page writes blanks and draws no picture: its second alone is drawn.
    const blank = await extractDocument(buildPdf([['   '], []]), 'a.pdf');
    expect(blank).toMatchObject({ kind: 'pdf-scanned', pageImages: [{ position: 2 }] });
  });

  it('keeps a scan whose pages have no picture, with none drawn', async () => {
    expect(await extractDocument(buildPdf([[]], { vectorScans: true }), 'a.pdf')).toEqual({
      ok: true,
      kind: 'pdf-scanned',
      mediaType: MEDIA_TYPES.pdf,
      pages: 1,
      parts: [],
      pageImages: [],
    });
  });

  it('reads the first pages of a PDF only, and says so', async () => {
    const pages = Array.from({ length: 5 }, (_, i) => [`p${String(i + 1)}`]);
    const extraction = await extractDocument(buildPdf(pages), 'long.pdf', SMALL);
    if (!extraction.ok) throw new Error('refused');
    expect(extraction.pages).toBe(5);
    expect(extraction.parts.map(({ position }) => position)).toEqual([1, 2, 3]);
    expect(extraction.parts.at(-1)?.text).toBe(
      'p3\n\n(Document coupé : seules les 3 premières pages ont été lues.)',
    );
  });

  it('keeps the text of a PDF that claims absurdly many pages, without their count', async () => {
    const extraction = await extractDocument(
      buildPdf([['Bonjour']], { claimedPages: 2_000_000_000 }),
      'a.pdf',
      SMALL,
    );
    expect(extraction).toMatchObject({ ok: true, kind: 'pdf' });
    expect(extraction.ok && extraction.pages).toBeLessThanOrEqual(MAX_DOCUMENT_COUNT);
    expect(extraction.ok && extraction.parts[0]?.text).toMatch(/^Bonjour/);
  });

  it('keeps the text of a Word document that claims absurdly many pages, without their count', async () => {
    const extraction = await extractDocument(
      buildDocx(['Bonjour'], { pages: 5_000_000 }),
      'a.docx',
    );
    expect(extraction).toMatchObject({ ok: true, kind: 'word', parts: [{ text: 'Bonjour' }] });
    expect(extraction.ok && 'pages' in extraction).toBe(false);
    expect(MAX_DOCUMENT_COUNT).toBe(100_000);
  });

  it('finds a PDF none of whose pages opens unreadable, not scanned', async () => {
    expectRefused(
      await extractDocument(buildPdf([['a'], ['b']], { missingPages: true }), 'a.pdf'),
      'unreadable',
    );
  });

  it('reads a Word document as one part, with its pages when Word counted them', async () => {
    expect(
      await extractDocument(
        buildDocx([{ heading: 1, text: 'Titre' }, 'Texte.'], { pages: 2 }),
        'a.docx',
      ),
    ).toEqual({
      ok: true,
      kind: 'word',
      mediaType: MEDIA_TYPES.docx,
      pages: 2,
      parts: [{ position: 1, text: '# Titre\n\nTexte.' }],
    });
  });

  it('reads a workbook sheet by sheet, each a Markdown table under its name', async () => {
    const extraction = await extractDocument(
      buildXlsx([
        {
          name: 'Budget',
          rows: [
            ['Poste', 'Montant'],
            ['Loyer', 750],
          ],
        },
        { name: 'Vide', rows: [] },
      ]),
      'budget.xlsx',
    );
    expect(extraction).toEqual({
      ok: true,
      kind: 'sheet',
      mediaType: MEDIA_TYPES.xlsx,
      sheets: 2,
      parts: [
        {
          position: 1,
          title: 'Budget',
          text: '| Poste | Montant |\n| --- | --- |\n| Loyer | 750 |',
        },
        { position: 2, title: 'Vide', text: '(feuille vide)' },
      ],
    });
  });

  it('names each sheet on one visible line, a sheet without a name by its place', async () => {
    const extraction = await extractDocument(
      buildXlsx([
        { name: '', rows: [['a']] },
        { name: `Ann\u202eée ${'x'.repeat(200)}`, rows: [['b']] },
      ]),
      'a.xlsx',
    );
    if (!extraction.ok) throw new Error('refused');
    const [first, second] = extraction.parts;
    expect(first?.title).toBe('Feuille 1');
    expect(second?.title?.startsWith('Année x')).toBe(true);
    expect(Array.from(second?.title ?? '')).toHaveLength(100);
  });

  it('reads an OpenDocument spreadsheet', async () => {
    const extraction = await extractDocument(
      buildOds([{ name: 'F', rows: [['a', 'b']] }]),
      'calc.ods',
    );
    expect(extraction).toMatchObject({
      ok: true,
      kind: 'sheet',
      mediaType: MEDIA_TYPES.ods,
      sheets: 1,
      parts: [{ position: 1, title: 'F', text: '| a | b |\n| --- | --- |' }],
    });
  });

  it('reads a CSV as a sheet named after the file', async () => {
    expect(await extractDocument(utf8('a;b\n1;2\n'), 'comptes 2026.csv')).toEqual({
      ok: true,
      kind: 'sheet',
      mediaType: MEDIA_TYPES.csv,
      sheets: 1,
      parts: [{ position: 1, title: 'comptes 2026', text: '| a | b |\n| --- | --- |\n| 1 | 2 |' }],
    });
  });

  it.each([
    ['notes.txt', MEDIA_TYPES.text],
    ['notes.md', MEDIA_TYPES.markdown],
  ])('reads %s as it is', async (name, mediaType) => {
    expect(await extractDocument(utf8('\ufeff# Notes\r\n\r\nUne ligne.\r\n'), name)).toEqual({
      ok: true,
      kind: 'text',
      mediaType,
      parts: [{ position: 1, text: '# Notes\n\nUne ligne.' }],
    });
  });

  it('cuts a text past the limit, and says so', async () => {
    const extraction = await extractDocument(utf8('a'.repeat(120)), 'long.txt', SMALL);
    if (!extraction.ok) throw new Error('refused');
    expect(extraction.parts).toEqual([
      { position: 1, text: `${'a'.repeat(100)}\n\n(Document coupé : la suite n’a pas été lue.)` },
    ]);
  });

  it('never cuts a character in two', async () => {
    const extraction = await extractDocument(utf8(`${'a'.repeat(99)}😀😀`), 'emoji.txt', SMALL);
    if (!extraction.ok) throw new Error('refused');
    expect(extraction.parts[0]?.text).toBe(
      `${'a'.repeat(99)}\n\n(Document coupé : la suite n’a pas été lue.)`,
    );
  });

  it('leaves out the parts past the limit of text', async () => {
    const pages = [['a'.repeat(60)], ['b'.repeat(60)], ['c']];
    const extraction = await extractDocument(buildPdf(pages), 'gros.pdf', SMALL);
    if (!extraction.ok) throw new Error('refused');
    expect(extraction.parts).toEqual([
      { position: 1, text: 'a'.repeat(60) },
      {
        position: 2,
        text: `${'b'.repeat(40)}\n\n(Document coupé : la suite n’a pas été lue.)`,
      },
    ]);
  });

  it.each([
    ['an Office document protected by a password', buildCfb({ encrypted: true }), 'password'],
    ['a PDF protected by a password', buildPdf([['x']], { encrypted: true }), 'password'],
    [
      'an archive of encrypted entries',
      buildZip({ a: 'x' }, { a: { encrypted: true } }),
      'password',
    ],
    ['an empty file', Buffer.alloc(0), 'unreadable'],
    ['a damaged PDF', Buffer.from('%PDF-1.4\nrien'), 'unreadable'],
    ['a damaged Word document', buildDocx(['a']).subarray(0, 200), 'unreadable'],
    ['an image', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), 'unsupported'],
    ['an old Word document', buildCfb({ encrypted: false }), 'unsupported'],
    ['a ZIP of anything', buildZip({ 'photo.jpg': 'x' }), 'unsupported'],
    [
      'an OpenDocument text',
      buildZip({ mimetype: 'application/vnd.oasis.opendocument.text', 'content.xml': '<a/>' }),
      'unsupported',
    ],
  ])('refuses %s', async (_case, bytes, reason) => {
    expectRefused(await extractDocument(bytes, 'document'), reason);
  });

  it('refuses a ZIP bomb as too complex', async () => {
    const bomb = buildZip({
      '[Content_Types].xml': '<Types/>',
      'word/document.xml': new Uint8Array(SMALL.maxUnzippedBytes + 1),
    });
    expectRefused(await extractDocument(bomb, 'bombe.docx', SMALL), 'too_complex');
  });

  it('refuses a Word document that hides a second body from the central directory', async () => {
    // A reader that walks the local headers (mammoth) would take this second `word/document.xml`,
    // 2 MiB of blanks a few kilobytes compressed, that nothing measured.
    const trap = buildDocx(['Bonjour'], {
      hidden: { 'word/document.xml': ' '.repeat(2 * 1024 * 1024) },
    });
    expect(trap.length).toBeLessThan(20_000);
    expectRefused(await extractDocument(trap, 'piège.docx'), 'unreadable');
  });

  it('refuses an archive of too many entries as too complex', async () => {
    const files = Object.fromEntries(
      Array.from({ length: SMALL.maxZipEntries + 1 }, (_, i) => [`f${String(i)}`, 'x']),
    );
    expectRefused(await extractDocument(buildZip(files), 'a.xlsx', SMALL), 'too_complex');
  });

  it('keeps bounds that hold a real document of 20 MiB', () => {
    expect(EXTRACTION_LIMITS).toEqual({
      maxPdfPages: 500,
      maxTextLength: 2_000_000,
      maxZipEntries: 2000,
      maxUnzippedBytes: 128 * 1024 * 1024,
    });
  });
});

describe('cleanDocumentText', () => {
  it('goes through a long run of blanks in one pass', () => {
    const start = performance.now();
    expect(cleanDocumentText(`a${' '.repeat(200_000)}b\n`)).toBe(`a${' '.repeat(200_000)}b`);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it('keeps lines and tabs, and removes what a reader cannot see', () => {
    expect(cleanDocumentText('a\u0000b\u202e\r\nc\td  \u2028e\n\n\n\nf ')).toBe('ab\nc\td\ne\n\nf');
  });
});
