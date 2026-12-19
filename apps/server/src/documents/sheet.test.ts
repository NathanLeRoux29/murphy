import { describe, expect, it } from 'vitest';

import { buildOds, buildXlsx, buildZip } from '../../test/documents.js';
import {
  MAX_CELL_LENGTH,
  MAX_SHEET_COLUMNS,
  MAX_SHEET_ROWS,
  MAX_SHEETS,
  readCsv,
  readOds,
  readXlsx,
  sheetMarkdown,
  type Sheet,
} from './sheet.js';
import { openZip } from './zip.js';

const LIMITS = { maxEntries: 1000, maxTotalBytes: 64 * 1024 * 1024 };

async function xlsx(...sheets: Parameters<typeof buildXlsx>[0]) {
  return readXlsx(await openZip(buildXlsx(sheets), LIMITS));
}

async function ods(...sheets: Parameters<typeof buildOds>[0]) {
  return readOds(await openZip(buildOds(sheets), LIMITS));
}

describe('readXlsx', () => {
  it('reads each sheet, its texts, numbers, booleans and dates', async () => {
    const { sheets, count } = await xlsx(
      {
        name: 'Budget',
        rows: [
          ['Poste', 'Montant', 'Payé', 'Date'],
          ['Loyer', 750.5, true, { date: 46375 }],
          ['inline:Énergie & eau', 0.1 + 0.2, false, { date: 46375.5 }],
        ],
      },
      { name: 'Notes', rows: [['a']] },
    );
    expect(count).toBe(2);
    expect(sheets).toEqual([
      {
        name: 'Budget',
        rows: [
          ['Poste', 'Montant', 'Payé', 'Date'],
          ['Loyer', '750.5', 'VRAI', '2026-12-19'],
          ['Énergie & eau', '0.3', 'FAUX', '2026-12-19 12:00'],
        ],
        cutRows: false,
        cutColumns: false,
      },
      { name: 'Notes', rows: [['a']], cutRows: false, cutColumns: false },
    ]);
  });

  it('puts each cell in its column, gaps and empty rows left out', async () => {
    const { sheets } = await xlsx({
      name: 'F',
      rows: [['a', null, 'c'], [], [null, 'b']],
    });
    expect(sheets[0]?.rows).toEqual([
      ['a', '', 'c'],
      ['', 'b'],
    ]);
  });

  it(`keeps ${String(MAX_SHEET_ROWS)} rows and ${String(MAX_SHEET_COLUMNS)} columns, and says so`, async () => {
    const wide = Array.from({ length: MAX_SHEET_COLUMNS + 5 }, (_, i) => i);
    const rows = Array.from({ length: MAX_SHEET_ROWS + 10 }, () => wide);
    const { sheets } = await xlsx({ name: 'Grand', rows });
    const sheet = sheets[0];
    expect(sheet?.rows).toHaveLength(MAX_SHEET_ROWS);
    expect(sheet?.rows[0]).toHaveLength(MAX_SHEET_COLUMNS);
    expect(sheet?.cutRows).toBe(true);
    expect(sheet?.cutColumns).toBe(true);
  });

  it(`reads ${String(MAX_SHEETS)} sheets at most, and counts them all`, async () => {
    const many = Array.from({ length: MAX_SHEETS + 2 }, (_, i) => ({
      name: `F${String(i)}`,
      rows: [['x']],
    }));
    const { sheets, count } = await xlsx(...many);
    expect(sheets).toHaveLength(MAX_SHEETS);
    expect(count).toBe(MAX_SHEETS + 2);
  });

  it('reads a workbook whose parts use another prefix and absolute targets', async () => {
    const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const rels = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const zip = buildZip({
      '_rels/.rels': `<Relationships><Relationship Id="r" Type="${rels}/officeDocument" Target="/xl/workbook.xml"/></Relationships>`,
      'xl/workbook.xml': `<x:workbook xmlns:x="${main}" xmlns:r="${rels}"><x:workbookPr date1904="1"/><x:sheets><x:sheet name="S" sheetId="1" r:id="rId1"/></x:sheets></x:workbook>`,
      'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="rId1" Type="${rels}/worksheet" Target="/xl/worksheets/s.xml"/><Relationship Id="rId2" Type="${rels}/styles" Target="styles.xml"/></Relationships>`,
      'xl/worksheets/s.xml': `<x:worksheet xmlns:x="${main}"><x:sheetData><x:row><x:c s="1"><x:v>0</x:v></x:c><x:c t="str"><x:f>A1</x:f><x:v>calculé</x:v></x:c><x:c t="e"><x:v>#DIV/0!</x:v></x:c></x:row></x:sheetData></x:worksheet>`,
      'xl/styles.xml': `<styleSheet><numFmts><numFmt numFmtId="200" formatCode="dd/mm/yyyy"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="200"/></cellXfs></styleSheet>`,
    });
    const { sheets } = readXlsx(await openZip(zip, LIMITS));
    // 1904 system: day 0 is 1904-01-01.
    expect(sheets[0]?.rows).toEqual([['1904-01-01', 'calculé', '#DIV/0!']]);
  });

  it('leaves the phonetic guides of the shared strings out', async () => {
    const zip = buildXlsx([{ name: 'S', rows: [['x']] }]);
    const opened = await openZip(zip, LIMITS);
    const shared = opened.text('xl/sharedStrings.xml') ?? '';
    const withGuide = buildZip(
      Object.fromEntries(
        opened.names.map((name) => [
          name,
          name === 'xl/sharedStrings.xml'
            ? shared.replace(
                /<si>.*<\/si>/u,
                '<si><r><t>東</t></r><r><t>京</t></r><rPh sb="0" eb="1"><t>トウ</t></rPh></si>',
              )
            : (opened.read(name) ?? Buffer.alloc(0)),
        ]),
      ),
    );
    expect(readXlsx(await openZip(withGuide, LIMITS)).sheets[0]?.rows).toEqual([['東京']]);
  });
});

