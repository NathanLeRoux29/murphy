// The pictures of a scanned PDF's pages, drawn by the extraction process (pdf.ts) from the PDF it
// already opened: the pictures each page draws, as PDF.js decodes them, put together and
// brought down to the size of a photo, then written as JPEG. Nothing here runs in the server.
import encodeJpeg from 'jpeg-js/lib/encoder.js';
import {
  AnnotationMode,
  OPS,
  type PDFDocumentProxy,
  type PDFPageProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs';

import type { ExtractedPageImage } from './bounds.js';
import { composePicture, type Bitmap, type Matrix, type Painted } from './picture.js';
import {
  MAX_RENDERED_PAGE_BYTES,
  MAX_RENDERED_PAGES,
  RENDERED_PAGE_QUALITY,
  RENDERED_PAGE_SIDE,
} from './rendering.js';

/**
 * How long the pages may take to be drawn, all together: a page not begun by then is left out,
 * a picture not decoded by then as well. Within the time of the whole extraction (60 s).
 */
export const PAGE_DRAWING_BUDGET_MS = 30_000;

/** The kinds of pixels of PDF.js (`ImageKind`). */
const KINDS: Record<number, Bitmap['kind'] | undefined> = { 1: 'gray1', 2: 'rgb', 3: 'rgba' };

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `matrix` applied after `ctm`, as PDF's `cm` does. */
function times(ctm: Matrix, [a, b, c, d, e, f]: readonly number[]): Matrix {
  const [m0, m1, m2, m3, m4, m5] = ctm;
  return [
    m0 * (a ?? 1) + m2 * (b ?? 0),
    m1 * (a ?? 1) + m3 * (b ?? 0),
    m0 * (c ?? 0) + m2 * (d ?? 1),
    m1 * (c ?? 0) + m3 * (d ?? 1),
    m0 * (e ?? 0) + m2 * (f ?? 0) + m4,
    m1 * (e ?? 0) + m3 * (f ?? 0) + m5,
  ];
}

function isNumbers(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'number');
}

/** The pixels PDF.js gives for a picture, when they are some: its kind, its size, its data. */
function bitmapOf(object: unknown, mask: boolean): Bitmap | undefined {
  if (typeof object !== 'object' || object === null) return undefined;
  const image = object as { width?: unknown; height?: unknown; kind?: unknown; data?: unknown };
  const { width, height, data } = image;
  if (typeof width !== 'number' || typeof height !== 'number') return undefined;
  if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray)) return undefined;
  const kind = mask ? 'mask' : KINDS[typeof image.kind === 'number' ? image.kind : 0];
  if (kind === undefined) return undefined;
  return { kind, width, height, data: new Uint8Array(data.buffer, data.byteOffset, data.length) };
}

/**
 * An object PDF.js decoded for a page (a picture, a mask), once it is there; `undefined` if it
 * is not by `deadline`, or could not be decoded.
 */
function objectOf(page: PDFPageProxy, id: string, deadline: number): Promise<unknown> {
  const objects = id.startsWith('g_') ? page.commonObjs : page.objs;
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
    objects.get(id, (object: unknown) => {
      clearTimeout(timer);
      resolve(object);
    });
  });
}

/** A picture or mask, given or named (decoded apart, then). */
async function pixelsOf(
  page: PDFPageProxy,
  given: unknown,
  mask: boolean,
  deadline: number,
): Promise<Bitmap | undefined> {
  if (typeof given === 'string') return bitmapOf(await objectOf(page, given, deadline), mask);
  const named = (given as { data?: unknown } | null)?.data;
  if (typeof named === 'string') {
    const decoded = await objectOf(page, named, deadline);
    return bitmapOf({ ...(given as object), ...(decoded as object | undefined) }, mask);
  }
  return bitmapOf(given, mask);
}

/**
 * The pictures a page draws, in order, each with where it draws them: those PDF.js decoded,
 * within MAX_DECODED_PIXELS (`maxImageSize`, pdf.ts). A picture tiled or grouped in a way kept
 * for drawings is not followed; nor are annotations.
 */
