import { type ChildProcess, fork } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Types only: the extraction's code, and its packages, are never loaded by the server itself.
import type { ExtractJob, RawArticle } from './extractor.js';
import { cleanText, cleanTitle } from './pageText.js';

/** Past this many elements, the page is not gone through. */
export const MAX_ELEMENTS = 20_000;

/** The memory of the process that goes through a page (old generation of its heap). */
export const EXTRACTOR_MEMORY_MB = 256;

/** How many pages are gone through at once: the others wait their turn. */
export const MAX_CONCURRENT_EXTRACTIONS = 2;

const FROM_SOURCES = import.meta.url.endsWith('.ts');

/**
 * The extraction's file: next to this module in the sources (tests, tsx), where Node runs the
 * TypeScript as is; next to `server.js` once built, tsdown emitting it as its own entry.
 */
const EXTRACTOR = fileURLToPath(
  new URL(FROM_SOURCES ? './extractor.ts' : './extractor.js', import.meta.url),
);

/**
 * What the process may read: its own directory, the server's `node_modules` (where Node resolves
 * its imports) and the one that holds the packages themselves, pnpm linking them from the root.
 */
const READABLE = [
  ...new Set([
    dirname(EXTRACTOR),
    fileURLToPath(
      new URL(FROM_SOURCES ? '../../node_modules' : '../node_modules', import.meta.url),
    ),
    packagesRoot(createRequire(import.meta.url).resolve('@mozilla/readability')),
  ]),
];

/**
 * Node's permission model: the process may read its code and nothing else; it may not write, nor
 * start a process or a worker, nor load a native addon.
 */
const EXEC_ARGV = [
  `--max-old-space-size=${String(EXTRACTOR_MEMORY_MB)}`,
  '--permission',
  ...READABLE.map((path) => `--allow-fs-read=${path}`),
];

/** Elements whose content the HTML parser reads as text: what they hold opens no element. */
const RAW_TEXT = new Set([
  'iframe',
  'noembed',
  'noframes',
  'noscript',
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
]);

const RAW_TEXT_END = /<\/(iframe|noembed|noframes|noscript|script|style|textarea|title|xmp)/gi;

const TAG_NAME = /[a-z][^\s/>]*/iy;

/** The text of an article: cleaned, cut, and whether it was. */
interface Article {
  title: string;
  text: string;
  truncated: boolean;
}

/** Where the extraction reports a process that failed: the server's log (pino). */
export interface ExtractionLog {
  warn(details: object, message: string): void;
}

export interface Extractor {
  extractArticle(html: string, signal: AbortSignal): Promise<Article | null>;
}

/** The processes running, killed with the server. */
const live = new Set<ChildProcess>();

/** How many extractions run, and those that wait their turn. */
let running = 0;
const waiting: (() => void)[] = [];

/** Kills every extraction process still running: the server exits, they would outlive it. */
export function killLiveExtractions(): void {
  for (const child of live) child.kill('SIGKILL');
}

process.on('exit', killLiveExtractions);

/** The `node_modules` folder that holds a resolved file: the first one on its path. */
function packagesRoot(file: string): string {
  const marker = '/node_modules/';
  return file.slice(0, file.indexOf(marker) + marker.length - 1);
}

/**
 * How many elements the HTML opens, counted in one pass, without parsing it: comments and the
 * content of `script`, `style` and the other raw text elements open none. A bound rather than an
 * exact count: the parser may imply a few more, or see fewer.
 */
export function countOpeningTags(html: string): number {
  let count = 0;
  let at = html.indexOf('<');
  while (at !== -1) {
    if (html.startsWith('<!--', at)) {
      const end = html.indexOf('-->', at + 4);
      if (end === -1) return count;
      at = html.indexOf('<', end + 3);
      continue;
    }
    TAG_NAME.lastIndex = at + 1;
    const name = TAG_NAME.exec(html)?.[0].toLowerCase();
    if (name !== undefined) {
      count += 1;
      if (name === 'plaintext') return count;
      if (RAW_TEXT.has(name)) {
        // Up to its own end tag: `</style>` does not end a script.
        RAW_TEXT_END.lastIndex = at + 1 + name.length;
        let end = RAW_TEXT_END.exec(html);
        while (end !== null && end[1]?.toLowerCase() !== name) end = RAW_TEXT_END.exec(html);
        if (end === null) return count;
        at = RAW_TEXT_END.lastIndex;
      }
    }
    at = html.indexOf('<', at + 1);
  }
  return count;
}

