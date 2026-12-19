// The picture of a scanned page, made from the pictures its page draws (as PDF.js decoded them),
// without any canvas: run by the extraction process alone (pageImages.ts), on bounded sizes.

/** A transformation of PDF: `[a, b, c, d, e, f]`, the unit square of a picture onto its page. */
export type Matrix = readonly [number, number, number, number, number, number];

/** A page's box, `[x0, y0, x1, y1]`, in its own units (PDF: y upwards). */
type Box = readonly [number, number, number, number];

/**
 * Pixels as PDF.js gives them, row after row from the top: 1 bit each (`gray1`: 0 black, 1 white;
 * `mask`: 0 painted black, 1 left as it is), each row on whole bytes; or 8 bits per channel, RGB
 * or RGBA (its alpha not premultiplied).
 */
export interface Bitmap {
  kind: 'gray1' | 'mask' | 'rgb' | 'rgba';
  width: number;
  height: number;
  data: Uint8Array;
}

/** A picture drawn by a page: its pixels, and where the page puts them. */
export interface Painted {
  matrix: Matrix;
  bitmap: Bitmap;
}

/** A picture made: RGBA, opaque, row after row from the top. */
export interface Picture {
  width: number;
  height: number;
  data: Uint8Array;
}

/** The bytes of one row of a bitmap. */
function stride({ kind, width }: Bitmap): number {
  switch (kind) {
    case 'gray1':
    case 'mask':
      return Math.ceil(width / 8);
    case 'rgb':
      return width * 3;
    case 'rgba':
      return width * 4;
  }
}

/** A bitmap whose size is one and whose pixels are all there. */
function whole(bitmap: Bitmap): boolean {
  const { width, height, data } = bitmap;
  return (
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0 &&
    data.length >= stride(bitmap) * height
  );
}

/** Row `y` of a bitmap as RGBA, alpha not premultiplied, into `row`. */
function readRow(bitmap: Bitmap, y: number, row: Uint8Array): void {
  const { kind, width, data } = bitmap;
  const start = y * stride(bitmap);
  switch (kind) {
    case 'gray1':
    case 'mask':
      for (let x = 0; x < width; x += 1) {
        const set = ((data[start + (x >> 3)] ?? 0) >> (7 - (x & 7))) & 1;
        const at = x * 4;
        if (kind === 'gray1') {
          const value = set === 1 ? 255 : 0;
          row[at] = value;
          row[at + 1] = value;
          row[at + 2] = value;
          row[at + 3] = 255;
        } else {
          row[at] = 0;
          row[at + 1] = 0;
          row[at + 2] = 0;
          row[at + 3] = set === 1 ? 0 : 255;
        }
      }
      return;
    case 'rgb':
      for (let x = 0; x < width; x += 1) {
        const from = start + x * 3;
        const at = x * 4;
        row[at] = data[from] ?? 0;
        row[at + 1] = data[from + 1] ?? 0;
        row[at + 2] = data[from + 2] ?? 0;
        row[at + 3] = 255;
      }
      return;
    case 'rgba':
      row.set(data.subarray(start, start + width * 4));
      return;
  }
}

/**
 * The source pixels `[from, to)` each of `count` cells takes, the cells spanning `[start, end)` of
 * the picture made, the source `size` pixels long; mirrored when `flipped`. At least one pixel
 * each: a source smaller than the cells is stretched.
 */
function spans(
  first: number,
  count: number,
  start: number,
  end: number,
  size: number,
  flipped: boolean,
): Int32Array {
  const out = new Int32Array(count * 2);
  const length = end - start;
  for (let i = 0; i < count; i += 1) {
    let t0 = Math.min(1, Math.max(0, (first + i - start) / length));
    let t1 = Math.min(1, Math.max(0, (first + i + 1 - start) / length));
    if (flipped) [t0, t1] = [1 - t1, 1 - t0];
    const from = Math.min(size - 1, Math.floor(t0 * size));
    out[i * 2] = from;
    out[i * 2 + 1] = Math.max(from + 1, Math.min(size, Math.ceil(t1 * size)));
  }
  return out;
}

/** A painted picture, where it falls on the picture made, in its pixels (y downwards). */
interface Placed {
  bitmap: Bitmap;
  left: number;
  top: number;
  right: number;
  bottom: number;
  flipX: boolean;
  flipY: boolean;
}

/**
 * Draws a picture onto `canvas` (RGBA, `width` wide), each pixel the average of the source
 * pixels it covers, laid over what is there by its alpha.
 */
