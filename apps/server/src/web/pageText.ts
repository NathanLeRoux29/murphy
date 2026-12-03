import { withoutHiddenCharacters } from '@murphy/shared';

/** The longest title kept, in UTF-16 code units. */
export const MAX_TITLE_LENGTH = 200;

/** The longest text kept, in UTF-16 code units: a few pages of an article. */
export const MAX_TEXT_LENGTH = 8_000;

/** How far an HTML page may declare its charset in a meta tag (the HTML prescan). */
const META_PRESCAN_BYTES = 1024;

const CHARSET_PARAMETER = /;\s*charset\s*=\s*"?([^";\s]+)/i;
const META_CHARSET = /<meta\b[^>]*?charset\s*=\s*["']?\s*([^\s"'/>;]+)/i;

/** Byte order marks, which override any declared charset. */
const BYTE_ORDER_MARKS: readonly (readonly [readonly number[], string])[] = [
  [[0xef, 0xbb, 0xbf], 'utf-8'],
  [[0xff, 0xfe], 'utf-16le'],
  [[0xfe, 0xff], 'utf-16be'],
];

/** The media type of a `Content-Type` header, lowercased, without its parameters. */
export function mediaType(contentType: string): string {
  return (contentType.split(';', 1)[0] ?? '').trim().toLowerCase();
}

/**
 * The body as text, in the charset the HTML standard would pick, simplified: a byte order mark;
 * else the charset of the `Content-Type` header; else, for HTML, of a meta tag in the first bytes
 * (UTF-16 there meaning UTF-8); else UTF-8 if the bytes are valid UTF-8, Windows-1252 otherwise.
 * An unknown charset counts as none.
 */
export function decodeBody(bytes: Uint8Array, contentType: string): string {
  const declared =
    byteOrderMark(bytes) ??
    encodingOf(CHARSET_PARAMETER.exec(contentType)?.[1]) ??
    (mediaType(contentType) === 'text/html' ? metaEncoding(bytes) : undefined);
  if (declared !== undefined) return new TextDecoder(declared).decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function byteOrderMark(bytes: Uint8Array): string | undefined {
  return BYTE_ORDER_MARKS.find(([mark]) => mark.every((byte, i) => bytes[i] === byte))?.[1];
}

/** The encoding a charset label names, or `undefined` for an unknown one. */
function encodingOf(label: string | undefined): string | undefined {
  if (label === undefined) return undefined;
  try {
    return new TextDecoder(label).encoding;
  } catch {
    return undefined;
  }
}

function metaEncoding(bytes: Uint8Array): string | undefined {
  const head = new TextDecoder('windows-1252').decode(bytes.subarray(0, META_PRESCAN_BYTES));
  const encoding = encodingOf(META_CHARSET.exec(head)?.[1]);
  // A page that could read its own meta tag in ASCII is not UTF-16.
  return encoding?.startsWith('utf-16') === true ? 'utf-8' : encoding;
}

/** Cut at `max` code units, without leaving half of a surrogate pair. */
function cut(text: string, max: number): string {
  const head = text.slice(0, max);
  return /[\ud800-\udbff]$/.test(head) ? head.slice(0, -1) : head;
}

/**
 * One line of visible text, as a source's title must be (`isVisibleText`): control characters
 * and line breaks become spaces, and so do the blank fillers; the other hidden characters (bidi
 * overrides such as U+202E, zero-width space, variation selectors but the emoji one…) are
 * removed (`withoutHiddenCharacters`).
 */
export function cleanTitle(title: string): string {
  const visible = withoutHiddenCharacters(title.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' '))
    .replace(/\s+/g, ' ')
    .trim();
  return cut(visible, MAX_TITLE_LENGTH).trimEnd();
}

/**
 * Paragraphs of plain text: control, format (bidi…), private use and unassigned characters are
 * removed, line breaks and the zero-width joiner and non-joiner kept; spaces collapse, lines are
 * trimmed, at most one blank line in a row. Cut at MAX_TEXT_LENGTH, saying so.
 */
export function cleanText(text: string): { text: string; truncated: boolean } {
  const visible = text
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/[^\P{C}\n\t\u200c\u200d]/gu, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (visible.length <= MAX_TEXT_LENGTH) return { text: visible, truncated: false };
  return { text: cut(visible, MAX_TEXT_LENGTH).trimEnd(), truncated: true };
}
