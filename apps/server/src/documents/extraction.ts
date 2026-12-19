import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { documentKindSchema } from '@murphy/shared';
import { z } from 'zod';

import {
  createTurns,
  runSandboxed,
  sandboxExecArgv,
  TurnsFullError,
  type SandboxLog,
} from '../sandbox.js';
// Bounds and types only: the readers of documents, and their packages, are never loaded here.
import {
  EXTRACTION_LIMITS,
  MAX_DOCUMENT_COUNT,
  MEDIA_TYPE_READINGS,
  MEDIA_TYPES,
  type Extraction,
} from './bounds.js';
import type { DocumentJob } from './extractor.js';
import { MAX_RENDERED_PAGE_BYTES, MAX_RENDERED_PAGES, RENDERED_PAGE_SIDE } from './rendering.js';

/** The memory of the process that reads a document (old generation of its heap). */
export const DOCUMENT_EXTRACTOR_MEMORY_MB = 512;

/**
 * The resident memory of that process, all of it (Buffers and zlib included, which the bound of
 * its heap does not see): past this, it is killed and the document refused as too complex.
 */
export const DOCUMENT_EXTRACTOR_RSS_MB = 768;

/**
 * How long a document may take to be read, its wait for a turn included: past this, it is
 * refused as too complex while read, and answered busy while it still waited its turn.
 */
export const DOCUMENT_EXTRACTION_TIMEOUT_MS = 60_000;

/** How many documents are read at once, across the whole server: the others wait their turn. */
export const MAX_CONCURRENT_DOCUMENT_EXTRACTIONS = 2;

/**
 * How many documents may wait their turn: the next ones are refused at once (`busy`), rather than
 * held in memory, each up to 20 MiB, behind readings of a minute each.
 */
export const MAX_WAITING_DOCUMENT_EXTRACTIONS = 4;

/**
 * The extraction, bundled with its packages into one file by tsdown: `dist/document-extractor.mjs`,
 * next to `server.js` once built, and found from the sources too (tests, tsx), which build it
 * first. One file is all the process may read.
 */
const EXTRACTOR = fileURLToPath(
  new URL(
    import.meta.url.endsWith('.ts')
      ? '../../dist/document-extractor.mjs'
      : './document-extractor.mjs',
    import.meta.url,
  ),
);

/**
 * PDF.js's decoders of pictures in black and white (CCITT, JBIG2) and JPEG 2000, written in
 * JavaScript, copied next to the bundle (`dist/pdfjs/`, tsdown.config.ts): loaded by the process
 * when a scanned page draws such a picture, the only other files it may read.
 */
const PDFJS_DECODERS = ['jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js'].map((name) =>
  path.join(path.dirname(EXTRACTOR), 'pdfjs', name),
);

const EXEC_ARGV = sandboxExecArgv(EXTRACTOR, DOCUMENT_EXTRACTOR_MEMORY_MB, PDFJS_DECODERS);

/** A count of pages or sheets, as a document may have. */
const countSchema = z.int().min(1).max(MAX_DOCUMENT_COUNT);

/** A side of the picture of a page. */
const sideSchema = z.int().min(1).max(RENDERED_PAGE_SIDE);

/** The pictures of a scan's first pages: each within its bounds, in order, each page once. */
const pageImagesSchema = z
  .array(
    z.object({
      position: z.int().min(1).max(MAX_RENDERED_PAGES),
      width: sideSchema,
      height: sideSchema,
      data: z.instanceof(Uint8Array).refine((data) => data.length <= MAX_RENDERED_PAGE_BYTES),
    }),
  )
  .max(MAX_RENDERED_PAGES)
  .refine((pages) =>
    pages.every((page, i) => i === 0 || page.position > (pages[i - 1]?.position ?? 0)),
  );

/**
 * What the process may answer, checked: it read what came from outside, and what it says is no
 * more trusted than that. Its type is one the server serves, its kind one that type may be. A
 * text a little longer than the limit, for the notes added.
 */
