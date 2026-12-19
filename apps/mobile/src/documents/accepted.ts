import {
  DOCUMENT_TOO_LARGE_MESSAGE,
  DOCUMENT_UNSUPPORTED_MESSAGE,
  MAX_DOCUMENT_BYTES,
} from '@murphy/shared';

const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const ODS = 'application/vnd.oasis.opendocument.spreadsheet';

/**
 * What the phone's document picker shows: PDF, texts (`.txt`, `.md`, `.csv`…), Word and
 * spreadsheets. Texts as a family: a phone names a Markdown file in more than one way.
 */
export const DOCUMENT_PICKER_TYPES: readonly string[] = Object.freeze([
  'application/pdf',
  'text/*',
  WORD,
  XLSX,
  ODS,
]);

/** A file chosen on the phone, or shared to Murphy: a copy the app may read, and what it is. */
export interface PickedFile extends DocumentCandidate {
  uri: string;
}

/** The extensions of the formats the server reads (its own check is by content). */
const EXTENSIONS: ReadonlySet<string> = new Set([
  'pdf',
  'txt',
  'md',
  'markdown',
  'docx',
  'docm',
  'dotx',
  'xlsx',
  'xlsm',
  'ods',
  'csv',
  'tsv',
]);

/** The media types of those formats, for a file whose name has no extension. */
const MEDIA_TYPES: ReadonlySet<string> = new Set([
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/x-markdown',
  'text/csv',
  'text/comma-separated-values',
  'text/tab-separated-values',
  WORD,
  XLSX,
  ODS,
]);

/** A file chosen on the phone, as far as the phone knows it. */
export interface DocumentCandidate {
  name: string;
  mimeType: string | null;
  /** In bytes; `null` when the phone does not say. */
  size: number | null;
}

/** The extension of a name, in lower case: `''` without any. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/**
 * Why a file cannot be sent, checked on the phone before anything leaves it (mockup of the
 * documents, section 7): its type (by extension, or by media type without one), then its weight.
 * `null` when it may go; the server checks the content again.
 */
export function documentRefusal({ name, mimeType, size }: DocumentCandidate): string | null {
  const accepted =
    EXTENSIONS.has(extensionOf(name)) ||
    (mimeType !== null && MEDIA_TYPES.has(mimeType.toLowerCase()));
  if (!accepted) return DOCUMENT_UNSUPPORTED_MESSAGE;
  if (size !== null && size > MAX_DOCUMENT_BYTES) return DOCUMENT_TOO_LARGE_MESSAGE;
  return null;
}
