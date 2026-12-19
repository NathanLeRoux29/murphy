import type { DocumentFile, DocumentKind } from '@murphy/shared';

const KIB = 1024;
const MIB = 1024 * 1024;

/** « 1 page », « 12 pages » : `word` takes an `s` beyond one. */
function counted(count: number, word: string): string {
  return `${String(count)} ${word}${count > 1 ? 's' : ''}`;
}

/**
 * The weight of a file, as the owner reads it: « 2 Ko » under a megabyte (1 Ko at least), « 1,2
 * Mo » beyond, with one decimal only when it is not zero.
 */
export function documentSize(bytes: number): string {
  const kib = Math.max(1, Math.round(bytes / KIB));
  if (kib < KIB) return `${String(kib)} Ko`;
  const tenths = Math.round((bytes / MIB) * 10);
  const whole = Math.floor(tenths / 10);
  const decimal = tenths % 10;
  return decimal === 0 ? `${String(whole)} Mo` : `${String(whole)},${String(decimal)} Mo`;
}

/** The type of a document, as its card names it. */
const TYPE_NAMES: Readonly<Record<DocumentKind, string>> = Object.freeze({
  pdf: 'PDF',
  'pdf-scanned': 'PDF scanné',
  word: 'Word',
  sheet: 'Tableur',
  text: 'Texte',
});

/**
 * What gives the size of a document after its type (mockup of the documents, section 4): its
 * pages, its sheets, or its weight for a text. Absent when the server could not count them (a Word
 * document that does not say its pages).
 */
function sizeOf({ kind, pages, sheets, bytes }: DocumentFile): string | undefined {
  if (kind === 'text') return documentSize(bytes);
  if (kind === 'sheet') return sheets === undefined ? undefined : counted(sheets, 'feuille');
  return pages === undefined ? undefined : counted(pages, 'page');
}

/** The grey line of a card: « PDF · 12 pages », « Tableur · 1 feuille », « Texte · 2 Ko », « Word ». */
export function documentDetails(document: DocumentFile): string {
  const size = sizeOf(document);
  const type = TYPE_NAMES[document.kind];
  return size === undefined ? type : `${type} · ${size}`;
}

/** What a screen reader says of a card: its name, its type and its size. */
export function documentLabel(document: DocumentFile): string {
  const size = sizeOf(document);
  const label = `${document.name}, ${TYPE_NAMES[document.kind]}`;
  return size === undefined ? label : `${label}, ${size}`;
}

const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** The spreadsheets the server reads, by extension; another one is taken for an `.xlsx`. */
const SHEET_TYPES: ReadonlyMap<string, string> = new Map([
  ['xlsx', XLSX],
  ['ods', 'application/vnd.oasis.opendocument.spreadsheet'],
  ['csv', 'text/csv'],
  ['tsv', 'text/tab-separated-values'],
]);

/** The extension of a name, in lower case: `''` without any. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
}

/**
 * The media type the app that opens a document is given, from its kind (recognized by the server
 * from its content) and, for a spreadsheet, the extension of its name. A Markdown text is a plain
 * text: many more apps open it.
 */
export function documentMediaType({ kind, name }: DocumentFile): string {
  switch (kind) {
    case 'pdf':
    case 'pdf-scanned':
      return 'application/pdf';
    case 'word':
      return WORD;
    case 'sheet':
      return SHEET_TYPES.get(extensionOf(name)) ?? XLSX;
    case 'text':
      return 'text/plain';
  }
}
