import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Types only: the extraction's code, and its packages, are never loaded by the server itself.
import type { ExtractJob, RawArticle } from './extractor.js';

/** The longest title kept, in UTF-16 code units. */
export const MAX_TITLE_LENGTH = 200;

/** The longest text kept, in UTF-16 code units: a few pages of an article. */
export const MAX_TEXT_LENGTH = 8_000;

/** The memory of the process that goes through a page (old generation of its heap). */
export const EXTRACTOR_MEMORY_MB = 256;

/**
 * The extraction's file: next to this module in the sources (tests, tsx), where Node runs the
 * TypeScript as is; next to `server.js` once built, tsdown emitting it as its own entry.
 */
const EXTRACTOR = fileURLToPath(
  new URL(import.meta.url.endsWith('.ts') ? './extractor.ts' : './extractor.js', import.meta.url),
);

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

/** The text of an article: cleaned, cut, and whether it was. */
interface Article {
  title: string;
  text: string;
  truncated: boolean;
}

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

/**
 * The main text of an HTML page, or `null` when it has none. The work happens in a process of
 * its own, so that a page built to be slow or huge never blocks the server. Not a worker
 * thread: V8 sometimes aborts the whole process when a worker reaches its heap limit, and a
 * page could then kill the server. The process gets bounded memory and an empty environment
 * (no secret of the server); it is killed as soon as the signal aborts (the page's deadline, or
 * the caller), the promise then rejecting with the signal's reason. A process that fails, out
 * of memory or otherwise, finds nothing.
 */
export function extractArticle(html: string, signal: AbortSignal): Promise<Article | null> {
  if (signal.aborted) return Promise.reject(signal.reason as Error);
  return new Promise((resolve, reject) => {
    const child = fork(EXTRACTOR, [], {
      env: {},
      execArgv: [`--max-old-space-size=${String(EXTRACTOR_MEMORY_MB)}`],
      // Its output, a crash report included, never reaches the server's log.
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let settled = false;
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      child.kill('SIGKILL');
      finish();
    };
    const onAbort = (): void => {
      settle(() => {
        reject(signal.reason as Error);
      });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    child.once('message', (raw: RawArticle | null) => {
      settle(() => {
        resolve(raw === null ? null : cleanArticle(raw));
      });
    });
    // Out of memory, killed, or any other end without an answer.
    child.once('exit', () => {
      settle(() => {
        resolve(null);
      });
    });
    const job: ExtractJob = { html };
    child.send(job);
  });
}

function cleanArticle(raw: RawArticle): Article | null {
  const { text, truncated } = cleanText(raw.text);
  return text === '' ? null : { title: cleanTitle(raw.title), text, truncated };
}

/** Cut at `max` code units, without leaving half of a surrogate pair. */
function cut(text: string, max: number): string {
  const head = text.slice(0, max);
  return /[\ud800-\udbff]$/.test(head) ? head.slice(0, -1) : head;
}

/**
 * One line of visible text: control characters and line breaks become spaces; format characters
 * (bidi overrides such as U+202E, zero-width space…), private use and unassigned ones are
 * removed, except the zero-width joiner and non-joiner, which scripts and emoji need.
 */
export function cleanTitle(title: string): string {
  const visible = title
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/[^\P{C}\u200c\u200d]/gu, '')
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
