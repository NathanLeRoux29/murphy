import { fileURLToPath } from 'node:url';

import {
  createTurns,
  killLiveSandboxes,
  runSandboxed,
  sandboxExecArgv,
  type SandboxLog,
} from '../sandbox.js';

// Types only: the extraction's code, and its packages, are never loaded by the server itself.
import type { ExtractJob, RawArticle } from './extractor.js';
import { cleanText, cleanTitle } from './pageText.js';

/** Past this many elements, the page is not gone through. */
export const MAX_ELEMENTS = 20_000;

/** The memory of the process that goes through a page (old generation of its heap). */
export const EXTRACTOR_MEMORY_MB = 256;

/** Its resident memory, all of it (Buffers included): past this, it is killed (see `maxRssMb`). */
export const EXTRACTOR_RSS_MB = 512;

/**
 * How many pages are gone through at once, across the whole server (every extractor shares the
 * turns: the limit is on the machine's memory and processors): the others wait their turn.
 */
export const MAX_CONCURRENT_EXTRACTIONS = 2;

/**
 * The extraction, bundled with its packages into one file by tsdown: `dist/extractor.mjs`, next
 * to `server.js` once built, and found from the sources too (tests, tsx), which build it first.
 * One file is all the process may read.
 */
const EXTRACTOR = fileURLToPath(
  new URL(
    import.meta.url.endsWith('.ts') ? '../../dist/extractor.mjs' : './extractor.mjs',
    import.meta.url,
  ),
);

/** The process may read its own file, and nothing else: see `sandboxExecArgv`. */
const EXEC_ARGV = sandboxExecArgv(EXTRACTOR, EXTRACTOR_MEMORY_MB);

/** The text of an article: cleaned, cut, and whether it was. */
interface Article {
  title: string;
  text: string;
  truncated: boolean;
}

/** Where the extraction reports a process that failed: the server's log (pino). */
export type ExtractionLog = SandboxLog;

export interface Extractor {
  extractArticle(html: string, signal: AbortSignal): Promise<Article | null>;
}

/** Kills every extraction process still running: the server exits, they would outlive it. */
export const killLiveExtractions = killLiveSandboxes;

/**
 * How many tags the HTML may open: each `<` followed by a letter, comments and scripts included,
 * counted in one pass and no further than `max + 1`. Only a coarse filter, run before anything is
 * parsed: the parser can build far more elements than the tags written (2 000 `<i>` and 8 000
 * `<div>` make millions through the reconstruction of formatting elements), and a page of
 * entities alone can exhaust the memory. The real bounds are those of the extraction process:
 * its memory, the page's deadline, and its turn.
 */
export function countOpeningTags(html: string, max: number): number {
  let count = 0;
  for (let at = html.indexOf('<'); at !== -1 && count <= max; at = html.indexOf('<', at + 1)) {
    const next = html.charCodeAt(at + 1) | 0x20;
    if (next >= 0x61 && next <= 0x7a) count += 1;
  }
  return count;
}

/** A turn among MAX_CONCURRENT_EXTRACTIONS, shared by every extractor of the server. */
const takeTurn = createTurns(MAX_CONCURRENT_EXTRACTIONS);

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
      if (countOpeningTags(html, MAX_ELEMENTS) > MAX_ELEMENTS) return null;
      const free = await takeTurn(signal);
      try {
        return await runExtraction({ html, maxElements: MAX_ELEMENTS }, signal, log);
      } finally {
        free();
      }
    },
  };
}

async function runExtraction(
  job: ExtractJob,
  signal: AbortSignal,
  log: ExtractionLog,
): Promise<Article | null> {
  const reply = await runSandboxed({
    file: EXTRACTOR,
    execArgv: EXEC_ARGV,
    job,
    signal,
    log,
    failureMessage: 'page extraction process failed',
    maxRssMb: EXTRACTOR_RSS_MB,
  });
  return isRawArticle(reply) ? cleanArticle(reply) : null;
}

function isRawArticle(reply: unknown): reply is RawArticle {
  const article = reply as Partial<RawArticle> | null;
  return typeof article?.title === 'string' && typeof article.text === 'string';
}

function cleanArticle(raw: RawArticle): Article | null {
  const { text, truncated } = cleanText(raw.text);
  return text === '' ? null : { title: cleanTitle(raw.title), text, truncated };
}
