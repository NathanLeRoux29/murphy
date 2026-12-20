import type { DocumentKind } from '@murphy/shared';

import type { DocumentFailure } from './errors.js';

// What the server and the extraction process share: the bounds, the types served, the shape of
// an answer. Nothing here loads a reader of documents: the server imports it, and the server's
// bundle holds none of their packages (they are in `dist/document-extractor.mjs`).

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

/**
 * The most pages or sheets a document is believed to have: a count it claims beyond this (in a
 * header nothing checks) is left out, its text still read.
 */
export const MAX_DOCUMENT_COUNT = 100_000;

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

export type MediaType = (typeof MEDIA_TYPES)[keyof typeof MEDIA_TYPES];

/**
 * What a document served with each type may be, and the format its bytes have (`sniffDocument`):
 * an answer of the extraction process that says otherwise is not believed.
 */
export const MEDIA_TYPE_READINGS: Record<
  MediaType,
  { kinds: readonly DocumentKind[]; format: 'pdf' | 'zip' | 'text' }
> = {
  [MEDIA_TYPES.pdf]: { kinds: ['pdf', 'pdf-scanned'], format: 'pdf' },
  [MEDIA_TYPES.docx]: { kinds: ['word'], format: 'zip' },
  [MEDIA_TYPES.xlsx]: { kinds: ['sheet'], format: 'zip' },
  [MEDIA_TYPES.ods]: { kinds: ['sheet'], format: 'zip' },
  [MEDIA_TYPES.csv]: { kinds: ['sheet'], format: 'text' },
  [MEDIA_TYPES.tsv]: { kinds: ['sheet'], format: 'text' },
  [MEDIA_TYPES.text]: { kinds: ['text'], format: 'text' },
  [MEDIA_TYPES.markdown]: { kinds: ['text'], format: 'text' },
};

/**
 * A part of a document's text, found and read apart: a page of a PDF (from 1), a sheet of a
 * workbook (from 1, with its name), or the whole text of the others (1).
 */
export interface ExtractedPart {
  position: number;
  title?: string | undefined;
  text: string;
}

/**
 * The picture of a page of a scan (from 1), as the extraction process draws it: a JPEG, its long
 * side within RENDERED_PAGE_SIDE (rendering.ts). Checked again by the server before it is kept.
 */
export interface ExtractedPageImage {
  position: number;
  width: number;
  height: number;
  data: Uint8Array;
}

/** What the extraction process answers: the document read, or why it cannot be. */
export type Extraction =
  | {
      ok: true;
      kind: DocumentKind;
      mediaType: MediaType;
      /** A PDF's pages (all, read or not), those Word counted. */
      pages?: number | undefined;
      /** A workbook's sheets (all, read or not). */
      sheets?: number | undefined;
      parts: ExtractedPart[];
      /** A scanned PDF's first pages, drawn: those with a picture, in order. */
      pageImages?: ExtractedPageImage[] | undefined;
    }
  | { ok: false; reason: DocumentFailure };
