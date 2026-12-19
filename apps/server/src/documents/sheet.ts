import Papa from 'papaparse';

import { shortened } from '../text.js';
import { mainPart, relationshipsOf, targetOf } from './ooxml.js';
import { scanXml } from './xml.js';
import type { ZipArchive } from './zip.js';

/** The rows of a sheet kept, empty ones left out: beyond, a note says the sheet was cut. */
export const MAX_SHEET_ROWS = 1000;

/** The columns of a sheet kept: beyond, a note says so. */
export const MAX_SHEET_COLUMNS = 50;

/** The sheets of a workbook read; the others are counted. */
export const MAX_SHEETS = 50;

/** The characters of a cell kept in the table. */
export const MAX_CELL_LENGTH = 300;

/**
 * How much of a worksheet's XML is read: far more than MAX_SHEET_ROWS rows of MAX_SHEET_COLUMNS
 * cells need, whatever comes before them.
 */
const MAX_WORKSHEET_XML = 32 * 1024 * 1024;

/** A sheet as read: its rows of cells as shown (texts), whether rows or columns were left out. */
export interface Sheet {
  name: string;
  rows: string[][];
  cutRows: boolean;
  cutColumns: boolean;
}

/** The sheets read, and how many the workbook has. */
export interface Workbook {
  sheets: Sheet[];
  count: number;
}

/**
 * Builds a sheet cell by cell: rows in order, empty ones left out, each cell at its column, and
 * the limits kept.
 */
class SheetBuilder {
  readonly sheet: Sheet;
  private row = new Map<number, string>();

  constructor(name: string) {
    this.sheet = { name, rows: [], cutRows: false, cutColumns: false };
  }

  /** Whether no more row is taken. */
  get full(): boolean {
    return this.sheet.cutRows;
  }

  cell(column: number, value: string): void {
    if (value === '') return;
    if (column >= MAX_SHEET_COLUMNS) {
      this.sheet.cutColumns = true;
      return;
    }
    this.row.set(column, value);
  }

  /** Ends the row, kept `times` times (a row repeated); one without any cell is left out. */
  endRow(times = 1): void {
    const { row } = this;
    this.row = new Map();
    if (row.size === 0) return;
    const width = Math.max(...row.keys()) + 1;
    const cells = Array.from({ length: width }, (_, i) => row.get(i) ?? '');
    for (let i = 0; i < times; i += 1) {
      if (this.sheet.rows.length >= MAX_SHEET_ROWS) {
        this.sheet.cutRows = true;
        return;
      }
      this.sheet.rows.push(i === 0 ? cells : [...cells]);
    }
  }
}

/** The index of a column from a cell reference: `A1` → 0, `AB12` → 27; `undefined` without. */
function columnOf(reference: string | undefined): number | undefined {
  const letters = /^[A-Z]{1,3}/u.exec(reference ?? '')?.[0];
  if (letters === undefined) return undefined;
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

/** A number as a spreadsheet shows it by default: 15 significant digits at most (`0.3`). */
function formatNumber(raw: string): string {
  const value = Number(raw);
  return Number.isFinite(value) ? String(Number(value.toPrecision(15))) : raw;
}

/** The built-in number formats of Excel that show a date or a time. */
const DATE_FORMAT_IDS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51,
  52, 53, 54, 55, 56, 57, 58,
]);

/**
 * Whether a custom format shows a date or a time: one of `d m y h s` outside quoted texts,
 * escaped characters and brackets (colours, conditions).
 */
function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"|\\.|\[[^\]]*\]/gu, '');
  return /[dmyhs]/iu.test(bare);
}

const MS_PER_DAY = 86_400_000;
/** The serial number of 1970-01-01 in Excel's 1900 system. */
const EPOCH_1900 = 25_569;
/** Days between the 1900 and 1904 systems. */
const OFFSET_1904 = 1_462;

/** A serial date of Excel as an ISO day, with its time when it has one (`2026-12-19 12:00`). */
function formatDate(raw: string, date1904: boolean): string {
  const serial = Number(raw) + (date1904 ? OFFSET_1904 : 0);
  if (!Number.isFinite(serial)) return raw;
  const time = new Date(Math.round((serial - EPOCH_1900) * MS_PER_DAY));
  if (Number.isNaN(time.getTime())) return raw;
  const iso = time.toISOString();
  const day = iso.slice(0, 10);
  const clock = iso.slice(11, iso.endsWith(':00.000Z') ? 16 : 19);
  if (clock === '00:00') return day;
  return serial < 1 ? clock : `${day} ${clock}`;
}

/** The texts of the shared strings, phonetic guides (`rPh`) left out. */
function readSharedStrings(xml: string | undefined): string[] {
  const strings: string[] = [];
  if (xml === undefined) return strings;
  let current: string[] | undefined;
  let inText = false;
  let inGuide = false;
  scanXml(xml, {
    open(name, _attributes, selfClosing) {
      if (name === 'si') current = selfClosing ? undefined : [];
      if (selfClosing && name === 'si') strings.push('');
      if (name === 'rPh' && !selfClosing) inGuide = true;
      if (name === 't' && !selfClosing) inText = true;
    },
    close(name) {
      if (name === 't') inText = false;
      if (name === 'rPh') inGuide = false;
      if (name === 'si') {
        strings.push((current ?? []).join(''));
        current = undefined;
      }
    },
    text(text) {
      if (inText && !inGuide) current?.push(text);
    },
  });
  return strings;
}

