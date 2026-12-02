import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';

/** The longest title kept, in UTF-16 code units. */
export const MAX_TITLE_LENGTH = 200;

/** The longest text kept, in UTF-16 code units: a few pages of an article. */
export const MAX_TEXT_LENGTH = 8_000;

/** How far an HTML page may declare its charset in a meta tag (the HTML prescan). */
const META_PRESCAN_BYTES = 1024;

const CHARSET_PARAMETER = /;\s*charset\s*=\s*"?([^";\s]+)/i;
const META_CHARSET = /<meta\b[^>]*?charset\s*=\s*["']?\s*([^\s"'/>;]+)/i;

/** The elements that end a line of text; `br` is handled on its own. */
const BLOCKS = [
  'address',
  'article',
  'aside',
  'blockquote',
  'dd',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'tr',
  'ul',
].join(',');

/** The part of a DOM element the text extraction uses. */
interface TextElement {
  querySelectorAll(selector: string): Iterable<{
    before(...nodes: string[]): void;
    after(...nodes: string[]): void;
    replaceWith(...nodes: string[]): void;
  }>;
  textContent: string | null;
}

/**
 * The body as text: in the charset of the `Content-Type` header, else, for HTML, of a meta tag
 * in its first bytes, else UTF-8. An unknown charset reads as UTF-8.
 */
export function decodeBody(bytes: Uint8Array, contentType: string): string {
  const label =
    CHARSET_PARAMETER.exec(contentType)?.[1] ??
    (isHtml(contentType) ? metaCharset(bytes) : undefined) ??
    'utf-8';
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(label);
  } catch {
    decoder = new TextDecoder('utf-8');
  }
  return decoder.decode(bytes);
}

function isHtml(contentType: string): boolean {
  return contentType.split(';', 1)[0]?.trim().toLowerCase() === 'text/html';
}

function metaCharset(bytes: Uint8Array): string | undefined {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, META_PRESCAN_BYTES));
  return META_CHARSET.exec(head)?.[1];
}

/**
 * The main text of an HTML page, found by Readability on a linkedom DOM: linkedom runs no
 * script and loads no resource, it only parses. Only text comes out, never HTML; `null` when
 * the page has none.
 */
export function extractArticle(html: string): { title: string; text: string } | null {
  let article: ReturnType<Readability['parse']>;
  try {
    const { document } = parseHTML(html);
    article = new Readability(document, { serializer: textOf }).parse();
  } catch {
    // Readability refuses a document without a root element (an empty page, for one).
    return null;
  }
  const text = cleanText(article?.content ?? '');
  if (text === '') return null;
  return { title: cleanTitle(article?.title ?? ''), text };
}

/** The text of an element of the article, with a line break around each block. */
function textOf(node: unknown): string {
  const element = node as TextElement;
  for (const br of element.querySelectorAll('br')) br.replaceWith('\n');
  for (const block of element.querySelectorAll(BLOCKS)) {
    block.before('\n\n');
    block.after('\n\n');
  }
  return element.textContent ?? '';
}

/** Cut at `max` code units, without leaving half of a surrogate pair. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  return /[\ud800-\udbff]$/.test(head) ? head.slice(0, -1) : head;
}

/**
 * One line of visible text: control characters and line breaks become spaces; format characters
 * (bidi overrides such as U+202E, zero-width…), private use and unassigned ones are removed.
 */
export function cleanTitle(title: string): string {
  const visible = title
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\p{C}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cut(visible, MAX_TITLE_LENGTH).trimEnd();
}

/**
 * Paragraphs of plain text: control, format (bidi…), private use and unassigned characters are
 * removed, line breaks kept; spaces collapse, lines are trimmed, at most one blank line in a row.
 */
export function cleanText(text: string): string {
  const visible = text
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/[^\P{C}\n\t]/gu, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return cut(visible, MAX_TEXT_LENGTH);
}