describe('readOds', () => {
  it('reads each sheet as shown, dates and numbers included', async () => {
    const { sheets, count } = await ods(
      {
        name: 'Courses',
        rows: [
          ['Article', 'Prix'],
          ['Pain', 1.2],
          ['Jour', '2026-12-19'],
        ],
      },
      { name: 'Vide', rows: [] },
    );
    expect(count).toBe(2);
    expect(sheets).toEqual([
      {
        name: 'Courses',
        rows: [
          ['Article', 'Prix'],
          ['Pain', '1.2'],
          ['Jour', '19/12/2026'],
        ],
        cutRows: false,
        cutColumns: false,
      },
      { name: 'Vide', rows: [], cutRows: false, cutColumns: false },
    ]);
  });

  it('repeats the cells and rows it says to, never the endless empty ones', async () => {
    const ns =
      'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
    const content =
      `<office:document-content ${ns}><office:body><office:spreadsheet><table:table table:name="R">` +
      '<table:table-row table:number-rows-repeated="2"><table:table-cell table:number-columns-repeated="2"><text:p>x</text:p></table:table-cell><table:table-cell table:number-columns-repeated="16380"/></table:table-row>' +
      '<table:table-row><table:covered-table-cell/><table:table-cell><text:p>a<text:s text:c="2"/>b</text:p><text:p>c</text:p></table:table-cell></table:table-row>' +
      '<table:table-row table:number-rows-repeated="1048570"><table:table-cell table:number-columns-repeated="16384"/></table:table-row>' +
      '</table:table></office:spreadsheet></office:body></office:document-content>';
    const zip = buildOds([], { content });
    const { sheets } = readOds(await openZip(zip, LIMITS));
    expect(sheets[0]?.rows).toEqual([
      ['x', 'x'],
      ['x', 'x'],
      ['', 'a  b c'],
    ]);
    expect(sheets[0]?.cutRows).toBe(false);
    expect(sheets[0]?.cutColumns).toBe(false);
  });

  it(`keeps ${String(MAX_SHEET_ROWS)} rows of a repeated row, and says so`, async () => {
    const ns =
      'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
    const content =
      `<office:document-content ${ns}><office:body><office:spreadsheet><table:table table:name="R">` +
      `<table:table-row table:number-rows-repeated="1000000"><table:table-cell table:number-columns-repeated="1000"><text:p>x</text:p></table:table-cell></table:table-row>` +
      '</table:table></office:spreadsheet></office:body></office:document-content>';
    const { sheets } = readOds(await openZip(buildOds([], { content }), LIMITS));
    expect(sheets[0]?.rows).toHaveLength(MAX_SHEET_ROWS);
    expect(sheets[0]?.rows[0]).toHaveLength(MAX_SHEET_COLUMNS);
    expect(sheets[0]?.cutRows).toBe(true);
    expect(sheets[0]?.cutColumns).toBe(true);
  });
});