const extractionSchema = z
  .discriminatedUnion('ok', [
    z.object({
      ok: z.literal(true),
      kind: documentKindSchema,
      mediaType: z.enum(Object.values(MEDIA_TYPES)),
      pages: countSchema.optional(),
      sheets: countSchema.optional(),
      parts: z
        .array(
          z.object({
            position: z.int().min(1).max(1_000_000),
            title: z.string().max(1000).optional(),
            text: z.string().max(EXTRACTION_LIMITS.maxTextLength + 1000),
          }),
        )
        .max(EXTRACTION_LIMITS.maxPdfPages),
      pageImages: pageImagesSchema.optional(),
    }),
    z.object({
      ok: z.literal(false),
      reason: z.enum(['unsupported', 'password', 'unreadable', 'too_complex']),
    }),
  ])
  // The kind must be one its type may be: a PDF is not a Word document. Only a scan has its
  // pages drawn.
  .refine(
    (extraction) =>
      !extraction.ok ||
      (MEDIA_TYPE_READINGS[extraction.mediaType].kinds.includes(extraction.kind) &&
        (extraction.pageImages === undefined || extraction.kind === 'pdf-scanned')),
  );

/** What the server makes of a document: read, refused, or not read yet, too many waiting. */
export type DocumentExtraction = Extraction | { ok: false; reason: 'busy' };

export interface DocumentExtractor {
  /**
   * Reads a document in a process of its own: its kind, pages or sheets, and the text of its
   * parts; or why it cannot be read; or `busy`, when too many documents wait their turn. Never
   * throws, but rejects with the reason of `signal` (the caller gave up) as soon as it aborts,
   * while waiting its turn as well.
   */
  extract(bytes: Uint8Array, name: string, signal?: AbortSignal): Promise<DocumentExtraction>;
}

/** A turn among MAX_CONCURRENT_DOCUMENT_EXTRACTIONS, shared by every extractor of the server. */
const takeTurn = createTurns(MAX_CONCURRENT_DOCUMENT_EXTRACTIONS, MAX_WAITING_DOCUMENT_EXTRACTIONS);

/** The caller never gives up. */
const NEVER = new AbortController().signal;

/**
 * Reads documents in processes of their own (see `runSandboxed`): bounded memory (heap and
 * resident, `maxRssMb`), an empty environment, read access to the bundle alone, killed
 * `timeoutMs` after the call, its wait for a turn included (busy, when its turn has not come
 * by then). A process killed for its time, or that ends without an answer (out of memory, say),
 * refuses the document as too complex; an answer that is not one, as unreadable. The log says
 * how a process ended, never what it read.
 */
export function createDocumentExtractor(
  log: SandboxLog,
  options: { timeoutMs?: number; maxRssMb?: number } = {},
): DocumentExtractor {
  const timeoutMs = options.timeoutMs ?? DOCUMENT_EXTRACTION_TIMEOUT_MS;
  const maxRssMb = options.maxRssMb ?? DOCUMENT_EXTRACTOR_RSS_MB;
  return {
    async extract(bytes, name, signal = NEVER) {
      // From the call on: the wait for a turn counts.
      const deadline = AbortSignal.timeout(timeoutMs);
      const stop = AbortSignal.any([signal, deadline]);
      let free: () => void;
      try {
        free = await takeTurn(stop);
      } catch (error) {
        // Too many before it, or its time out before its turn came: the server is busy, the
        // document is not too complex.
        if (error instanceof TurnsFullError) return { ok: false, reason: 'busy' };
        if (signal.aborted) throw signal.reason as Error;
        log.warn({ timeoutMs }, 'document extraction waited too long for its turn');
        return { ok: false, reason: 'busy' };
      }
      try {
        const job: DocumentJob = { bytes, name };
        const reply = await runSandboxed({
          file: EXTRACTOR,
          execArgv: EXEC_ARGV,
          job,
          signal: stop,
          log,
          failureMessage: 'document extraction process failed',
          // The bytes as they are, not as a JSON array of numbers.
          serialization: 'advanced',
          maxRssMb,
        });
        if (reply === undefined) return { ok: false, reason: 'too_complex' };
        const checked = extractionSchema.safeParse(reply);
        return checked.success ? checked.data : { ok: false, reason: 'unreadable' };
      } catch {
        if (signal.aborted) throw signal.reason as Error;
        // The time is up while it was read: the process is already killed.
        log.warn({ timeoutMs }, 'document extraction timed out');
        return { ok: false, reason: 'too_complex' };
      } finally {
        free();
      }
    },
  };
}
