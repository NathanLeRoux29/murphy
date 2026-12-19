import type { DocumentKind } from '@murphy/shared';

import { DocumentError, type DocumentFailure } from './errors.js';
import { officeKind } from './ooxml.js';
import { extractPdf } from './pdf.js';
import { readCsv, readOds, readXlsx, sheetMarkdown, type Workbook } from './sheet.js';
import { sniffDocument, utf8Text, type TextFlavor } from './sniff.js';
import { extractWord } from './word.js';
import { openZip, type ZipArchive } from './zip.js';

/** The bounds of an extraction, beyond those of its process (memory, time). */
export interface ExtractionLimits {
  /** The pages of a PDF whose text is read; the others are counted. */
  maxPdfPages: number;
  /** The characters kept of a document's text, all parts together; a note says the rest is cut. */
  maxTextLength: number;
  /** The entries of an archive (Word, workbook). */
  maxZipEntries: number;
  /** The bytes all the entries of an archive make once unzipped. */
  maxUnzippedBytes: number;
}

export const EXTRACTION_LIMITS: ExtractionLimits = {
  maxPdfPages: 500,
  maxTextLength: 2_000_000,
  maxZipEntries: 2000,
  maxUnzippedBytes: 128 * 1024 * 1024,
};

/** The type a document is served with (`GET /documents/:id`), by what it is. */
export const MEDIA_TYPES = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  csv: 'text/csv; charset=utf-8',
  tsv: 'text/tab-separated-values; charset=utf-8',
  text: 'text/plain; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
} as const;

const ODS_MIMETYPE = 'application/vnd.oasis.opendocument.spreadsheet';

/**
 * A part of a document's text, found and read apart: a page of a PDF (from 1), a sheet of a
 * workbook (from 1, with its name), or the whole text of the others (1).
 */
interface ExtractedPart {
  position: number;
  title?: string | undefined;
  text: string;
}

/** What the extraction process answers: the document read, or why it cannot be. */
export type Extraction =
  | {
      ok: true;
      kind: DocumentKind;
      mediaType: string;
      /** A PDF's pages (all, read or not), those Word counted. */
      pages?: number | undefined;
      /** A workbook's sheets (all, read or not). */
      sheets?: number | undefined;
      parts: ExtractedPart[];
    }
  | { ok: false; reason: DocumentFailure };

/**
 * A text as it is kept: line breaks as `\n`, controls, formats (bidi…), private use and unassigned
 * characters removed (tabs, and the joiners scripts need, kept), blanks at the end of lines
 * removed, at most one blank line in a row.
 */
