import { cleanJpeg } from '../photos/jpeg.js';
import { createTurns, runSandboxedCommand, TurnsFullError, type SandboxLog } from '../sandbox.js';

/**
 * The pages of a scanned PDF rendered as pictures, read by the model as photos: the first ones,
 * the others counted only (Murphy says it read these alone).
 */
export const MAX_RENDERED_PAGES = 10;

/** The long side of a rendered page, in pixels: that of the photos the app sends. */
export const RENDERED_PAGE_SIDE = 1600;

/** The quality of the JPEG of a page, as the app's photos (0.8). */
const RENDERED_PAGE_QUALITY = 80;

/** The heaviest JPEG of a page: a page 1600 px high weighs far less. */
const MAX_RENDERED_PAGE_BYTES = 4 * 1024 * 1024;

/** The resident memory of the program that renders a page: past this, it is killed. */
export const PAGE_RENDERER_RSS_MB = 512;

/** How long the pages of a PDF may take to be rendered, its wait for a turn included. */
export const PAGE_RENDERING_TIMEOUT_MS = 60_000;

/**
 * One PDF rendered at a time across the whole server, beside the readings of documents and pages
 * (`deploy/compose.yaml` bounds them all together), and a few waiting: the next ones are busy.
 */
const MAX_CONCURRENT_PAGE_RENDERINGS = 1;
export const MAX_WAITING_PAGE_RENDERINGS = 4;

/**
 * pdftoppm, of poppler (`poppler-utils` in the server's image), where Debian and Ubuntu put it:
 * the program runs without `PATH`.
 */
const PDFTOPPM = '/usr/bin/pdftoppm';

/** A page rendered: its place (from 1), its size, and its JPEG, without any metadata. */
export interface RenderedPage {
  position: number;
  width: number;
  height: number;
  data: Buffer;
}

/** The pages rendered, or why none could be; `busy` when too many PDFs wait their turn. */
export type PageRendering =
  | { ok: true; pages: RenderedPage[] }
  | { ok: false; reason: 'busy' | 'unreadable' | 'too_complex' };

export interface PageRenderer {
  /**
   * Renders the first MAX_RENDERED_PAGES pages of a PDF (as many as `pageCount` says it has,
   * all of the first ten when it is unknown). A page that cannot be rendered stops there, the
   * pages before it kept; the first one refuses the PDF: unreadable, or too complex past its
   * memory or its time. Never throws, but rejects with the reason of `signal` (the caller gave
   * up) as soon as it aborts.
   */
  renderPages(
    pdf: Uint8Array,
    pageCount: number | undefined,
    signal?: AbortSignal,
  ): Promise<PageRendering>;
}

/** A turn among MAX_CONCURRENT_PAGE_RENDERINGS, shared by every renderer of the server. */
const takeTurn = createTurns(MAX_CONCURRENT_PAGE_RENDERINGS, MAX_WAITING_PAGE_RENDERINGS);

/** The caller never gives up. */
const NEVER = new AbortController().signal;

/**
 * pdftoppm for one page: the PDF read on stdin (`-`), the JPEG written on stdout (`-singlefile`
 * and no output name), its long side scaled to RENDERED_PAGE_SIDE whatever the size of the page.
 */
function pdftoppmArgs(page: number): string[] {
  const number = String(page);
  return [
    '-f',
    number,
    '-l',
    number,
    '-singlefile',
    '-jpeg',
    '-jpegopt',
    `quality=${String(RENDERED_PAGE_QUALITY)}`,
    '-scale-to',
    String(RENDERED_PAGE_SIDE),
    '-',
  ];
}

/**
 * Renders the pages of scanned PDFs with pdftoppm (poppler), one program per page, run by
 * `runSandboxedCommand`: no environment, its resident memory bounded (`maxRssMb`), killed
 * `timeoutMs` after the call. Each JPEG is copied without its metadata (`cleanJpeg`, as the
 * photos). The log says how a program ended, never what it read.
 */
export function createPageRenderer(
  log: SandboxLog,
  options: { command?: string; timeoutMs?: number; maxRssMb?: number } = {},
): PageRenderer {
  const command = options.command ?? PDFTOPPM;
  const timeoutMs = options.timeoutMs ?? PAGE_RENDERING_TIMEOUT_MS;
  const maxRssMb = options.maxRssMb ?? PAGE_RENDERER_RSS_MB;
  return {
    async renderPages(pdf, pageCount, signal = NEVER) {
      const deadline = AbortSignal.timeout(timeoutMs);
      const stop = AbortSignal.any([signal, deadline]);
      let free: () => void;
      try {
        free = await takeTurn(stop);
      } catch (error) {
        if (error instanceof TurnsFullError) return { ok: false, reason: 'busy' };
        if (signal.aborted) throw signal.reason as Error;
        log.warn({ timeoutMs }, 'page rendering waited too long for its turn');
        return { ok: false, reason: 'busy' };
      }
      const pages: RenderedPage[] = [];
      const ended = (reason: 'unreadable' | 'too_complex'): PageRendering =>
        pages.length === 0 ? { ok: false, reason } : { ok: true, pages };
      try {
        const count = Math.min(MAX_RENDERED_PAGES, pageCount ?? MAX_RENDERED_PAGES);
        for (let position = 1; position <= count; position += 1) {
          let result;
          try {
            result = await runSandboxedCommand({
              command,
              args: pdftoppmArgs(position),
              input: pdf,
              signal: stop,
              log,
              failureMessage: 'page rendering process failed',
              maxRssMb,
              maxOutputBytes: MAX_RENDERED_PAGE_BYTES,
            });
          } catch {
            if (signal.aborted) throw signal.reason as Error;
            log.warn({ timeoutMs }, 'page rendering timed out');
            return ended('too_complex');
          }
          // Killed (memory, output), or could not start.
          if (result === undefined) return ended('too_complex');
          // pdftoppm says why it failed on its error output, which is not read: a page it cannot
          // render, or past the last one.
          if (result.code !== 0) return ended('unreadable');
          const checked = cleanJpeg(result.output, RENDERED_PAGE_SIDE);
          if (!checked.ok) return ended('unreadable');
          pages.push({
            position,
            width: checked.width,
            height: checked.height,
            data: checked.data,
          });
        }
        return ended('unreadable');
      } finally {
        free();
      }
    },
  };
}
