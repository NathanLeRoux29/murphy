// The process that reads a document: forked by the document extraction (extraction.ts), so that
// a document built to be slow, huge or harmful never blocks, nor crashes, the server. It always
// runs from its bundle, `dist/document-extractor.mjs`, its packages included (see
// tsdown.config.ts): the one file the process may read.
import type { Extraction } from './bounds.js';
import { extractDocument } from './extract.js';

/** What the extraction sends the process: the bytes of the document, and its name. */
export interface DocumentJob {
  bytes: Uint8Array;
  name: string;
}

function isJob(data: unknown): data is DocumentJob {
  const job = data as Partial<DocumentJob> | null;
  return job?.bytes instanceof Uint8Array && typeof job.name === 'string';
}

/** The answer to a message: the document read, or why it cannot be. */
export async function answer(job: unknown): Promise<Extraction> {
  return isJob(job) ? extractDocument(job.bytes, job.name) : { ok: false, reason: 'unreadable' };
}

// Only when run as the entry of the forked process: a test that imports this module starts
// nothing. One document, one answer, then the process ends.
if (import.meta.main) {
  process.once('message', (job: unknown) => {
    void answer(job).then((extraction) => {
      process.send?.(extraction, () => {
        process.disconnect();
      });
    });
  });
}