describe('readCsv', () => {
  it.each([
    ['commas', 'a,b\n1,"x, y"\n'],
    ['semicolons, as a French Excel writes them', 'a;b\r\n1;"x, y"\r\n'],
  ])('reads a CSV of %s', (_case, text) => {
    expect(readCsv(text, 'comptes', 'csv')).toEqual({
      name: 'comptes',
      rows: [
        ['a', 'b'],
        ['1', 'x, y'],
      ],
      cutRows: false,
      cutColumns: false,
    });
  });

  it('reads a TSV by its tabs', () => {
    expect(readCsv('a\tb;c\n1\t2', 'export', 'tsv').rows).toEqual([
      ['a', 'b;c'],
      ['1', '2'],
    ]);
  });

  it('leaves empty lines out, and cuts rows and columns past the limits', () => {
    const line = Array.from({ length: MAX_SHEET_COLUMNS + 1 }, () => 'v').join(',');
    const text = `${line}\n\n${Array.from({ length: MAX_SHEET_ROWS + 5 }, () => line).join('\n')}`;
    const sheet = readCsv(text, 'grand', 'csv');
    expect(sheet.rows).toHaveLength(MAX_SHEET_ROWS);
    expect(sheet.rows[0]).toHaveLength(MAX_SHEET_COLUMNS);
    expect(sheet.cutRows).toBe(true);
    expect(sheet.cutColumns).toBe(true);
  });
});

describe('sheetMarkdown', () => {
  const sheet = (rows: string[][], cut: Partial<Sheet> = {}): Sheet => ({
    name: 'F',
    rows,
    cutRows: false,
    cutColumns: false,
    ...cut,
  });

  it('writes a table whose first row is the header, each row as wide as the widest', () => {
    expect(sheetMarkdown(sheet([['Nom', 'Âge'], ['Alix'], ['Sam', '30', 'x']]))).toBe(
      ['| Nom | Âge |  |', '| --- | --- | --- |', '| Alix |  |  |', '| Sam | 30 | x |'].join('\n'),
    );
  });

  it('keeps a cell on one line, its pipes escaped, cut past the limit', () => {
    const long = 'é'.repeat(MAX_CELL_LENGTH + 10);
    const markdown = sheetMarkdown(sheet([['a | b\nc', long]]));
    expect(markdown.split('\n')[0]).toBe(`| a \\| b c | ${'é'.repeat(MAX_CELL_LENGTH - 1)}… |`);
  });

  it('says when the sheet is empty, or was cut', () => {
    expect(sheetMarkdown(sheet([]))).toBe('(feuille vide)');
    const cut = sheetMarkdown(sheet([['a']], { cutRows: true, cutColumns: true }));
    expect(cut).toContain(
      `(Feuille coupée : seules les ${String(MAX_SHEET_ROWS)} premières lignes sont reprises.)`,
    );
    expect(cut).toContain(
      `(Feuille coupée : seules les ${String(MAX_SHEET_COLUMNS)} premières colonnes sont reprises.)`,
    );
  });
});