/** For each style of cell (its index), whether it shows a date. */
function readDateStyles(xml: string | undefined): boolean[] {
  const styles: boolean[] = [];
  if (xml === undefined) return styles;
  const custom = new Map<number, string>();
  let inCellFormats = false;
  scanXml(xml, {
    open(name, attributes, selfClosing) {
      if (name === 'numFmt') {
        custom.set(Number(attributes['numFmtId']), attributes['formatCode'] ?? '');
      } else if (name === 'cellXfs' && !selfClosing) {
        inCellFormats = true;
      } else if (name === 'xf' && inCellFormats) {
        const id = Number(attributes['numFmtId'] ?? 0);
        const code = custom.get(id);
        styles.push(code === undefined ? DATE_FORMAT_IDS.has(id) : isDateFormat(code));
      }
    },
    close(name) {
      if (name === 'cellXfs') inCellFormats = false;
    },
  });
  return styles;
}

/** One worksheet, read until its rows are all kept. */
function readWorksheet(
  xml: string,
  name: string,
  shared: readonly string[],
  dateStyles: readonly boolean[],
  date1904: boolean,
): Sheet {
  const builder = new SheetBuilder(name);
  let column = 0;
  let cell: { column: number; type: string; style: number } | undefined;
  let value = '';
  let inline: string[] = [];
  let reading: 'v' | 't' | undefined;
  let inGuide = false;
  const valueOf = (): string => {
    if (cell === undefined) return '';
    switch (cell.type) {
      case 's':
        return shared[Number(value)] ?? '';
      case 'inlineStr':
        return inline.join('');
      case 'b':
        return value === '1' ? 'VRAI' : 'FAUX';
      case 'str':
      case 'e':
      case 'd':
        return value;
      default:
        if (value === '') return '';
        return dateStyles[cell.style] === true ? formatDate(value, date1904) : formatNumber(value);
    }
  };
  scanXml(xml, {
    open(element, attributes, selfClosing) {
      if (element === 'row') {
        column = 0;
        if (selfClosing) builder.endRow();
      } else if (element === 'c') {
        cell = {
          column: columnOf(attributes['r']) ?? column,
          type: attributes['t'] ?? 'n',
          style: Number(attributes['s'] ?? 0),
        };
        value = '';
        inline = [];
        if (selfClosing) {
          column = cell.column + 1;
          cell = undefined;
        }
      } else if ((element === 'v' || element === 't') && !selfClosing) {
        reading = element;
      } else if (element === 'rPh' && !selfClosing) {
        inGuide = true;
      }
    },
    close(element) {
      if (element === 'v' || element === 't') reading = undefined;
      else if (element === 'rPh') inGuide = false;
      else if (element === 'c' && cell !== undefined) {
        builder.cell(cell.column, valueOf());
        column = cell.column + 1;
        cell = undefined;
      } else if (element === 'row') {
        builder.endRow();
        if (builder.full) return false;
      }
    },
    text(text) {
      if (reading === 'v') value += text;
      else if (reading === 't' && !inGuide) inline.push(text);
    },
  });
  return builder.sheet;
}

/**
 * The sheets of an Excel workbook (.xlsx), MAX_SHEETS at most, each cut to MAX_SHEET_ROWS rows
 * and MAX_SHEET_COLUMNS columns: cells as text, numbers as shown by default, dates in ISO form,
 * booleans as Excel shows them in French. A formula gives the value last computed.
 */
export function readXlsx(zip: ZipArchive): Workbook {
  const workbookPath = mainPart(zip) ?? 'xl/workbook.xml';
  const relationships = relationshipsOf(zip, workbookPath);
  const sharedPath = targetOf(relationships, 'sharedStrings');
  const stylesPath = targetOf(relationships, 'styles');
  const shared = readSharedStrings(sharedPath === undefined ? undefined : zip.text(sharedPath));
  const dateStyles = readDateStyles(stylesPath === undefined ? undefined : zip.text(stylesPath));
  const listed: { name: string; target: string | undefined }[] = [];
  let date1904 = false;
  scanXml(zip.text(workbookPath) ?? '', {
    open(name, attributes) {
      if (name === 'workbookPr') {
        date1904 = attributes['date1904'] === '1' || attributes['date1904'] === 'true';
      } else if (name === 'sheet') {
        const relationship = relationships.get(attributes['id'] ?? '');
        // A chart sheet has no cells.
        const isWorksheet = relationship?.type.endsWith('/worksheet') === true;
        listed.push({
          name: attributes['name'] ?? '',
          target: isWorksheet ? relationship.target : undefined,
        });
      }
    },
  });
  const sheets = listed.slice(0, MAX_SHEETS).map(({ name, target }) => {
    const xml = target === undefined ? undefined : zip.text(target, MAX_WORKSHEET_XML);
    return xml === undefined
      ? new SheetBuilder(name).sheet
      : readWorksheet(xml, name, shared, dateStyles, date1904);
  });
  return { sheets, count: listed.length };
}