export function cleanDocumentText(text: string): string {
  return text
    .replace(/\r\n?|[\u2028\u2029]/gu, '\n')
    .replace(/[^\P{C}\n\t\u200c\u200d]/gu, '')
    .replace(/[^\S\n]+$/gmu, '')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

/** A note at the end of a part, apart from its text. */
function withNote(text: string, note: string): string {
  return text === '' ? note : `${text}\n\n${note}`;
}

/** The parts within `max` characters in all: the one that reaches it cut, saying so, the rest left. */
function capText(parts: ExtractedPart[], max: number): ExtractedPart[] {
  const kept: ExtractedPart[] = [];
  let left = max;
  for (const part of parts) {
    if (part.text.length <= left) {
      kept.push(part);
      left -= part.text.length;
      continue;
    }
    const note = '(Document coupé : la suite n’a pas été lue.)';
    if (left > 0) {
      kept.push({ ...part, text: withNote(part.text.slice(0, left).trimEnd(), note) });
    } else {
      const last = kept.pop();
      if (last !== undefined) kept.push({ ...last, text: withNote(last.text, note) });
    }
    break;
  }
  return kept;
}

async function extractPdfDocument(
  bytes: Uint8Array,
  limits: ExtractionLimits,
): Promise<Extraction> {
  const { pageCount, pages } = await extractPdf(bytes, limits.maxPdfPages);
  const parts = pages
    .map((text, i) => ({ position: i + 1, text: cleanDocumentText(text) }))
    .filter(({ text }) => text !== '');
  // No text on any page read: a scan.
  if (parts.length === 0) {
    return { ok: true, kind: 'pdf-scanned', mediaType: MEDIA_TYPES.pdf, pages: pageCount, parts };
  }
  const last = parts.at(-1);
  if (pageCount > pages.length && last !== undefined) {
    last.text = withNote(
      last.text,
      `(Document coupé : seules les ${String(pages.length)} premières pages ont été lues.)`,
    );
  }
  return { ok: true, kind: 'pdf', mediaType: MEDIA_TYPES.pdf, pages: pageCount, parts };
}

function workbookParts({ sheets }: Workbook): ExtractedPart[] {
  return sheets.map((sheet, i) => ({
    position: i + 1,
    title: sheet.name,
    text: cleanDocumentText(sheetMarkdown(sheet)),
  }));
}

/** A Word document, an Excel or an OpenDocument workbook; any other archive is `unsupported`. */
async function extractArchive(bytes: Uint8Array, zip: ZipArchive): Promise<Extraction> {
  const kind = officeKind(zip);
  if (kind === 'word') {
    const { text, pages } = await extractWord(bytes, zip);
    return {
      ok: true,
      kind: 'word',
      mediaType: MEDIA_TYPES.docx,
      ...(pages === undefined ? {} : { pages }),
      parts: [{ position: 1, text: cleanDocumentText(text) }],
    };
  }
  const ods = zip.text('mimetype', 100)?.trim() === ODS_MIMETYPE;
  if (kind !== 'sheet' && !ods) throw new DocumentError('unsupported');
  const workbook = ods ? readOds(zip) : readXlsx(zip);
  return {
    ok: true,
    kind: 'sheet',
    mediaType: ods ? MEDIA_TYPES.ods : MEDIA_TYPES.xlsx,
    sheets: workbook.count,
    parts: workbookParts(workbook),
  };
}

/** The name of a file without its extension: the name of the sheet of a CSV. */
function withoutExtension(name: string): string {
  return name.replace(/\.[^.\s]{1,10}$/u, '') || name;
}

function extractText(bytes: Uint8Array, name: string, flavor: TextFlavor): Extraction {
  const text = utf8Text(bytes) ?? '';
  if (flavor === 'csv' || flavor === 'tsv') {
    const sheet = readCsv(text, withoutExtension(name), flavor);
    return {
      ok: true,
      kind: 'sheet',
      mediaType: MEDIA_TYPES[flavor],
      sheets: 1,
      parts: workbookParts({ sheets: [sheet], count: 1 }),
    };
  }
  return {
    ok: true,
    kind: 'text',
    mediaType: flavor === 'markdown' ? MEDIA_TYPES.markdown : MEDIA_TYPES.text,
    parts: [{ position: 1, text: cleanDocumentText(text) }],
  };
}

async function extractOrThrow(
  bytes: Uint8Array,
  name: string,
  limits: ExtractionLimits,
): Promise<Extraction> {
  const sniffed = sniffDocument(bytes, name);
  switch (sniffed.format) {
    case 'pdf':
      return extractPdfDocument(bytes, limits);
    case 'zip': {
      const zip = await openZip(bytes, {
        maxEntries: limits.maxZipEntries,
        maxTotalBytes: limits.maxUnzippedBytes,
      });
      return extractArchive(bytes, zip);
    }
    case 'text':
      return extractText(bytes, name, sniffed.flavor);
    case 'encrypted-office':
      throw new DocumentError('password');
    case 'empty':
      throw new DocumentError('unreadable');
    case 'unknown':
      throw new DocumentError('unsupported');
  }
}

/**
 * Reads a document whatever it is, by its content (its name only tells a CSV from a text, and
 * names the sheet of a CSV): the text of each part, cleaned, within the limits. Never throws:
 * a document that cannot be read gives the reason, anything unforeseen being `unreadable`.
 */
export async function extractDocument(
  bytes: Uint8Array,
  name: string,
  limits: ExtractionLimits = EXTRACTION_LIMITS,
): Promise<Extraction> {
  try {
    const extraction = await extractOrThrow(bytes, name, limits);
    if (!extraction.ok) return extraction;
    return { ...extraction, parts: capText(extraction.parts, limits.maxTextLength) };
  } catch (error) {
    return { ok: false, reason: error instanceof DocumentError ? error.reason : 'unreadable' };
  }
}
