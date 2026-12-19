import { describe, expect, it } from 'vitest';

import { composePicture, MAX_PIXELS_READ_PER_PAGE, type Painted, type Picture } from './picture.js';

const A4: readonly [number, number, number, number] = [0, 0, 595, 842];

/** An opaque picture of one colour (RGB, 8 bits each). */
function plain(width: number, height: number, rgb: readonly number[]): Painted['bitmap'] {
  const data = new Uint8Array(width * height * 3);
  for (let i = 0; i < data.length; i += 3) data.set(rgb, i);
  return { kind: 'rgb', width, height, data };
}

/** A black and white picture, all white, of 1 bit per pixel. */
function gray1(width: number, height: number): Painted['bitmap'] {
  return {
    kind: 'gray1',
    width,
    height,
    data: new Uint8Array(Math.ceil(width / 8) * height).fill(255),
  };
}

/** The colour of a pixel of a picture (RGB, its alpha always opaque). */
function pixel(picture: Picture, x: number, y: number): number[] {
  const at = (y * picture.width + x) * 4;
  expect(picture.data[at + 3]).toBe(255);
  return Array.from(picture.data.subarray(at, at + 3));
}

/** Rows of 1-bit pixels, each row on whole bytes, from strings of `#` (bit 1) and `.` (bit 0). */
function bits(rows: readonly string[]): Uint8Array {
  const width = rows[0]?.length ?? 0;
  const stride = Math.ceil(width / 8);
  const data = new Uint8Array(stride * rows.length);
  rows.forEach((row, y) => {
    for (let x = 0; x < width; x += 1) {
      const at = y * stride + (x >> 3);
      if (row[x] === '#') data[at] = (data[at] ?? 0) | (0x80 >> (x & 7));
    }
  });
  return data;
}

/** The picture made, when there is one. */
function drawn(...args: Parameters<typeof composePicture>): Picture {
  const picture = composePicture(...args);
  if (picture === undefined) throw new Error('Nothing drawn.');
  return picture;
}