/**
 * Waits for a turn, at most MAX_CONCURRENT_EXTRACTIONS running at once; rejects with the signal's
 * reason if it aborts first, the turn then going to the next. Gives the function that frees it.
 */
function takeTurn(signal: AbortSignal): Promise<() => void> {
  return new Promise((resolve, reject) => {
    const start = (): void => {
      running += 1;
      let freed = false;
      resolve(() => {
        if (freed) return;
        freed = true;
        running -= 1;
        waiting.shift()?.();
      });
    };
    if (running < MAX_CONCURRENT_EXTRACTIONS) {
      start();
      return;
    }
    const onAbort = (): void => {
      waiting.splice(waiting.indexOf(turn), 1);
      reject(signal.reason as Error);
    };
    const turn = (): void => {
      signal.removeEventListener('abort', onAbort);
      start();
    };
    waiting.push(turn);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Goes through pages in processes of their own, so that a page built to be slow or huge never
 * blocks the server. Not worker threads: V8 sometimes aborts the whole process when a worker
 * reaches its heap limit, and a page could then kill the server.
 */
export function createExtractor(log: ExtractionLog): Extractor {
  return {
    /**
     * The main text of an HTML page, or `null` when it has none. A page of more than
     * MAX_ELEMENTS opening tags is not even parsed. Each process gets bounded memory, an empty
     * environment (no secret of the server) and read access to its code only; it is killed as
     * soon as the signal aborts (the page's deadline, or the caller), the promise then rejecting
     * with the signal's reason, while waiting its turn as well. A process that fails, out of
     * memory or otherwise, finds nothing, and the log says how it ended, never what it read.
     */
    async extractArticle(html, signal) {
      signal.throwIfAborted();
      if (countOpeningTags(html) > MAX_ELEMENTS) return null;
      const free = await takeTurn(signal);
      try {
        return await runExtraction({ html, maxElements: MAX_ELEMENTS }, signal, log);
      } finally {
        free();
      }
    },
  };
}

function runExtraction(
  job: ExtractJob,
  signal: AbortSignal,
  log: ExtractionLog,
): Promise<Article | null> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess | undefined;
    let settled = false;
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      if (child !== undefined) {
        live.delete(child);
        child.kill('SIGKILL');
      }
      finish();
    };
    const onAbort = (): void => {
      settle(() => {
        reject(signal.reason as Error);
      });
    };
    const fail = (details: object): void => {
      settle(() => {
        log.warn(details, 'page extraction process failed');
        resolve(null);
      });
    };
    const failWith = (error: unknown): void => {
      fail({ code: (error as NodeJS.ErrnoException | null)?.code });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      child = fork(EXTRACTOR, [], {
        env: {},
        execArgv: EXEC_ARGV,
        // Its output, a crash report included, never reaches the server's log.
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
    } catch (error) {
      failWith(error);
      return;
    }
    live.add(child);
    // Could not start (EAGAIN, ENOMEM…), or could not be sent the page: without a listener,
    // Node would throw, and the server end.
    child.on('error', failWith);
    child.once('message', (reply: unknown) => {
      settle(() => {
        resolve(isRawArticle(reply) ? cleanArticle(reply) : null);
      });
    });
    // `close` rather than `exit`: an answer may still be on its way when the process exits.
    child.once('close', (code: number | null, signalCode: NodeJS.Signals | null) => {
      fail({ code, signal: signalCode });
    });
    try {
      child.send(job, (error) => {
        if (error !== null) failWith(error);
      });
    } catch (error) {
      // No channel to send it on, or the channel already closed.
      failWith(error);
    }
  });
}

function isRawArticle(reply: unknown): reply is RawArticle {
  const article = reply as Partial<RawArticle> | null;
  return typeof article?.title === 'string' && typeof article.text === 'string';
}

function cleanArticle(raw: RawArticle): Article | null {
  const { text, truncated } = cleanText(raw.text);
  return text === '' ? null : { title: cleanTitle(raw.title), text, truncated };
}
