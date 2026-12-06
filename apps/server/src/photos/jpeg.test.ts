import { describe, expect, it } from 'vitest';
import {
  ADOBE,
  buildJpeg,
  COMMENT,
  EXIF_WITH_GPS,
  FAKE_GPS,
  frame,
  ADOBE_WITH_TEXT,
  ICC,
  IPTC,
  JFIF,
  JFIF_WITH_GPS,
  JFIF_WITH_THUMBNAIL,
  MOTION_PHOTO_VIDEO,
  OTHER_APP14,
  RESTART_INTERVAL,
  OTHER_APP0,
  OTHER_APP2,
  plainJpeg,
  secondScan,
  segment,
  startOfFrame,
  XMP,
} from '../../test/jpeg.js';
import { cleanJpeg } from './jpeg.js';

const MAX_SIDE = 4096;

function cleaned(input: Buffer): Buffer {
  const result = cleanJpeg(input, MAX_SIDE);
  if (!result.ok) throw new Error(`Refused: ${result.reason}`);
  return result.data;
}

describe('cleanJpeg', () => {
  it('reads the size in the frame and keeps a JPEG without metadata as it is', () => {
    const input = plainJpeg(640, 480);
    expect(cleanJpeg(input, MAX_SIDE)).toEqual({ ok: true, width: 640, height: 480, data: input });
  });

  it('removes every metadata segment, the EXIF with its GPS position first', () => {
    const input = buildJpeg({
      before: [JFIF, EXIF_WITH_GPS, XMP, ICC, OTHER_APP2, IPTC, OTHER_APP0, COMMENT, ADOBE],
    });
    expect(input.includes(FAKE_GPS)).toBe(true);
    const data = cleaned(input);
    expect(data.includes(FAKE_GPS)).toBe(false);
    expect(data.includes('Exif')).toBe(false);
    // Kept: JFIF, the colour profile, and Adobe's colour coding.
    expect(data).toEqual(buildJpeg({ before: [JFIF, ICC, ADOBE] }));
  });

  it('rewrites JFIF to its bare header: nothing hidden after it, no thumbnail', () => {
    for (const app0 of [JFIF_WITH_GPS, JFIF_WITH_THUMBNAIL]) {
      const data = cleaned(buildJpeg({ before: [app0] }));
      expect(data.includes(FAKE_GPS)).toBe(false);
      expect(data).toEqual(buildJpeg({ before: [JFIF] }));
    }
  });

  it('cuts Adobe to its header of 12 bytes', () => {
    const data = cleaned(buildJpeg({ before: [ADOBE_WITH_TEXT] }));
    expect(data.includes(FAKE_GPS)).toBe(false);
    expect(data).toEqual(buildJpeg({ before: [ADOBE] }));
  });

  it.each([
    ['too short to hold JFIF', segment(0xe0, [...Buffer.from('JFIF\0'), 1, 1])],
    ['too short to hold Adobe', segment(0xee, [...Buffer.from('Adobe'), 0, 100])],
    ['an APP14 that is not Adobe', OTHER_APP14],
    ['an ICC chunk without its numbers', segment(0xe2, [...Buffer.from('ICC_PROFILE\0'), 1])],
    ['an ICC chunk numbered 0', segment(0xe2, [...Buffer.from('ICC_PROFILE\0'), 0, 1, 7])],
    ['an ICC chunk past the count', segment(0xe2, [...Buffer.from('ICC_PROFILE\0'), 3, 2, 7])],
  ])('drops %s', (_name, app) => {
    expect(cleaned(buildJpeg({ before: [app] }))).toEqual(buildJpeg());
  });

  it('keeps the chunks of an ICC profile in several parts', () => {
    const chunks = [1, 2].map((number) =>
      segment(0xe2, [...Buffer.from('ICC_PROFILE\0'), number, 2, 9, 9]),
    );
    expect(cleaned(buildJpeg({ before: chunks }))).toEqual(buildJpeg({ before: chunks }));
  });

  it('keeps the restart interval', () => {
    const input = buildJpeg({ before: [RESTART_INTERVAL] });
    expect(cleaned(input)).toEqual(input);
  });

  it('drops the JPG and arithmetic table segments (C8, CC) without refusing the file', () => {
    const input = buildJpeg({ before: [segment(0xc8, [1]), segment(0xcc, [0, 0x11])] });
    expect(cleaned(input)).toEqual(buildJpeg());
  });

  it('drops a segment of no payload (length 2)', () => {
    expect(cleaned(buildJpeg({ before: [segment(0xfe, [])] }))).toEqual(buildJpeg());
  });

  it('drops the metadata between two scans and after the last one', () => {
    const body = [...frame(), COMMENT, ...secondScan(), EXIF_WITH_GPS];
    expect(cleaned(buildJpeg({ body }))).toEqual(
      buildJpeg({ body: [...frame(), ...secondScan()] }),
    );
  });

  it('accepts fill bytes between the scan data and the next marker', () => {
    const body = [...frame(), Buffer.from([0xff, 0xff]), ...secondScan()];
    expect(cleaned(buildJpeg({ body }))).toEqual(
      buildJpeg({ body: [...frame(), ...secondScan()] }),
    );
  });

  it('keeps every scan of a progressive JPEG, with the tables between them', () => {
    const body = [...frame(), ...secondScan()];
    const input = buildJpeg({ before: [EXIF_WITH_GPS], body });
    expect(cleaned(input)).toEqual(buildJpeg({ body }));
  });

  it('reads the size of a progressive frame', () => {
    const [tables = Buffer.alloc(0), , ...rest] = frame();
    const body = [tables, startOfFrame(300, 200, 0xc2), ...rest];
    expect(cleanJpeg(buildJpeg({ body }), MAX_SIDE)).toMatchObject({ width: 300, height: 200 });
  });

  it('accepts fill bytes before a marker and drops them', () => {
    const [tables = Buffer.alloc(0), ...rest] = frame();
    const input = buildJpeg({ body: [tables, Buffer.from([0xff, 0xff]), ...rest] });
    expect(cleaned(input)).toEqual(buildJpeg());
  });

  it('drops the bytes after the end of the image: the video of a motion photo', () => {
    const input = buildJpeg({ trailer: MOTION_PHOTO_VIDEO });
    expect(cleaned(input)).toEqual(buildJpeg());
  });

  it('reads the size of an extended sequential frame', () => {
    const [tables = Buffer.alloc(0), , ...rest] = frame();
    const body = [tables, startOfFrame(300, 200, 0xc1), ...rest];
    expect(cleanJpeg(buildJpeg({ body }), MAX_SIDE)).toMatchObject({ width: 300, height: 200 });
  });

  it.each([0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf])(
    'refuses a frame other than baseline, extended or progressive (%s)',
    (marker) => {
      const [tables = Buffer.alloc(0), , ...rest] = frame();
      const body = [tables, startOfFrame(300, 200, marker), ...rest];
      expect(cleanJpeg(buildJpeg({ body }), MAX_SIDE)).toEqual({ ok: false, reason: 'invalid' });
    },
  );

  it('drops the other segments that no decoder needs', () => {
    const extension = segment(0xf0, [1, 2, 3]);
    expect(cleaned(buildJpeg({ before: [extension] }))).toEqual(buildJpeg());
  });

  it.each([
    ['the largest size', MAX_SIDE, MAX_SIDE],
    ['the smallest size', 1, 1],
  ])('accepts %s', (_name, width, height) => {
    expect(cleanJpeg(buildJpeg({ width, height }), MAX_SIDE)).toMatchObject({ width, height });
  });

  it.each([
    ['too wide', MAX_SIDE + 1, 10],
    ['too high', 10, MAX_SIDE + 1],
  ])('refuses a photo %s', (_name, width, height) => {
    expect(cleanJpeg(buildJpeg({ width, height }), MAX_SIDE)).toEqual({
      ok: false,
      reason: 'too_large',
    });
  });

  const valid = plainJpeg();
  const [tables = Buffer.alloc(0), sof = Buffer.alloc(0), ...scan] = frame();
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  it.each([
    ['an empty body', Buffer.alloc(0)],
    ['a PNG', PNG],
    ['some text', Buffer.from('Bonjour, je ne suis pas une photo.')],
    ['a JPEG cut before its end', valid.subarray(0, valid.length - 2)],
    ['a JPEG cut in its scan data', valid.subarray(0, valid.length - 4)],
    [
      'a JPEG cut after a lone FF',
      Buffer.concat([valid.subarray(0, valid.length - 2), Buffer.from([0xff])]),
    ],
    ['a JPEG cut in a segment', valid.subarray(0, 30)],
    ['a JPEG cut in a segment length', valid.subarray(0, 23)],
    ['a JPEG cut after its start', valid.subarray(0, 2)],
    ['a JPEG cut on fill bytes', Buffer.from([0xff, 0xd8, 0xff, 0xff])],
    ['a start then an end of image, nothing between', Buffer.from([0xff, 0xd8, 0xff, 0xd9])],
    [
      'a frame longer than its components',
      buildJpeg({ body: [tables, segment(0xc0, [8, 0, 8, 0, 16, 1, 1, 0x11, 0, 0]), ...scan] }),
    ],
    [
      'a frame shorter than its components',
      buildJpeg({ body: [tables, segment(0xc0, [8, 0, 8, 0, 16, 2, 1, 0x11, 0]), ...scan] }),
    ],
    [
      'a frame without components',
      buildJpeg({ body: [tables, segment(0xc0, [8, 0, 8, 0, 16, 0]), ...scan] }),
    ],
    ['a restart interval of three bytes', buildJpeg({ before: [segment(0xdd, [0, 4, 0])] })],
    ['a restart interval of one byte', buildJpeg({ before: [segment(0xdd, [4])] })],
    ['bytes where a marker should be', buildJpeg({ before: [Buffer.from([0x00])] })],
    [
      'a segment shorter than its length',
      buildJpeg({ before: [Buffer.from([0xff, 0xe1, 0x00, 0x01])] }),
    ],
    ['a second start of image', buildJpeg({ before: [Buffer.from([0xff, 0xd8])] })],
    ['a reserved marker', buildJpeg({ before: [segment(0x02, [0])] })],
    ['a restart marker outside a scan', buildJpeg({ before: [Buffer.from([0xff, 0xd0])] })],
    ['an end of image before any scan', buildJpeg({ body: [tables, sof] })],
    ['a scan before the frame', buildJpeg({ body: [tables, ...scan, sof] })],
    [
      'a scan header followed by hidden bytes',
      buildJpeg({
        body: [
          tables,
          sof,
          scan[0] ?? Buffer.alloc(0),
          segment(0xda, [1, 1, 0, 0, 63, 0, ...Buffer.from(FAKE_GPS)]),
          scan[2] ?? Buffer.alloc(0),
        ],
      }),
    ],
    [
      'a scan header shorter than its components',
      buildJpeg({
        body: [
          tables,
          sof,
          scan[0] ?? Buffer.alloc(0),
          segment(0xda, [2, 1, 0, 0, 63, 0]),
          scan[2] ?? Buffer.alloc(0),
        ],
      }),
    ],
    [
      'a scan header without components',
      buildJpeg({
        body: [
          tables,
          sof,
          scan[0] ?? Buffer.alloc(0),
          segment(0xda, [0, 0, 63, 0]),
          scan[2] ?? Buffer.alloc(0),
        ],
      }),
    ],
    [
      'a scan header of five components',
      buildJpeg({
        body: [
          tables,
          sof,
          scan[0] ?? Buffer.alloc(0),
          segment(0xda, [5, ...Array.from({ length: 10 }, () => 1), 0, 63, 0]),
          scan[2] ?? Buffer.alloc(0),
        ],
      }),
    ],
    [
      'an empty scan header',
      buildJpeg({
        body: [
          tables,
          sof,
          scan[0] ?? Buffer.alloc(0),
          segment(0xda, []),
          scan[2] ?? Buffer.alloc(0),
        ],
      }),
    ],
    ['two frames', buildJpeg({ body: [tables, sof, sof, ...scan] })],
    [
      'a frame too short to hold a size',
      buildJpeg({ body: [tables, segment(0xc0, [8, 0, 1]), ...scan] }),
    ],
    ['a width of zero', buildJpeg({ width: 0, height: 10 })],
    ['a height of zero', buildJpeg({ width: 10, height: 0 })],
  ])('refuses %s', (_name, input) => {
    expect(cleanJpeg(input, MAX_SIDE)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('calls a broken file invalid even when its frame is too large', () => {
    const broken = buildJpeg({ width: MAX_SIDE + 1, height: 10 });
    expect(cleanJpeg(broken.subarray(0, broken.length - 2), MAX_SIDE)).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });
});
