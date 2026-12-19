// The bounds of the pictures of a scanned PDF's pages, shared by the server and the extraction
// process, which draws them (pageImages.ts): nothing here loads PDF.js.

/**
 * The pages of a scanned PDF drawn as pictures, read by the model as photos: the first ones, the
 * others counted only (Murphy says it read these alone).
 */
export const MAX_RENDERED_PAGES = 10;

/** The long side of the picture of a page, in pixels: that of the photos the app sends. */
export const RENDERED_PAGE_SIDE = 1600;

/** The quality of the JPEG of a page, as the app's photos (0.8). */
export const RENDERED_PAGE_QUALITY = 80;

/** The heaviest JPEG of a page: one of 1600 x 1600 pixels at this quality weighs far less. */
export const MAX_RENDERED_PAGE_BYTES = 4 * 1024 * 1024;

/**
 * The most pixels a picture drawn by a page may claim to have (its dictionary's width times its
 * height), checked before it is decoded: past this, it is left out. 50 million: an A4 page
 * scanned at 600 dpi has 35.
 */
export const MAX_DECODED_PIXELS = 50_000_000;

/** A page drawn: its place (from 1), its size, and its JPEG, without any metadata. */
export interface RenderedPage {
  position: number;
  width: number;
  height: number;
  data: Buffer;
}