function draw(canvas: Uint8Array, width: number, height: number, placed: Placed): void {
  const { bitmap, left, top, right, bottom } = placed;
  // The pixels whose centre the picture covers.
  const x0 = Math.max(0, Math.ceil(left - 0.5));
  const x1 = Math.min(width, Math.ceil(right - 0.5));
  const y0 = Math.max(0, Math.ceil(top - 0.5));
  const y1 = Math.min(height, Math.ceil(bottom - 0.5));
  if (x1 <= x0 || y1 <= y0) return;
  const columns = spans(x0, x1 - x0, left, right, bitmap.width, placed.flipX);
  const rows = spans(y0, y1 - y0, top, bottom, bitmap.height, placed.flipY);
  const row = new Uint8Array(bitmap.width * 4);
  const sums = new Float64Array((x1 - x0) * 4);
  for (let y = y0; y < y1; y += 1) {
    sums.fill(0);
    const fromRow = rows[(y - y0) * 2] ?? 0;
    const toRow = rows[(y - y0) * 2 + 1] ?? 0;
    for (let sy = fromRow; sy < toRow; sy += 1) {
      readRow(bitmap, sy, row);
      for (let i = 0; i < x1 - x0; i += 1) {
        const toColumn = columns[i * 2 + 1] ?? 0;
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (let sx = columns[i * 2] ?? 0; sx < toColumn; sx += 1) {
          const at = sx * 4;
          const alpha = row[at + 3] ?? 0;
          r += (row[at] ?? 0) * alpha;
          g += (row[at + 1] ?? 0) * alpha;
          b += (row[at + 2] ?? 0) * alpha;
          a += alpha;
        }
        sums[i * 4] = (sums[i * 4] ?? 0) + r;
        sums[i * 4 + 1] = (sums[i * 4 + 1] ?? 0) + g;
        sums[i * 4 + 2] = (sums[i * 4 + 2] ?? 0) + b;
        sums[i * 4 + 3] = (sums[i * 4 + 3] ?? 0) + a;
      }
    }
    for (let i = 0; i < x1 - x0; i += 1) {
      const count = (toRow - fromRow) * ((columns[i * 2 + 1] ?? 0) - (columns[i * 2] ?? 0)) * 255;
      const coverage = (sums[i * 4 + 3] ?? 0) / count;
      const at = (y * width + x0 + i) * 4;
      for (let c = 0; c < 3; c += 1) {
        const under = canvas[at + c] ?? 255;
        canvas[at + c] = Math.round((sums[i * 4 + c] ?? 0) / count + under * (1 - coverage));
      }
    }
  }
}

/**
 * The most pixels the pictures of a page may make it read, those it draws over counted too (a
 * small picture stretched over the page): past this, the page is left out, its drawing would take
 * too long. 200 million: nearly four pictures as large as one may be (MAX_DECODED_PIXELS, 50
 * million), a few seconds.
 */
export const MAX_PIXELS_READ_PER_PAGE = 200_000_000;

/** How a page is shown: turned clockwise by a quarter, a half or three quarters (`/Rotate`). */
export type Rotation = 0 | 90 | 180 | 270;

/** A picture turned clockwise by `rotation`. */
function turned(picture: Picture, rotation: Rotation): Picture {
  if (rotation === 0) return picture;
  const { width, height, data } = picture;
  const sideways = rotation !== 180;
  const outWidth = sideways ? height : width;
  const outHeight = sideways ? width : height;
  const out = new Uint8Array(data.length);
  for (let y = 0; y < outHeight; y += 1) {
    for (let x = 0; x < outWidth; x += 1) {
      // Where the pixel comes from, in the picture as it was.
      const [fromX, fromY] =
        rotation === 90
          ? [y, height - 1 - x]
          : rotation === 180
            ? [width - 1 - x, height - 1 - y]
            : [width - 1 - y, x];
      const from = (fromY * width + fromX) * 4;
      out.set(data.subarray(from, from + 4), (y * outWidth + x) * 4);
    }
  }
  return { width: outWidth, height: outHeight, data: out };
}

/** The same pictures, each drawn once at a place: drawn again at it, it would change nothing. */
function once(painted: readonly Painted[]): Painted[] {
  // Its pixels known by their memory: a picture given again may come in another view of them.
  const seen = new Map<ArrayBufferLike, Set<string>>();
  return painted.filter(({ bitmap, matrix }) => {
    const { data } = bitmap;
    const places = seen.get(data.buffer) ?? new Set<string>();
    seen.set(data.buffer, places);
    const place = [
      bitmap.kind,
      data.byteOffset,
      data.length,
      bitmap.width,
      bitmap.height,
      ...matrix,
    ].join(' ');
    if (places.has(place)) return false;
    places.add(place);
    return true;
  });
}

