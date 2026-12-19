import { cleanLine, MAX_DOCUMENT_NAME_LENGTH } from '@murphy/shared';
import { shortened } from '../text.js';

/**
 * What the bytes of a document say they are, before anything is parsed: a PDF, a ZIP archive
 * (Word, a spreadsheet, or neither: its parts tell, in the extraction process), a text in UTF-8,
 * an Office document protected by a password, nothing at all, or something else.
 */
export type Sniffed =
  | { format: 'pdf' }
  | { format: 'zip' }
  | { format: 'text'; flavor: TextFlavor }
  | { format: 'encrypted-office' }
  | { format: 'empty' }
  | { format: 'unknown' };

/** How a text is read: as it is, or as a table (CSV, TSV). Its name alone tells. */
export type TextFlavor = 'plain' | 'markdown' | 'csv' | 'tsv';

const PDF_SIGNATURE = [...Buffer.from('%PDF-', 'latin1')];

/**
 * How many bytes may come before `%PDF-`: some writers leave a few blanks, a NUL or a byte order
 * mark, and readers accept them. Anything else, or more, and it is not a PDF's head: a text that
 * quotes the signature stays a text.
 */
const PDF_SIGNATURE_WITHIN = 8;

/** Blanks, NUL, and the bytes of the UTF-8 byte order mark. */
const BEFORE_PDF_SIGNATURE = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20, 0xef, 0xbb, 0xbf]);

/** `%PDF-` at the head of the bytes, past a few blanks at most. */
function startsAsPdf(bytes: Uint8Array): boolean {
  for (let at = 0; at <= PDF_SIGNATURE_WITHIN && at < bytes.length; at += 1) {
    if (startsWith(bytes.subarray(at), PDF_SIGNATURE)) return true;
    if (!BEFORE_PDF_SIGNATURE.has(bytes[at] ?? -1)) return false;
  }
  return false;
}

const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];

/** The head of an OLE compound file: old Office documents, and the new ones once encrypted. */
const CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/** The stream an encrypted Office document keeps its content in, named in UTF-16 in the file. */
const ENCRYPTED_PACKAGE = Buffer.from('EncryptedPackage', 'utf16le');

const UTF8_BOM = [0xef, 0xbb, 0xbf];

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((byte, i) => bytes[i] === byte);
}

/**
 * Whether the bytes hold no control character but those of a text: tab, line feed, form feed and
 * carriage return. A binary file nearly always has some, NUL first.
 */
function onlyTextControls(bytes: Uint8Array): boolean {
  for (const byte of bytes) {
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0c && byte !== 0x0d) {
      return false;
    }
  }
  return true;
}

/** The text of valid UTF-8 bytes, its byte order mark left out; `undefined` otherwise. */
export function utf8Text(bytes: Uint8Array): string | undefined {
  try {
    // `fatal`: one byte that is not UTF-8 refuses the whole file, rather than a `�`.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** The extension of a name, in lower case, without its dot; `''` when it has none. */
function extensionOf(name: string): string {
  const match = /\.([^.\s]{1,10})$/u.exec(name);
  return match?.[1]?.toLowerCase() ?? '';
}

function flavorOf(name: string): TextFlavor {
  switch (extensionOf(name)) {
    case 'md':
    case 'markdown':
      return 'markdown';
    case 'csv':
      return 'csv';
    case 'tsv':
      return 'tsv';
    default:
      return 'plain';
  }
}

/**
 * What a document is, by its content: never by its name alone, which only tells how a text is
 * read (a `.csv` as a table).
 */
export function sniffDocument(bytes: Uint8Array, name: string): Sniffed {
  if (bytes.length === 0) return { format: 'empty' };
  if (startsAsPdf(bytes)) return { format: 'pdf' };
  if (startsWith(bytes, ZIP_SIGNATURE)) return { format: 'zip' };
  if (startsWith(bytes, CFB_SIGNATURE)) {
    const encrypted = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).includes(
      ENCRYPTED_PACKAGE,
    );
    return encrypted ? { format: 'encrypted-office' } : { format: 'unknown' };
  }
  const body = startsWith(bytes, UTF8_BOM) ? bytes.subarray(UTF8_BOM.length) : bytes;
  if (!onlyTextControls(body)) return { format: 'unknown' };
  const text = utf8Text(body);
  if (text === undefined) return { format: 'unknown' };
  if (text.trim() === '') return { format: 'empty' };
  return { format: 'text', flavor: flavorOf(name) };
}

/** The name of a document that comes without any. */
const DEFAULT_NAME = 'document';

/**
 * The name of a document, from the header that carries it (UTF-8, percent-encoded): kept to be
 * shown, never used for a path. The last part of a path only, on one visible line, at most
 * MAX_DOCUMENT_NAME_LENGTH characters, cut in the middle so that its extension stays;
 * `document` when nothing is left.
 */
export function documentName(header: string | string[] | undefined): string {
  if (typeof header !== 'string') return DEFAULT_NAME;
  let decoded: string;
  try {
    decoded = decodeURIComponent(header);
  } catch {
    // Not percent-encoded: a `%` of the name itself.
    decoded = header;
  }
  const last = decoded.split(/[/\\]/u).at(-1) ?? '';
  const name = cleanLine(last);
  if (name === '' || name === '.' || name === '..') return DEFAULT_NAME;
  if (Array.from(name).length <= MAX_DOCUMENT_NAME_LENGTH) return name;
  const extension = extensionOf(name);
  const suffix = extension === '' ? '' : `.${extension}`;
  const base = name.slice(0, name.length - suffix.length);
  return `${shortened(base, MAX_DOCUMENT_NAME_LENGTH - suffix.length)}${name.slice(base.length)}`;
}
