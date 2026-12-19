/** The recordings the server takes: M4A (AAC) as the phone records it, Ogg (Opus, Vorbis), WAV. */
export type RecordingFormat = 'm4a' | 'ogg' | 'wav';

/**
 * What a recording is, read from its headers alone: its format and its duration in seconds, or
 * why it cannot be taken. `empty`: no byte; `unknown`: no format the server takes; `unreadable`:
 * a known format, but its headers are cut short or wrong.
 */
export type RecordingInspection =
  | { ok: true; format: RecordingFormat; seconds: number }
  | { ok: false; problem: 'empty' | 'unknown' | 'unreadable' };

const UNREADABLE = { ok: false, problem: 'unreadable' } as const;
const UNKNOWN = { ok: false, problem: 'unknown' } as const;

function startsWith(data: Buffer, text: string, at = 0): boolean {
  return data.length >= at + text.length && data.toString('latin1', at, at + text.length) === text;
}

function duration(format: RecordingFormat, seconds: number): RecordingInspection {
  return Number.isFinite(seconds) && seconds >= 0 ? { ok: true, format, seconds } : UNREADABLE;
}

/** A box of an MPEG-4 file: its type, and where its content starts and ends. */
interface Box {
  type: string;
  start: number;
  end: number;
}

/** The boxes between `start` and `end`, or `undefined` if one runs past the end or is too small. */
function boxesOf(data: Buffer, start: number, end: number): Box[] | undefined {
  const boxes: Box[] = [];
  let at = start;
  while (at < end) {
    if (end - at < 8) return undefined;
    let size = data.readUInt32BE(at);
    const type = data.toString('latin1', at + 4, at + 8);
    let header = 8;
    if (size === 1) {
      if (end - at < 16) return undefined;
      const large = data.readBigUInt64BE(at + 8);
      if (large > BigInt(end - at)) return undefined;
      size = Number(large);
      header = 16;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < header || at + size > end) return undefined;
    boxes.push({ type, start: at + header, end: at + size });
    at += size;
  }
  return boxes;
}

/** M4A: the duration of the movie header (`moov` › `mvhd`), wherever the movie box stands. */
function inspectMpeg4(data: Buffer): RecordingInspection {
  const moov = boxesOf(data, 0, data.length)?.find((found) => found.type === 'moov');
  if (moov === undefined) return UNREADABLE;
  const mvhd = boxesOf(data, moov.start, moov.end)?.find((found) => found.type === 'mvhd');
  if (mvhd === undefined || mvhd.end - mvhd.start < 20) return UNREADABLE;
  const version = data.readUInt8(mvhd.start);
  const length = version === 1 ? 32 : 20;
  if (mvhd.end - mvhd.start < length) return UNREADABLE;
  const timescale = data.readUInt32BE(mvhd.start + (version === 1 ? 20 : 12));
  const units =
    version === 1
      ? Number(data.readBigUInt64BE(mvhd.start + 24))
      : data.readUInt32BE(mvhd.start + 16);
  if (timescale === 0) return UNREADABLE;
  return duration('m4a', units / timescale);
}

/** WAV: the size of its data over its bytes per second; a streamed WAV, the bytes it holds. */
function inspectWav(data: Buffer): RecordingInspection {
  let byteRate: number | undefined;
  let at = 12;
  while (at + 8 <= data.length) {
    const id = data.toString('latin1', at, at + 4);
    const size = data.readUInt32LE(at + 4);
    const start = at + 8;
    if (id === 'fmt ') {
      if (start + 12 > data.length) return UNREADABLE;
      byteRate = data.readUInt32LE(start + 8);
    } else if (id === 'data') {
      if (byteRate === undefined || byteRate === 0) return UNREADABLE;
      return duration('wav', Math.min(size, data.length - start) / byteRate);
    }
    // Chunks are padded to an even size.
    at = start + size + (size % 2);
  }
  return UNREADABLE;
}

/** An Ogg page: where its header starts, its granule position and where its content starts. */
function oggPage(data: Buffer, at: number): { granule: bigint; content: number } | undefined {
  if (!startsWith(data, 'OggS', at) || at + 27 > data.length) return undefined;
  const segments = data.readUInt8(at + 26);
  const content = at + 27 + segments;
  if (content > data.length) return undefined;
  let length = 0;
  for (let index = 0; index < segments; index += 1) length += data.readUInt8(at + 27 + index);
  if (content + length > data.length) return undefined;
  return { granule: data.readBigInt64LE(at + 6), content };
}

/** The granule position of the last whole page that ends a packet (not -1). */
function lastGranule(data: Buffer): bigint | undefined {
  for (let at = data.lastIndexOf('OggS'); at > 0; at = data.lastIndexOf('OggS', at - 1)) {
    const found = oggPage(data, at);
    if (found !== undefined && found.granule >= 0n) return found.granule;
  }
  return undefined;
}

/** Ogg: the granule position of the last page, at 48 kHz less the pre-skip for Opus. */
function inspectOgg(data: Buffer): RecordingInspection {
  const first = oggPage(data, 0);
  if (first === undefined) return UNREADABLE;
  let skip: number;
  let rate: number;
  if (startsWith(data, 'OpusHead', first.content)) {
    if (first.content + 16 > data.length) return UNREADABLE;
    skip = data.readUInt16LE(first.content + 10);
    rate = 48_000;
  } else if (startsWith(data, '\u0001vorbis', first.content)) {
    if (first.content + 16 > data.length) return UNREADABLE;
    skip = 0;
    rate = data.readUInt32LE(first.content + 12);
  } else {
    return UNKNOWN;
  }
  const granule = lastGranule(data);
  if (granule === undefined || rate === 0) return UNREADABLE;
  return duration('ogg', Math.max(0, Number(granule) - skip) / rate);
}

/**
 * The format and the duration of a recording, read from its headers, before the recognition
 * decodes it. Not a decoder: a sound wrong beyond its headers is the recognition's to refuse.
 */
export function inspectRecording(data: Buffer): RecordingInspection {
  if (data.length === 0) return { ok: false, problem: 'empty' };
  if (startsWith(data, 'ftyp', 4)) return inspectMpeg4(data);
  if (startsWith(data, 'RIFF') && startsWith(data, 'WAVE', 8)) return inspectWav(data);
  if (startsWith(data, 'OggS')) return inspectOgg(data);
  return UNKNOWN;
}
