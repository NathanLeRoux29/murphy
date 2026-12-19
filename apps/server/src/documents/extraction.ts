import { fileURLToPath } from 'node:url';

import { documentKindSchema } from '@murphy/shared';
import { z } from 'zod';

import { createTurns, runSandboxed, sandboxExecArgv, type SandboxLog } from '../sandbox.js';
// Bounds and types only: the readers of documents, and their packages, are never loaded here.
import { EXTRACTION_LIMITS, type Extraction } from './bounds.js';
import type { DocumentJob } from './extractor.js';

/** The memory of the process that reads a document (old generation of its heap). */
export const DOCUMENT_EXTRACTOR_MEMORY_MB = 512;

/**
 * The resident memory of that process, all of it (Buffers and zlib included, which the bound of
 * its heap does not see): past this, it is killed and the document refused as too complex.
 */
export const DOCUMENT_EXTRACTOR_RSS_MB = 768;

/** How long a document may take to be read: past this, it is refused as too complex. */
export const DOCUMENT_EXTRACTION_TIMEOUT_MS = 60_000;

/** How many documents are read at once, across the whole server: the others wait their turn. */
export const MAX_CONCURRENT_DOCUMENT_EXTRACTIONS = 2;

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

const EXEC_ARGV = sandboxExecArgv(EXTRACTOR, DOCUMENT_EXTRACTOR_MEMORY_MB);

/** A count of pages or sheets, as a document may have. */
const countSchema = z.int().min(1).max(1_000_000);

/**
 * What the process may answer, checked: it read what came from outside, and what it says is no
 * more trusted than that. A text a little longer than the limit, for the notes added.
 */
const extractionSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    kind: documentKindSchema,
    mediaType: z.string().max(100),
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
  }),
  z.object({
    ok: z.literal(false),
    reason: z.enum(['unsupported', 'password', 'unreadable', 'too_complex']),
  }),
]);

export interface DocumentExtractor {
  /**
   * Reads a document in a process of its own: its kind, pages or sheets, and the text of its
   * parts; or why it cannot be read. Never throws.
   */
  extract(bytes: Uint8Array, name: string): Promise<Extraction>;
}

/** A turn among MAX_CONCURRENT_DOCUMENT_EXTRACTIONS, shared by every extractor of the server. */
const takeTurn = createTurns(MAX_CONCURRENT_DOCUMENT_EXTRACTIONS);

/** Never aborts: a turn is always waited for, each extraction before it being bounded in time. */
const NEVER = new AbortController().signal;

/**
 * Reads documents in processes of their own (see `runSandboxed`): bounded memory (heap and
 * resident, `maxRssMb`), an empty
 * environment, read access to the bundle alone, killed after `timeoutMs`. A process killed for
 * its time, or that ends without an answer (out of memory, say), refuses the document as too
 * complex; an answer that is not one, as unreadable. The log says how a process ended, never
 * what it read.
 */
export function createDocumentExtractor(
  log: SandboxLog,
  options: { timeoutMs?: number; maxRssMb?: number } = {},
): DocumentExtractor {
  const timeoutMs = options.timeoutMs ?? DOCUMENT_EXTRACTION_TIMEOUT_MS;
  const maxRssMb = options.maxRssMb ?? DOCUMENT_EXTRACTOR_RSS_MB;
  return {
    async extract(bytes, name) {
      const free = await takeTurn(NEVER);
      try {
        const job: DocumentJob = { bytes, name };
        const reply = await runSandboxed({
          file: EXTRACTOR,
          execArgv: EXEC_ARGV,
          job,
          signal: AbortSignal.timeout(timeoutMs),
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
        // The time is up: the process is already killed.
        log.warn({ timeoutMs }, 'document extraction timed out');
        return { ok: false, reason: 'too_complex' };
      } finally {
        free();
      }
    },
  };
}
