/**
 * The check of a JPEG sent by the app, written by hand: it walks the segments once, never decodes
 * the image, and copies only what a decoder needs, so that no metadata (the GPS position of an
 * EXIF segment first) is ever stored.
 *
 * The frame header (SOF), the scan headers (SOS) and the restart interval (DRI) must have their
 * exact length: nothing can hide after their fields. Bytes hidden inside the tables (DQT, DHT) are
 * still possible: only a malicious client could put
 * some there, and it could already hide them in the compressed data, which no check can tell from
 * the image.
 */

export type JpegCheck =
  | { ok: true; width: number; height: number; data: Buffer }
  | { ok: false; reason: 'invalid' | 'too_large' };

const INVALID: JpegCheck = { ok: false, reason: 'invalid' };

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const APP0 = 0xe0;
const APP2 = 0xe2;
const APP14 = 0xee;

const DRI = 0xdd;

/** The tables a decoder needs, kept as they are: quantization (DQT) and Huffman (DHT). */
const TABLES = new Set([0xdb, 0xc4]);

/** The frames read: baseline (`C0`), extended sequential (`C1`) and progressive (`C2`). */
const FRAMES = new Set([0xc0, 0xc1, 0xc2]);

/**
 * The other starts of frame (`C3` to `CF`, but for DHT `C4`, JPG `C8` and DAC `CC`): lossless,
 * hierarchical or arithmetic-coded, which no phone writes. Refused.
 */
function isOtherFrame(marker: number): boolean {
  return marker >= 0xc3 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function isRestart(marker: number): boolean {
  return marker >= 0xd0 && marker <= 0xd7;
}

function startsWith(payload: Buffer, text: string): boolean {
  return payload.subarray(0, text.length).equals(Buffer.from(text, 'latin1'));
}

/** A segment rebuilt from `payload`: `FF <marker>`, its length, then the payload. */
function rebuilt(marker: number, payload: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

/** JFIF's header: identifier, version, units, densities; the thumbnail size follows it. */
const JFIF_HEADER = 12;
/** Adobe's header: identifier, version, two flag words and the colour transform. */
const ADOBE_HEADER = 12;
/** An ICC chunk's header: identifier, then the chunk's number and the number of chunks. */
const ICC_HEADER = 14;

/**
 * The application segments kept, which say how to read the colours, and are cut so as to hold
 * nothing else: APP0 JFIF rewritten to its bare 16 bytes with a thumbnail of 0 x 0 (a thumbnail
 * may show the picture before a crop), APP14 Adobe cut to its header, APP2 ICC profile whose chunk
 * header is checked (the profile itself holds nothing personal). `undefined` for any other.
 */
function keptApplication(marker: number, payload: Buffer): Buffer | undefined {
  if (marker === APP0 && startsWith(payload, 'JFIF\0') && payload.length >= JFIF_HEADER + 2) {
    return rebuilt(APP0, Buffer.concat([payload.subarray(0, JFIF_HEADER), Buffer.from([0, 0])]));
  }
  if (marker === APP14 && startsWith(payload, 'Adobe') && payload.length >= ADOBE_HEADER) {
    return rebuilt(APP14, payload.subarray(0, ADOBE_HEADER));
  }
  if (marker === APP2 && startsWith(payload, 'ICC_PROFILE\0') && payload.length >= ICC_HEADER) {
    const chunk = payload.readUInt8(12);
    const chunks = payload.readUInt8(13);
    if (chunk >= 1 && chunk <= chunks) return rebuilt(APP2, payload);
  }
  return undefined;
}

/**
 * Where the entropy-coded data that starts at `from` ends: at the first marker that is neither a
 * stuffed byte (`FF 00`) nor a restart (`FF D0` to `FF D7`); `undefined` when the file ends first.
 */
function endOfScan(input: Buffer, from: number): number | undefined {
  for (let pos = from; pos < input.length; pos += 1) {
    if (input[pos] !== 0xff) continue;
    const next = input[pos + 1];
    if (next === undefined) return undefined;
    if (next !== 0x00 && !isRestart(next)) return pos;
    pos += 1;
  }
  return undefined;
}

/**
 * Checks that `input` is a well-formed JPEG (start and end markers, segments within the file, one
 * frame (baseline, extended or progressive) before the first scan), reads its size, and returns a
 * copy holding only the frame, its tables, its scans, and APP0 JFIF, APP2 ICC profile and APP14
 * Adobe cut to what says how to read the colours: every other segment and the bytes after the end
 * of the image (the video of a motion photo) are dropped. A well-formed JPEG with a side over
 * `maxSide` is `too_large`.
 */
export function cleanJpeg(input: Buffer, maxSide: number): JpegCheck {
  if (input.length < 2 || input[0] !== 0xff || input[1] !== SOI) return INVALID;
  const parts: Buffer[] = [input.subarray(0, 2)];
  let size: { width: number; height: number } | undefined;
  let scanned = false;
  let pos = 2;
  for (;;) {
    if (input[pos] !== 0xff) return INVALID;
    // Fill bytes: any number of FF before the marker.
    while (input[pos] === 0xff) pos += 1;
    const marker = input[pos];
    if (marker === undefined) return INVALID;
    const markerAt = pos - 1;
    pos += 1;
    if (marker === EOI) {
      if (size === undefined || !scanned) return INVALID;
      if (size.width > maxSide || size.height > maxSide) return { ok: false, reason: 'too_large' };
      parts.push(input.subarray(markerAt, pos));
      return { ok: true, ...size, data: Buffer.concat(parts) };
    }
    // Reserved markers, a second start of image, and the markers without a length (a restart
    // outside a scan, TEM): none belongs here.
    if (marker < 0xc0 || marker === SOI || isRestart(marker) || isOtherFrame(marker)) {
      return INVALID;
    }
    if (pos + 2 > input.length) return INVALID;
    const length = input.readUInt16BE(pos);
    if (length < 2 || pos + length > input.length) return INVALID;
    const payload = input.subarray(pos + 2, pos + length);
    const bytes = input.subarray(markerAt, pos + length);
    pos += length;
    if (FRAMES.has(marker)) {
      // Exactly its components, 3 bytes each: nothing hidden after them.
      const components = payload.length >= 6 ? payload.readUInt8(5) : 0;
      if (size !== undefined || components === 0 || payload.length !== 6 + 3 * components) {
        return INVALID;
      }
      const height = payload.readUInt16BE(1);
      const width = payload.readUInt16BE(3);
      if (width === 0 || height === 0) return INVALID;
      size = { width, height };
      parts.push(bytes);
    } else if (marker === SOS) {
      // Exactly its components, 2 bytes each, from 1 to 4, then 3 bytes of spectral selection.
      const components = payload.length >= 1 ? payload.readUInt8(0) : 0;
      if (size === undefined || components < 1 || components > 4) return INVALID;
      if (payload.length !== 4 + 2 * components) return INVALID;
      const end = endOfScan(input, pos);
      if (end === undefined) return INVALID;
      parts.push(bytes, input.subarray(pos, end));
      pos = end;
      scanned = true;
    } else if (marker === DRI) {
      if (payload.length !== 2) return INVALID;
      parts.push(bytes);
    } else if (TABLES.has(marker)) {
      parts.push(bytes);
    } else {
      const kept = keptApplication(marker, payload);
      if (kept !== undefined) parts.push(kept);
    }
    // Anything else is dropped: the other APPn segments (EXIF, XMP, IPTC, FlashPix...), the
    // comments (`FE`), and the extensions no decoder of a photo needs.
  }
}