/** A count from an attribute of OpenDocument (`number-columns-repeated`): 1 by default. */
function repeat(value: string | undefined): number {
  const count = Number(value ?? 1);
  return Number.isInteger(count) && count >= 1 ? count : 1;
}

/**
 * The sheets of an OpenDocument spreadsheet (.ods), as `readXlsx` reads them: each cell as it is
 * shown (its paragraphs), cells and rows repeated as the file says, within the limits; the empty
 * ones that fill a sheet to its last row are never made.
 */
export function readOds(zip: ZipArchive): Workbook {
  const sheets: Sheet[] = [];
  let count = 0;
  let builder: SheetBuilder | undefined;
  let column = 0;
  let rowRepeat = 1;
  let cell: { repeat: number; paragraphs: string[] } | undefined;
  let paragraph: string[] | undefined;
  scanXml(zip.text('content.xml') ?? '', {
    open(name, attributes, selfClosing) {
      if (name === 'table') {
        count += 1;
        builder = count <= MAX_SHEETS ? new SheetBuilder(attributes['name'] ?? '') : undefined;
        if (builder !== undefined) sheets.push(builder.sheet);
      } else if (builder === undefined || builder.full) {
        return;
      } else if (name === 'table-row') {
        column = 0;
        rowRepeat = repeat(attributes['number-rows-repeated']);
        if (selfClosing) builder.endRow(rowRepeat);
      } else if (name === 'table-cell' || name === 'covered-table-cell') {
        const times = repeat(attributes['number-columns-repeated']);
        if (selfClosing) column += times;
        else cell = { repeat: times, paragraphs: [] };
      } else if (cell !== undefined && name === 'p') {
        paragraph = [];
        if (selfClosing) cell.paragraphs.push('');
      } else if (paragraph !== undefined) {
        if (name === 's') paragraph.push(' '.repeat(Math.min(repeat(attributes['c']), 100)));
        else if (name === 'tab' || name === 'line-break') paragraph.push(' ');
      }
    },
    close(name) {
      if (builder === undefined || builder.full) return;
      if (name === 'p' && paragraph !== undefined && cell !== undefined) {
        cell.paragraphs.push(paragraph.join(''));
        paragraph = undefined;
      } else if ((name === 'table-cell' || name === 'covered-table-cell') && cell !== undefined) {
        const value = cell.paragraphs.join(' ');
        // Repeated past the limit, an empty cell is only skipped.
        const times = value === '' ? 0 : Math.min(cell.repeat, MAX_SHEET_COLUMNS + 1);
        for (let i = 0; i < times; i += 1) builder.cell(column + i, value);
        column += cell.repeat;
        cell = undefined;
      } else if (name === 'table-row') {
        builder.endRow(rowRepeat);
      }
    },
    text(text) {
      paragraph?.push(text);
    },
  });
  return { sheets, count };
}

/**
 * A CSV (or TSV) as one sheet named `name`, within the same limits: its separator found by Papa
 * Parse among the usual ones (comma, semicolon, tab, pipe), a tab for a TSV.
 */
export function readCsv(text: string, name: string, flavor: 'csv' | 'tsv'): Sheet {
  const builder = new SheetBuilder(name);
  Papa.parse<string[]>(text, {
    delimiter: flavor === 'tsv' ? '\t' : '',
    skipEmptyLines: 'greedy',
    // Row by row, and no further than the limit: the rest of the text is never split.
    step({ data }, parser) {
      data.forEach((value, column) => {
        builder.cell(column, value);
      });
      builder.endRow();
      if (builder.full) parser.abort();
    },
  });
  return builder.sheet;
}

/** A cell on one line of a table: blanks collapsed, its pipes escaped, cut past the limit. */
function markdownCell(value: string): string {
  return shortened(value.replace(/\s+/gu, ' ').trim(), MAX_CELL_LENGTH).replaceAll('|', '\\|');
}

/**
 * A sheet as a Markdown table, its first row as the header, every row as wide as the widest;
 * a note in French says what was left out, or that the sheet is empty.
 */
export function sheetMarkdown(sheet: Sheet): string {
  if (sheet.rows.length === 0) return '(feuille vide)';
  const width = Math.max(...sheet.rows.map((row) => row.length));
  const line = (cells: readonly string[]) =>
    `| ${Array.from({ length: width }, (_, i) => markdownCell(cells[i] ?? '')).join(' | ')} |`;
  const [header = [], ...body] = sheet.rows;
  const lines = [line(header), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`];
  for (const row of body) lines.push(line(row));
  if (sheet.cutRows) {
    lines.push(
      '',
      `(Feuille coupée : seules les ${String(MAX_SHEET_ROWS)} premières lignes sont reprises.)`,
    );
  }
  if (sheet.cutColumns) {
    lines.push(
      '',
      `(Feuille coupée : seules les ${String(MAX_SHEET_COLUMNS)} premières colonnes sont reprises.)`,
    );
  }
  return lines.join('\n');
}