describe('composePicture', () => {
  it('gives a picture that fills its page as it is, its pixels kept', () => {
    const picture = drawn(
      [{ matrix: [595, 0, 0, 842, 0, 0], bitmap: plain(70, 99, [10, 20, 30]) }],
      A4,
      1600,
    );
    expect(picture).toMatchObject({ width: 70, height: 99 });
    expect(picture.data).toHaveLength(70 * 99 * 4);
    expect(pixel(picture, 0, 0)).toEqual([10, 20, 30]);
    expect(pixel(picture, 69, 98)).toEqual([10, 20, 30]);
  });

  it('keeps the page in its proportions, whatever those of its picture (a fax, say)', () => {
    // A fax in standard resolution: 204 x 98 dpi, its pixels twice as high as they are wide.
    const picture = drawn(
      [{ matrix: [595, 0, 0, 842, 0, 0], bitmap: plain(1728, 1144, [0, 0, 0]) }],
      A4,
      1600,
    );
    expect(picture.height).toBe(1600);
    expect(Math.abs(picture.width - Math.round((1600 * 595) / 842))).toBeLessThanOrEqual(1);
  });

  it('brings a large picture down to the long side asked, its pixels averaged', () => {
    // Columns black and white in turn: averaged two by two, grey.
    const width = 3200;
    const height = 2000;
    const data = new Uint8Array(width * height * 3);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 2)
        data.fill(255, (y * width + x) * 3, (y * width + x) * 3 + 3);
    }
    const picture = drawn(
      [{ matrix: [3200, 0, 0, 2000, 0, 0], bitmap: { kind: 'rgb', width, height, data } }],
      [0, 0, 3200, 2000],
      1600,
    );
    expect([picture.width, picture.height]).toEqual([1600, 1000]);
    for (const [x, y] of [
      [0, 0],
      [800, 500],
      [1599, 999],
    ] as const) {
      for (const channel of pixel(picture, x, y)) expect(Math.abs(channel - 127.5)).toBeLessThan(1);
    }
  });

  it('puts strips of a page together where the page draws them, in their order', () => {
    // A red strip at the top of the page, a blue one at the bottom (PDF: y upwards).
    const picture = drawn(
      [
        { matrix: [595, 0, 0, 421, 0, 421], bitmap: plain(100, 70, [255, 0, 0]) },
        { matrix: [595, 0, 0, 421, 0, 0], bitmap: plain(100, 70, [0, 0, 255]) },
      ],
      A4,
      1600,
    );
    expect(picture.width).toBe(100);
    expect(picture.height).toBeGreaterThanOrEqual(140);
    expect(picture.height).toBeLessThanOrEqual(142);
    expect(pixel(picture, 50, 5)).toEqual([255, 0, 0]);
    expect(pixel(picture, 50, picture.height - 5)).toEqual([0, 0, 255]);
  });

  it('leaves white what no picture covers, and draws a later picture over an earlier one', () => {
    const picture = drawn(
      [
        { matrix: [595, 0, 0, 842, 0, 0], bitmap: plain(10, 10, [255, 0, 0]) },
        // Over the left half of the page, then a small one at the bottom left.
        { matrix: [297.5, 0, 0, 842, 0, 0], bitmap: plain(50, 100, [0, 255, 0]) },
        { matrix: [59.5, 0, 0, 84.2, 0, 0], bitmap: plain(10, 10, [0, 0, 0]) },
      ],
      A4,
      1600,
    );
    // The finest of them, 50 pixels over half the width: 100 x 142 for the page.
    expect([picture.width, picture.height]).toEqual([100, 142]);
    expect(pixel(picture, 99, 0)).toEqual([255, 0, 0]);
    expect(pixel(picture, 10, 10)).toEqual([0, 255, 0]);
    expect(pixel(picture, 5, 135)).toEqual([0, 0, 0]);

    const partial = drawn(
      [{ matrix: [297.5, 0, 0, 842, 0, 0], bitmap: plain(50, 100, [0, 255, 0]) }],
      A4,
      1600,
    );
    // What the pictures cover alone: no white margin around them.
    expect([partial.width, partial.height]).toEqual([50, 142]);
  });

  it('follows a picture drawn upside down or mirrored', () => {
    // Top row red, bottom row blue: drawn with its rows upwards (d < 0), blue comes on top.
    const data = new Uint8Array(2 * 2 * 3);
    data.set([255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255]);
    const bitmap: Painted['bitmap'] = { kind: 'rgb', width: 2, height: 2, data };
    const square = [0, 0, 100, 100] as const;
    const flipped = drawn([{ matrix: [100, 0, 0, -100, 0, 100], bitmap }], square, 1600);
    expect(pixel(flipped, 0, 0)).toEqual([0, 0, 255]);
    expect(pixel(flipped, 0, 1)).toEqual([255, 0, 0]);

    // Left column red, right one blue: mirrored (a < 0), blue comes on the left.
    data.set([255, 0, 0, 0, 0, 255, 255, 0, 0, 0, 0, 255]);
    const mirrored = drawn([{ matrix: [-100, 0, 0, 100, 100, 0], bitmap }], square, 1600);
    expect(pixel(mirrored, 0, 0)).toEqual([0, 0, 255]);
    expect(pixel(mirrored, 1, 0)).toEqual([255, 0, 0]);
  });

  it('reads a black and white picture as PDF.js gives it: bit 0 black, rows on whole bytes', () => {
    const picture = drawn(
      [
        {
          matrix: [10, 0, 0, 2, 0, 0],
          bitmap: { kind: 'gray1', width: 10, height: 2, data: bits(['#.########', '########.#']) },
        },
      ],
      [0, 0, 10, 2],
      1600,
    );
    expect(pixel(picture, 0, 0)).toEqual([255, 255, 255]);
    expect(pixel(picture, 1, 0)).toEqual([0, 0, 0]);
    expect(pixel(picture, 8, 1)).toEqual([0, 0, 0]);
    expect(pixel(picture, 9, 1)).toEqual([255, 255, 255]);
  });

  it('paints a mask black where its bit is 0, and leaves what is under it elsewhere', () => {
    const picture = drawn(
      [
        { matrix: [4, 0, 0, 1, 0, 0], bitmap: plain(4, 1, [255, 0, 0]) },
        {
          matrix: [4, 0, 0, 1, 0, 0],
          bitmap: { kind: 'mask', width: 4, height: 1, data: bits(['#.#.']) },
        },
      ],
      [0, 0, 4, 1],
      1600,
    );
    expect([picture.width, picture.height]).toEqual([4, 1]);
    expect(pixel(picture, 0, 0)).toEqual([255, 0, 0]);
    expect(pixel(picture, 1, 0)).toEqual([0, 0, 0]);
    expect(pixel(picture, 2, 0)).toEqual([255, 0, 0]);
    expect(pixel(picture, 3, 0)).toEqual([0, 0, 0]);
  });

  it('lays a picture with transparency over what is under it', () => {
    // Black, half transparent, over white: grey.
    const picture = drawn(
      [
        {
          matrix: [595, 0, 0, 842, 0, 0],
          bitmap: { kind: 'rgba', width: 1, height: 1, data: Uint8Array.of(0, 0, 0, 128) },
        },
      ],
      A4,
      1600,
    );
    for (const channel of pixel(picture, 0, 0))
      expect(Math.abs(channel - 127)).toBeLessThanOrEqual(1);
  });

  it('keeps the largest picture alone, as it is, when one is turned or slanted', () => {
    const picture = drawn(
      [
        { matrix: [595, 0, 0, 842, 0, 0], bitmap: plain(20, 20, [255, 0, 0]) },
        // Turned a quarter: its own pixels, not turned.
        { matrix: [0, 842, -595, 0, 595, 0], bitmap: plain(40, 30, [0, 0, 255]) },
      ],
      A4,
      1600,
    );
    expect([picture.width, picture.height]).toEqual([40, 30]);
    expect(pixel(picture, 0, 0)).toEqual([0, 0, 255]);
  });

  it('finds nothing to show on a page whose pictures are all off it, or of no size', () => {
    expect(
      composePicture(
        [{ matrix: [100, 0, 0, 100, 1000, 1000], bitmap: plain(4, 4, [0, 0, 0]) }],
        A4,
        1600,
      ),
    ).toBeUndefined();
    expect(
      composePicture([{ matrix: [0, 0, 0, 100, 0, 0], bitmap: plain(4, 4, [0, 0, 0]) }], A4, 1600),
    ).toBeUndefined();
    expect(composePicture([], A4, 1600)).toBeUndefined();
  });

  it('leaves out a picture whose pixels fall short of its size', () => {
    const short = { kind: 'rgb', width: 10, height: 10, data: new Uint8Array(10) } as const;
    expect(
      composePicture([{ matrix: [595, 0, 0, 842, 0, 0], bitmap: short }], A4, 1600),
    ).toBeUndefined();
  });

  it(`leaves out a page whose pictures would take more than ${String(MAX_PIXELS_READ_PER_PAGE / 1e6)} million pixels to read`, () => {
    expect(MAX_PIXELS_READ_PER_PAGE).toBe(200_000_000);
    // Five pictures of 50 million pixels each (1 bit: 6 MB each), all over the page.
    const pictures = Array.from({ length: 5 }, () => ({
      matrix: [595, 0, 0, 842, 0, 0] as const,
      bitmap: gray1(10_000, 5000),
    }));
    const started = performance.now();
    expect(composePicture(pictures, A4, 1600)).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(100);
  });

  it('draws once a picture painted again at the same place', () => {
    // 21 million pixels, painted 300 times: 6 billion to read, were each drawn.
    const bitmap = gray1(10_000, 2100);
    const again = Array.from({ length: 300 }, () => ({
      matrix: [595, 0, 0, 842, 0, 0] as const,
      bitmap: { ...bitmap },
    }));
    expect(drawn(again, A4, 1600)).toMatchObject({ width: 1131, height: 1600 });
  });

  it('turns the page as it says it is shown (/Rotate), clockwise', () => {
    const strips: Painted[] = [
      { matrix: [100, 0, 0, 50, 0, 50], bitmap: plain(4, 2, [255, 0, 0]) },
      { matrix: [100, 0, 0, 50, 0, 0], bitmap: plain(4, 2, [0, 0, 255]) },
    ];
    const square = [0, 0, 100, 100] as const;
    const upright = drawn(strips, square, 1600, 0);
    expect([upright.width, upright.height]).toEqual([4, 4]);
    expect(pixel(upright, 0, 0)).toEqual([255, 0, 0]);
    // Its top on the right.
    const quarter = drawn(strips, square, 1600, 90);
    expect(pixel(quarter, 3, 0)).toEqual([255, 0, 0]);
    expect(pixel(quarter, 0, 0)).toEqual([0, 0, 255]);
    const half = drawn(strips, square, 1600, 180);
    expect(pixel(half, 0, 3)).toEqual([255, 0, 0]);
    expect(pixel(half, 0, 0)).toEqual([0, 0, 255]);
    const threeQuarters = drawn(strips, square, 1600, 270);
    expect(pixel(threeQuarters, 0, 0)).toEqual([255, 0, 0]);
    expect(pixel(threeQuarters, 3, 0)).toEqual([0, 0, 255]);
    // Wider than high once turned.
    const page = drawn(
      [{ matrix: [100, 0, 0, 200, 0, 0], bitmap: plain(10, 20, [0, 0, 0]) }],
      [0, 0, 100, 200],
      1600,
      90,
    );
    expect([page.width, page.height]).toEqual([20, 10]);
  });

  it('never goes past the long side asked, nor below one pixel, whatever the page', () => {
    const thin = drawn(
      [{ matrix: [1, 0, 0, 200_000, 0, 0], bitmap: plain(1, 4000, [0, 0, 0]) }],
      [0, 0, 1, 200_000],
      1600,
    );
    expect([thin.width, thin.height]).toEqual([1, 1600]);
    // A tiny picture drawn over a huge page: the page's pixels are the picture's.
    const huge = drawn(
      [{ matrix: [200_000, 0, 0, 200_000, 0, 0], bitmap: plain(2, 2, [9, 9, 9]) }],
      [0, 0, 200_000, 200_000],
      1600,
    );
    expect([huge.width, huge.height]).toEqual([2, 2]);
  });
});
