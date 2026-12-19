import { decode, encode } from 'jpeg-js';
import { deflateSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import {
  buildPdf,
  buildPicturePdf,
  CCITT_PICTURE,
  flatePicture,
  JBIG2_PICTURE,
  type PdfPicture,
} from '../../test/documents.js';
import { DocumentError } from './errors.js';
import { extractPdf } from './pdf.js';
import { MAX_DECODED_PIXELS, MAX_RENDERED_PAGES, RENDERED_PAGE_SIDE } from './rendering.js';

/** Every PDF given is a scan: its pages are drawn. */
const SCANNED = (): boolean => true;

/** The pictures of a scan's pages: their places, and each decoded. */
async function pictures(pdf: Uint8Array) {
  const { pageImages } = await extractPdf(pdf, 500, SCANNED);
  return (pageImages ?? []).map(({ position, width, height, data }) => {
    const decoded = decode(data, { useTArray: true });
    expect([decoded.width, decoded.height]).toEqual([width, height]);
    const at = (x: number, y: number) => {
      const i = (y * width + x) * 4;
      return Array.from(decoded.data.subarray(i, i + 3));
    };
    return { position, width, height, at };
  });
}

/** Each channel within `tolerance` of the colour expected (JPEG is not exact). */
function near(actual: number[], expected: readonly number[], tolerance = 12): void {
  expect(actual).toHaveLength(3);
  actual.forEach((channel, i) => {
    expect(Math.abs(channel - (expected[i] ?? 0))).toBeLessThanOrEqual(tolerance);
  });
}

/** A JPEG picture of one colour, `width` x `height`, over the whole page. */
function jpegPicture(width: number, height: number, rgb: readonly number[]): PdfPicture {
  const pixels = Buffer.alloc(width * height * 4, 255);
  for (let i = 0; i < pixels.length; i += 4) pixels.set(rgb, i);
  return {
    matrix: [595, 0, 0, 842, 0, 0],
    dictionary: `/Width ${String(width)} /Height ${String(height)} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`,
    data: encode({ width, height, data: pixels }, 90).data,
  };
}

async function reason(bytes: Uint8Array, maxPages = 10): Promise<string | undefined> {
  try {
    await extractPdf(bytes, maxPages);
    return undefined;
  } catch (error) {
    if (error instanceof DocumentError) return error.reason;
    throw error;
  }
}

describe('extractPdf', () => {
  it('gives the text of each page, line by line, accents included', async () => {
    const pdf = buildPdf([
      ['Contrat de location', 'Article 1 : (objet)'],
      ['Préavis : trois mois.'],
    ]);
    expect(await extractPdf(pdf, 10)).toEqual({
      pageCount: 2,
      pages: ['Contrat de location\nArticle 1 : (objet)', 'Préavis : trois mois.'],
    });
  });

  it('gives an empty text for a page without any, as a scan has', async () => {
    expect(await extractPdf(buildPdf([[], ['Texte']]), 10)).toEqual({
      pageCount: 2,
      pages: ['', 'Texte'],
    });
  });

  it('reads the first pages only, and counts them all', async () => {
    const pages = Array.from({ length: 5 }, (_, i) => [`Page ${String(i + 1)}`]);
    expect(await extractPdf(buildPdf(pages), 3)).toEqual({
      pageCount: 5,
      pages: ['Page 1', 'Page 2', 'Page 3'],
    });
  });

  it('leaves the bytes it was given whole', async () => {
    const pdf = buildPdf([['a']]);
    const copy = Buffer.from(pdf);
    await extractPdf(pdf, 10);
    expect(pdf.equals(copy)).toBe(true);
  });

  it('tells a PDF protected by a password', async () => {
    expect(await reason(buildPdf([['Secret']], { encrypted: true }))).toBe('password');
  });

  it.each([
    ['a signature and nothing else', Buffer.from('%PDF-1.7\n')],
    ['a PDF cut in half', buildPdf([['a']]).subarray(0, 40)],
  ])('finds %s unreadable', async (_case, bytes) => {
    expect(await reason(bytes)).toBe('unreadable');
  });
});

describe('extractPdf, a scan', () => {
  it(`draws the first ${String(MAX_RENDERED_PAGES)} pages of a scan as JPEG pictures, the others counted`, async () => {
    const pdf = buildPdf(Array.from({ length: 12 }, () => []));
    const { pageCount, pages, pageImages } = await extractPdf(pdf, 500, SCANNED);
    expect(pageCount).toBe(12);
    expect(pages).toHaveLength(12);
    expect(pageImages?.map(({ position }) => position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const [first] = await pictures(pdf);
    // Its grey picture of 2 x 3 pixels, as it is.
    expect(first).toMatchObject({ width: 2, height: 3 });
    near(first?.at(1, 1) ?? [], [128, 128, 128]);
  });

  it('draws nothing of a PDF with text, nor of one its caller does not find scanned', async () => {
    expect(await extractPdf(buildPdf([['Texte'], []]), 500)).not.toHaveProperty('pageImages');
    const refused = await extractPdf(buildPdf([[]]), 500, () => false);
    expect(refused).not.toHaveProperty('pageImages');
  });

  it(`keeps the colours of a JPEG scan, brought down to ${String(RENDERED_PAGE_SIDE)} px on its long side`, async () => {
    const [page] = await pictures(
      buildPicturePdf([{ pictures: [jpegPicture(1000, 2000, [200, 30, 40])] }]),
    );
    // The page in its proportions (A4), whatever those of its picture.
    expect(page).toMatchObject({ position: 1, width: 1131, height: 1600 });
    near(page?.at(565, 800) ?? [], [200, 30, 40]);
  });

  it('reads a scan in black and white as a fax writes it (CCITT), black where it is black', async () => {
    const [page] = await pictures(buildPicturePdf([{ pictures: [CCITT_PICTURE] }]));
    expect(page).toMatchObject({ width: 32, height: 45 });
    near(page?.at(4, 4) ?? [], [0, 0, 0], 40);
    near(page?.at(27, 4) ?? [], [255, 255, 255], 40);
  });

  it('reads a scan in black and white as a scanner writes it (JBIG2), black where it is black', async () => {
    const [page] = await pictures(buildPicturePdf([{ pictures: [JBIG2_PICTURE] }]));
    expect(page).toMatchObject({ width: 32, height: 45 });
    near(page?.at(4, 4) ?? [], [0, 0, 0], 40);
    near(page?.at(27, 4) ?? [], [255, 255, 255], 40);
  });

  it('paints a mask in black where its bits say so', async () => {
    // Bit 0 painted: the left half of each row of 16 pixels.
    const mask: PdfPicture = {
      matrix: [595, 0, 0, 842, 0, 0],
      dictionary: '/Width 16 /Height 4 /ImageMask true /BitsPerComponent 1',
      data: Buffer.from('00ff00ff00ff00ff', 'hex'),
    };
    const [page] = await pictures(buildPicturePdf([{ before: '0 g', pictures: [mask] }]));
    expect(page).toMatchObject({ width: 16, height: 23 });
    near(page?.at(2, 2) ?? [], [0, 0, 0], 40);
    near(page?.at(13, 2) ?? [], [255, 255, 255], 40);
  });

  it('puts the strips of a scanned page together, where the page draws them', async () => {
    const [page] = await pictures(
      buildPicturePdf([
        {
          pictures: [
            flatePicture(100, 70, [255, 0, 0], [595, 0, 0, 421, 0, 421]),
            flatePicture(100, 70, [0, 0, 255], [595, 0, 0, 421, 0, 0]),
          ],
        },
      ]),
    );
    expect(page).toMatchObject({ width: 100, height: 142 });
    near(page?.at(50, 10) ?? [], [255, 0, 0]);
    near(page?.at(50, 130) ?? [], [0, 0, 255]);
  });

  it('turns a page as it says it is shown (/Rotate 90)', async () => {
    const [page] = await pictures(
      buildPicturePdf([
        {
          rotate: 90,
          pictures: [
            flatePicture(100, 70, [255, 0, 0], [595, 0, 0, 421, 0, 421]),
            flatePicture(100, 70, [0, 0, 255], [595, 0, 0, 421, 0, 0]),
          ],
        },
      ]),
    );
    // Turned a quarter clockwise: its top on the right.
    expect(page).toMatchObject({ width: 142, height: 100 });
    near(page?.at(130, 50) ?? [], [255, 0, 0]);
    near(page?.at(10, 50) ?? [], [0, 0, 255]);
  });

  it('draws once a picture the page paints again and again at the same place', async () => {
    // 3000 x 3000 pixels, painted 300 times: 2.7 billion pixels to read, were each drawn.
    const side = 3000;
    const picture: PdfPicture = {
      matrix: [595, 0, 0, 842, 0, 0],
      dictionary: `/Width ${String(side)} /Height ${String(side)} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
      data: deflateSync(Buffer.alloc(side * side, 200)),
    };
    const started = performance.now();
    const [page] = await pictures(
      buildPicturePdf([{ pictures: Array.from({ length: 300 }, () => picture) }]),
    );
    expect(page).toMatchObject({ width: 1131, height: 1600 });
    near(page?.at(500, 800) ?? [], [200, 200, 200]);
    expect(performance.now() - started).toBeLessThan(15_000);
  }, 30_000);

  it('leaves out a page without any picture, or one it cannot read, the others kept', async () => {
    const broken: PdfPicture = {
      ...flatePicture(10, 10, [0, 0, 0]),
      data: Buffer.from('pas du zlib'),
    };
    const pdf = buildPicturePdf([
      { before: '0 0 1 rg 100 100 200 200 re f', pictures: [] },
      { pictures: [broken] },
      { pictures: [flatePicture(10, 10, [0, 255, 0])] },
    ]);
    expect((await pictures(pdf)).map(({ position }) => position)).toEqual([3]);
  });

  it(`leaves out, before decoding it, a picture that claims more than ${String(MAX_DECODED_PIXELS / 1e6)} million pixels`, async () => {
    // 10 000 x 10 000 pixels of RGB, 300 MB once decoded, in a few hundred kilobytes.
    const side = 10_000;
    const huge = flatePicture(1, 1, [0, 0, 0]);
    huge.dictionary = huge.dictionary.replace(
      '/Width 1 /Height 1',
      `/Width ${String(side)} /Height ${String(side)}`,
    );
    const started = performance.now();
    const pdf = buildPicturePdf([
      { pictures: [huge] },
      { pictures: [flatePicture(10, 10, [0, 255, 0])] },
    ]);
    expect((await pictures(pdf)).map(({ position }) => position)).toEqual([2]);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