/** Whether a picture lies square with the page: neither turned nor slanted (mirrored at most). */
function square([, b, c]: Matrix): boolean {
  return b === 0 && c === 0;
}

/** Each picture's box on the page, `[x0, y0, x1, y1]`, for pictures that lie square. */
function boxOf([a, , , d, e, f]: Matrix): Box {
  return [Math.min(e, e + a), Math.min(f, f + d), Math.max(e, e + a), Math.max(f, f + d)];
}

/**
 * The picture of a page, made from the pictures it draws, in their order: where they all lie
 * square with the page (strips of a scan, say), put together where the page puts them, cut to
 * what they cover of it, in its proportions (a fax's pixels are higher than wide), at the finest
 * resolution among them, then turned as the page is shown (`rotation`); otherwise the largest
 * one alone, as it is (neither turned nor slanted). Brought down to `maxSide` pixels on its long
 * side, each pixel the average of those it covers. White where nothing is drawn. A picture drawn
 * again at the same place is drawn once. `undefined` when nothing is drawn on the page (no
 * picture, or none with pixels, a size, and a place on it), or when drawing it would read more
 * than MAX_PIXELS_READ_PER_PAGE pixels.
 */
export function composePicture(
  painted: readonly Painted[],
  view: Box,
  maxSide: number,
  rotation: Rotation = 0,
): Picture | undefined {
  const drawn = once(
    painted.filter(({ bitmap, matrix }) => whole(bitmap) && matrix.every(Number.isFinite)),
  );
  if (drawn.length === 0) return undefined;
  if (!drawn.every(({ matrix }) => square(matrix))) {
    const largest = drawn.reduce((best, next) =>
      next.bitmap.width * next.bitmap.height > best.bitmap.width * best.bitmap.height ? next : best,
    );
    const { width, height } = largest.bitmap;
    return composePicture(
      [{ bitmap: largest.bitmap, matrix: [width, 0, 0, height, 0, 0] }],
      [0, 0, width, height],
      maxSide,
    );
  }
  // What they cover of the page, and their resolution: the finest of them.
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  let perUnit = 0;
  const onPage = drawn.filter(({ matrix, bitmap }) => {
    const [left, bottom, right, top] = boxOf(matrix);
    if (right - left <= 0 || top - bottom <= 0) return false;
    if (right <= view[0] || left >= view[2] || top <= view[1] || bottom >= view[3]) return false;
    x0 = Math.min(x0, Math.max(left, view[0]));
    y0 = Math.min(y0, Math.max(bottom, view[1]));
    x1 = Math.max(x1, Math.min(right, view[2]));
    y1 = Math.max(y1, Math.min(top, view[3]));
    perUnit = Math.max(perUnit, bitmap.width / (right - left), bitmap.height / (top - bottom));
    return true;
  });
  if (onPage.length === 0) return undefined;
  const fullWidth = (x1 - x0) * perUnit;
  const fullHeight = (y1 - y0) * perUnit;
  const scale = Math.min(1, maxSide / Math.max(fullWidth, fullHeight));
  if (!Number.isFinite(scale) || scale <= 0) return undefined;
  const width = Math.min(maxSide, Math.max(1, Math.round(fullWidth * scale)));
  const height = Math.min(maxSide, Math.max(1, Math.round(fullHeight * scale)));
  const canvas = new Uint8Array(width * height * 4).fill(255);
  const toX = width / (x1 - x0);
  const toY = height / (y1 - y0);
  const placed = onPage.map(({ matrix, bitmap }): Placed => {
    const [left, bottom, right, top] = boxOf(matrix);
    return {
      bitmap,
      left: (left - x0) * toX,
      right: (right - x0) * toX,
      top: (y1 - top) * toY,
      bottom: (y1 - bottom) * toY,
      flipX: matrix[0] < 0,
      flipY: matrix[3] < 0,
    };
  });
  // Each picture reads its pixels, and those of the page it covers: counted before any is drawn.
  let read = 0;
  for (const { bitmap, left, right, top, bottom } of placed) {
    const covered = Math.min(right, width) - Math.max(left, 0);
    const high = Math.min(bottom, height) - Math.max(top, 0);
    read += bitmap.width * bitmap.height + Math.max(0, covered) * Math.max(0, high);
    if (read > MAX_PIXELS_READ_PER_PAGE) return undefined;
  }
  for (const picture of placed) draw(canvas, width, height, picture);
  return turned({ width, height, data: canvas }, rotation);
}
