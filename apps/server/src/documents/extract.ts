import { cleanLine } from '@murphy/shared';

import { shortened } from '../text.js';
import {
  EXTRACTION_LIMITS,
  MAX_DOCUMENT_COUNT,
  MEDIA_TYPES,
  type ExtractedPart,
  type Extraction,
  type ExtractionLimits,
} from './bounds.js';
import { DocumentError } from './errors.js';
import { officeKind } from './ooxml.js';
import { extractPdf } from './pdf.js';
import { readCsv, readOds, readXlsx, sheetMarkdown, type Workbook } from './sheet.js';
import { sniffDocument, utf8Text, type TextFlavor } from './sniff.js';
import { extractWord } from './word.js';
import { openZip, type ZipArchive } from './zip.js';

const ODS_MIMETYPE = 'application/vnd.oasis.opendocument.spreadsheet';

/**
 * A text as it is kept: line breaks as `\n`, controls, formats (bidi…), private use and unassigned
 * characters removed (tabs, and the joiners scripts need, kept), blanks at the end of lines
 * removed, at most one blank line in a row.
 */
export function cleanDocumentText(text: string): string {
  return (
    text
      .replace(/\r\n?|[\u2028\u2029]/gu, '\n')
      .replace(/[^\P{C}\n\t\u200c\u200d]/gu, '')
      // Line by line: a regular expression anchored at the end of lines would go back over each
      // run of blanks from each of its characters.
      .split('\n')
      .map((line) => line.trimEnd())
      .join('\n')
      .replace(/\n{3,}/gu, '\n\n')
      .trim()
  );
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
      // Never half of a character outside the basic plane.
      const head = part.text.slice(0, left).replace(/[\ud800-\udbff]$/u, '');
      kept.push({ ...part, text: withNote(head.trimEnd(), note) });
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
  // No text on any page read: a scan, whose first pages are drawn.
  const { pageCount, pages, pageImages } = await extractPdf(bytes, limits.maxPdfPages, (texts) =>
    texts.every((text) => cleanDocumentText(text) === ''),
  );
  const parts = pages
    .map((text, i) => ({ position: i + 1, text: cleanDocumentText(text) }))
    .filter(({ text }) => text !== '');
  if (parts.length === 0) {
    return {
      ok: true,
      kind: 'pdf-scanned',
      mediaType: MEDIA_TYPES.pdf,
      pages: pageCount,
      parts,
      pageImages: pageImages ?? [],
    };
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

/** The longest name of a sheet kept. */
const MAX_SHEET_NAME = 100;

function workbookParts({ sheets }: Workbook): ExtractedPart[] {
  return sheets.map((sheet, i) => ({
    position: i + 1,
    // On one visible line; a sheet without a name is named by its place.
    title: shortened(cleanLine(sheet.name), MAX_SHEET_NAME) || `Feuille ${String(i + 1)}`,
    text: cleanDocumentText(sheetMarkdown(sheet)),
  }));
}

/** A Word document, an Excel or an OpenDocument workbook; any other archive is `unsupported`. */
async function extractArchive(zip: ZipArchive): Promise<Extraction> {
  const kind = officeKind(zip);
  if (kind === 'word') {
    const { text, pages } = await extractWord(zip);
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

/** A count of pages or sheets worth giving: at least one, at most MAX_DOCUMENT_COUNT. */
function plausible(count: number | undefined): count is number {
  return count !== undefined && count >= 1 && count <= MAX_DOCUMENT_COUNT;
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
      return extractArchive(zip);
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
    const { pages, sheets, ...read } = extraction;
    return {
      ...read,
      ...(plausible(pages) ? { pages } : {}),
      ...(plausible(sheets) ? { sheets } : {}),
      parts: capText(extraction.parts, limits.maxTextLength),
    };
  } catch (error) {
    return { ok: false, reason: error instanceof DocumentError ? error.reason : 'unreadable' };
  }
}