async function paintedOn(page: PDFPageProxy, deadline: number): Promise<Painted[]> {
  const { fnArray, argsArray } = await page.getOperatorList({
    annotationMode: AnnotationMode.DISABLE,
  });
  const painted: Painted[] = [];
  const saved: Matrix[] = [];
  let ctm = IDENTITY;
  for (const [i, op] of fnArray.entries()) {
    const args = (argsArray[i] ?? []) as unknown[];
    switch (op) {
      case OPS.save:
        saved.push(ctm);
        break;
      case OPS.restore:
        ctm = saved.pop() ?? ctm;
        break;
      case OPS.transform:
        if (isNumbers(args)) ctm = times(ctm, args);
        break;
      case OPS.paintFormXObjectBegin: {
        saved.push(ctm);
        const [matrix] = args;
        if (isNumbers(matrix) && matrix.length === 6) ctm = times(ctm, matrix);
        break;
      }
      case OPS.paintFormXObjectEnd:
        ctm = saved.pop() ?? ctm;
        break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject: {
        const bitmap = await pixelsOf(page, args[0], op === OPS.paintImageMaskXObject, deadline);
        if (bitmap !== undefined) painted.push({ matrix: ctm, bitmap });
        break;
      }
      case OPS.paintImageXObjectRepeat: {
        const [id, scaleX, scaleY, positions] = args;
        const bitmap = await pixelsOf(page, id, false, deadline);
        if (bitmap === undefined || typeof scaleX !== 'number' || typeof scaleY !== 'number') break;
        if (!isNumbers(positions)) break;
        for (let p = 0; p + 1 < positions.length; p += 2) {
          const matrix = times(ctm, [
            scaleX,
            0,
            0,
            scaleY,
            positions[p] ?? 0,
            positions[p + 1] ?? 0,
          ]);
          painted.push({ matrix, bitmap });
        }
        break;
      }
      default:
        break;
    }
  }
  return painted;
}

/** The picture of one page as JPEG; `undefined` for a page without any, or that cannot be read. */
async function pageImage(
  document: PDFDocumentProxy,
  position: number,
  deadline: number,
): Promise<ExtractedPageImage | undefined> {
  let page: PDFPageProxy | undefined;
  try {
    page = await document.getPage(position);
    const [x0, y0, x1, y1] = page.view;
    // PDF.js gives `/Rotate` as 0, 90, 180 or 270.
    const rotation = ([0, 90, 180, 270] as const).find((quarter) => quarter === page?.rotate) ?? 0;
    const picture = composePicture(
      await paintedOn(page, deadline),
      [x0 ?? 0, y0 ?? 0, x1 ?? 0, y1 ?? 0],
      RENDERED_PAGE_SIDE,
      rotation,
    );
    if (picture === undefined) return undefined;
    const { data } = encodeJpeg(picture, RENDERED_PAGE_QUALITY);
    if (data.length > MAX_RENDERED_PAGE_BYTES) return undefined;
    return { position, width: picture.width, height: picture.height, data: new Uint8Array(data) };
  } catch {
    return undefined;
  } finally {
    page?.cleanup();
  }
}

/**
 * The pictures of the first MAX_RENDERED_PAGES pages of a scan, in order: a page without any
 * picture (a drawing), or that cannot be read, is left out, the others kept; and so are the pages
 * not begun within PAGE_DRAWING_BUDGET_MS.
 */
export async function drawPages(
  document: PDFDocumentProxy,
  budgetMs = PAGE_DRAWING_BUDGET_MS,
): Promise<ExtractedPageImage[]> {
  const deadline = Date.now() + budgetMs;
  const images: ExtractedPageImage[] = [];
  const count = Math.min(document.numPages, MAX_RENDERED_PAGES);
  for (let position = 1; position <= count && Date.now() < deadline; position += 1) {
    const image = await pageImage(document, position, deadline);
    if (image !== undefined) images.push(image);
  }
  return images;
}
