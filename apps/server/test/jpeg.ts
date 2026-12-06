/**
 * Tiny JPEG files built byte by byte, for the tests of the photos: their structure is that of a
 * real JPEG (markers, segments, scan data), but no test decodes them, and no real photo is used.
 */

const SOI = [0xff, 0xd8];
const EOI = [0xff, 0xd9];

/** A segment: `FF <marker>`, its length on two bytes (itself included), then its payload. */
export function segment(marker: number, payload: readonly number[] | Uint8Array): Buffer {
  const length = payload.length + 2;
  return Buffer.from([0xff, marker, length >> 8, length & 0xff, ...payload]);
}

function ascii(text: string): number[] {
  return [...Buffer.from(text, 'latin1')];
}

/** The fake position hidden in the EXIF segment: it must never be found in a stored photo. */
export const FAKE_GPS = 'GPS 48.8584 N 2.2945 E';

/** APP0 JFIF, kept. */
export const JFIF = segment(0xe0, [...ascii('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
/** APP14 Adobe, kept: it says how the colours are coded. */
export const ADOBE = segment(0xee, [...ascii('Adobe'), 0, 100, 0, 0, 0, 0, 1]);
/** APP1 EXIF with a fake GPS position, removed. */
export const EXIF_WITH_GPS = segment(0xe1, [
  ...ascii('Exif\0\0'),
  ...ascii('MM\0*'),
  0,
  0,
  0,
  8,
  ...ascii(FAKE_GPS),
]);
/** APP1 XMP, removed. */
export const XMP = segment(
  0xe1,
  ascii('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>lieu</x:xmpmeta>'),
);
/** APP2 ICC profile, kept: the colour profile, nothing personal. Chunk 1 of 1. */
export const ICC = segment(0xe2, [...ascii('ICC_PROFILE\0'), 1, 1, ...ascii('profil')]);
/** A JFIF segment with a thumbnail of 1 x 1 pixel: the picture before a crop, say. */
export const JFIF_WITH_THUMBNAIL = segment(0xe0, [
  ...ascii('JFIF\0'),
  1,
  1,
  0,
  0,
  1,
  0,
  1,
  1,
  1,
  0xaa,
  0xbb,
  0xcc,
]);
/** A JFIF segment that hides a GPS position after its header. */
export const JFIF_WITH_GPS = segment(0xe0, [
  ...ascii('JFIF\0'),
  1,
  1,
  0,
  0,
  1,
  0,
  1,
  0,
  0,
  ...ascii(FAKE_GPS),
]);
/** An Adobe segment that hides text after its header. */
export const ADOBE_WITH_TEXT = segment(0xee, [
  ...ascii('Adobe'),
  0,
  100,
  0,
  0,
  0,
  0,
  1,
  ...ascii(FAKE_GPS),
]);
/** APP14 that is not Adobe's, removed: as long as Adobe's header, so only its name tells it. */
export const OTHER_APP14 = segment(0xee, ascii('Autre\0texte de test'));
/** A restart interval (DRI): two bytes, kept. */
export const RESTART_INTERVAL = segment(0xdd, [0, 4]);
/** APP2 that is no ICC profile (FlashPix), removed. */
export const OTHER_APP2 = segment(0xe2, ascii('FPXR\0autre'));
/** What a motion photo glues after the end of the image: a video, with its sound. */
export const MOTION_PHOTO_VIDEO = Buffer.from('\0\0\0\x18ftypmp42 video et son de la scene');
/** APP13 Photoshop (IPTC), removed. */
export const IPTC = segment(0xed, ascii('Photoshop 3.0\0legende'));
/** APP0 that is not JFIF, removed. */
export const OTHER_APP0 = segment(0xe0, ascii('AVI1\0autre'));
/** A comment, removed. */
export const COMMENT = segment(0xfe, ascii('commentaire de test'));

const DQT = segment(0xdb, [0, ...Array.from({ length: 64 }, () => 1)]);
const DHT = segment(0xc4, [0, ...Array.from({ length: 16 }, (_, i) => (i === 0 ? 1 : 0)), 0]);
const SOS_HEADER = segment(0xda, [1, 1, 0, 0, 63, 0]);
/** Scan data with a stuffed byte (`FF 00`) and a restart marker (`FF D0`), as encoders write them. */
const SCAN_DATA = Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78, 0x9a]);

/** A start of frame: baseline (`C0`) unless told otherwise, one grey component. */
export function startOfFrame(width: number, height: number, marker = 0xc0): Buffer {
  return segment(marker, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]);
}

export interface JpegParts {
  width?: number;
  height?: number;
  /** Segments put between the start of image and the tables: metadata, say. */
  before?: readonly Buffer[];
  /** Replaces the frame and its scan, from the tables to the end of the scan data. */
  body?: readonly Buffer[];
  /** Bytes after the end of image. */
  trailer?: Buffer;
}

/** The kept part of a JPEG: the frame, its tables and one scan, without the start and end markers. */
export function frame(width = 16, height = 8): Buffer[] {
  return [DQT, startOfFrame(width, height), DHT, SOS_HEADER, SCAN_DATA];
}

/** A second scan, as a progressive JPEG has: a table, then a scan header and its data. */
export function secondScan(): Buffer[] {
  return [DHT, SOS_HEADER, Buffer.from([0x01, 0xff, 0x00, 0x02])];
}

export function buildJpeg(parts: JpegParts = {}): Buffer {
  return Buffer.concat([
    Buffer.from(SOI),
    ...(parts.before ?? []),
    ...(parts.body ?? frame(parts.width, parts.height)),
    Buffer.from(EOI),
    parts.trailer ?? Buffer.alloc(0),
  ]);
}

/** A valid JPEG of exactly `bytes` bytes: its scan data is padded. */
export function jpegOfSize(bytes: number): Buffer {
  const [tables = Buffer.alloc(0), sof = Buffer.alloc(0), huffman = Buffer.alloc(0)] = frame();
  const head = [tables, sof, huffman, SOS_HEADER];
  const used = SOI.length + EOI.length + head.reduce((total, part) => total + part.length, 0);
  return buildJpeg({ body: [...head, Buffer.alloc(bytes - used, 0x2a)] });
}

/** A valid JPEG whose scan data is `data`: bytes a test can look for, say. */
export function jpegWithScanData(data: Buffer): Buffer {
  const [tables = Buffer.alloc(0), sof = Buffer.alloc(0), huffman = Buffer.alloc(0)] = frame();
  return buildJpeg({ body: [tables, sof, huffman, SOS_HEADER, data] });
}

/** A valid JPEG without metadata, as the app sends them. */
export function plainJpeg(width = 16, height = 8): Buffer {
  return buildJpeg({ width, height, before: [JFIF] });
}
