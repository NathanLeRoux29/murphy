import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as pdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';

import type { ExtractedPageImage } from './bounds.js';
import { DocumentError } from './errors.js';
import { drawPages } from './pageImages.js';
import { MAX_DECODED_PIXELS } from './rendering.js';

// PDF.js runs its « worker » in this very process, from the module bundled with it: no worker
// thread, nor any file to load (the extraction process may read its own file only).
(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = pdfWorker;

/**
 * Where PDF.js finds its decoders of pictures in black and white (CCITT, JBIG2) and JPEG 2000,
 * written in JavaScript (`*_nowasm_fallback.js`), loaded when a page draws such a picture:
 * `dist/pdfjs/`, copied next to the bundle (tsdown.config.ts), the extraction process allowed to
 * read them (extraction.ts); those of the package, from the sources.
 */
const PDFJS_DECODERS_URL = new URL(
  import.meta.url.endsWith('.ts') ? '../../node_modules/pdfjs-dist/wasm/' : './pdfjs/',
  import.meta.url,
).href;

/** A PDF's text: one entry per page read (an empty one for a page without text), and its pages. */
export interface PdfText {
  pageCount: number;
  pages: string[];
  /** A scan's first pages, drawn (`drawPages`). */
  pageImages?: ExtractedPageImage[];
}

/**
 * The text of the first `maxPages` pages of a PDF, read by PDF.js, line by line as it lays them
 * out; and when `scanned` finds it a scan by that text, the pictures of its first pages. Nothing
 * of the PDF runs: PDF.js 6 compiles nothing (no `eval`), runs no script nor XFA form, follows no
 * link, loads no font of the system, nor any WebAssembly (its decoders of pictures in JavaScript
 * instead); a picture that claims more than MAX_DECODED_PIXELS is left out before it is decoded.
 * A PDF that asks for a password is `password`; one PDF.js cannot open, `unreadable`.
 */
export async function extractPdf(
  bytes: Uint8Array,
  maxPages: number,
  scanned: (pages: readonly string[]) => boolean = () => false,
): Promise<PdfText> {
  const task = getDocument({
    // A copy: PDF.js takes the buffer it is given for itself.
    data: new Uint8Array(bytes),
    enableXfa: false,
    useWasm: false,
    useWorkerFetch: false,
    wasmUrl: PDFJS_DECODERS_URL,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    maxImageSize: MAX_DECODED_PIXELS,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
    // Its warnings would only go to an output nobody reads.
    verbosity: 0,
  });
  try {
    let document;
    try {
      document = await task.promise;
    } catch (error) {
      const name = (error as { name?: unknown } | null)?.name;
      throw new DocumentError(name === 'PasswordException' ? 'password' : 'unreadable');
    }
    const pages: string[] = [];
    let opened = 0;
    const read = Math.min(document.numPages, maxPages);
    for (let number = 1; number <= read; number += 1) {
      const text = await pageText(document, number);
      if (text !== undefined) opened += 1;
      pages.push(text ?? '');
    }
    // Not a page opened (or none at all): nothing says it is a scan, it is unreadable.
    if (opened === 0) throw new DocumentError('unreadable');
    if (!scanned(pages)) return { pageCount: document.numPages, pages };
    return { pageCount: document.numPages, pages, pageImages: await drawPages(document) };
  } finally {
    await task.destroy();
  }
}

type PdfDocument = Awaited<ReturnType<typeof getDocument>['promise']>;

/** The text of one page; `undefined` for a page PDF.js cannot open, the others still read. */
async function pageText(document: PdfDocument, number: number): Promise<string | undefined> {
  try {
    const page = await document.getPage(number);
    try {
      const content = await page.getTextContent();
      let text = '';
      for (const item of content.items) {
        if (!('str' in item)) continue;
        text += item.str;
        if (item.hasEOL) text += '\n';
      }
      return text.trim();
    } finally {
      page.cleanup();
    }
  } catch {
    return undefined;
  }
}
