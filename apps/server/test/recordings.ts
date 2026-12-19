/**
 * Small recordings built byte by byte, for the tests: only the headers Murphy reads are right,
 * the sound itself is silence or zeros. Plain code, without vitest.
 */

function box(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length, 0);
  header.write(type, 4, 'latin1');
  return Buffer.concat([header, payload]);
}

function movieHeader(version: 0 | 1, timescale: number, seconds: number): Buffer {
  const duration = Math.round(seconds * timescale);
  const times = Buffer.alloc(version === 0 ? 16 : 28);
  if (version === 0) {
    times.writeUInt32BE(timescale, 8);
    times.writeUInt32BE(duration, 12);
  } else {
    times.writeUInt32BE(timescale, 16);
    times.writeBigUInt64BE(BigInt(duration), 20);
  }
  // Version, flags, the times, then the rate, the volume, the matrix… left at zero.
  return box('mvhd', Buffer.concat([Buffer.from([version, 0, 0, 0]), times, Buffer.alloc(80)]));
}

export interface M4aOptions {
  seconds: number;
  /** The movie box before the sound, as a file made for the web; the phone writes it after. */
  moovFirst?: boolean;
  version?: 0 | 1;
  timescale?: number;
  /** The sound box with a size on 64 bits. */
  largeMdat?: boolean;
  /** The sound box with a size of 0: it runs to the end of the file (last box only). */
  mdatToEnd?: boolean;
  withoutMoov?: boolean;
}

/** An M4A (AAC in MPEG-4) as Android's recorder writes it: `ftyp`, `free`, `mdat`, `moov`. */
export function m4a(options: M4aOptions): Buffer {
  const fileType = box('ftyp', Buffer.from('M4A \u0000\u0000\u0000\u0000isomM4A ', 'latin1'));
  const sound = Buffer.alloc(64, 0x21);
  let mdat: Buffer;
  if (options.largeMdat === true) {
    const header = Buffer.alloc(16);
    header.writeUInt32BE(1, 0);
    header.write('mdat', 4, 'latin1');
    header.writeBigUInt64BE(BigInt(16 + sound.length), 8);
    mdat = Buffer.concat([header, sound]);
  } else {
    mdat = box('mdat', sound);
    if (options.mdatToEnd === true) mdat.writeUInt32BE(0, 0);
  }
  const moov = box(
    'moov',
    Buffer.concat([
      movieHeader(options.version ?? 0, options.timescale ?? 44_100, options.seconds),
      box('trak', Buffer.alloc(16)),
    ]),
  );
  const movie = options.withoutMoov === true ? [] : [moov];
  const parts = options.moovFirst === true ? [...movie, mdat] : [mdat, ...movie];
  return Buffer.concat([fileType, box('free', Buffer.alloc(0)), ...parts]);
}

export interface WavOptions {
  seconds: number;
  sampleRate: number;
  /** Sizes of 0xFFFFFFFF, as a voice streaming its WAV writes them. */
  streamed?: boolean;
  withoutFmt?: boolean;
}

function chunk(id: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.write(id, 0, 'latin1');
  header.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

/** A WAV of 16-bit mono silence, with a `LIST` chunk between its format and its data. */
export function wav(options: WavOptions): Buffer {
  const byteRate = options.sampleRate * 2;
  const format = Buffer.alloc(16);
  format.writeUInt16LE(1, 0);
  format.writeUInt16LE(1, 2);
  format.writeUInt32LE(options.sampleRate, 4);
  format.writeUInt32LE(byteRate, 8);
  format.writeUInt16LE(2, 12);
  format.writeUInt16LE(16, 14);
  const data = chunk('data', Buffer.alloc(Math.round(options.seconds * byteRate)));
  if (options.streamed === true) data.writeUInt32LE(0xffffffff, 4);
  const chunks = [
    ...(options.withoutFmt === true ? [] : [chunk('fmt ', format)]),
    chunk('LIST', Buffer.from('INFOISFT', 'latin1')),
    data,
  ];
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(
    options.streamed === true ? 0xffffffff : 4 + chunks.reduce((sum, c) => sum + c.length, 0),
    4,
  );
  header.write('WAVE', 8, 'latin1');
  return Buffer.concat([header, ...chunks]);
}

function page(granule: bigint, sequence: number, packet: Buffer): Buffer {
  const header = Buffer.alloc(27);
  header.write('OggS', 0, 'latin1');
  header.writeUInt8(sequence === 0 ? 2 : 0, 5);
  header.writeBigInt64LE(granule, 6);
  header.writeUInt32LE(0x4d75, 14);
  header.writeUInt32LE(sequence, 18);
  // The checksum is left at zero: Murphy does not check it, the recognition decodes the sound.
  const segments: number[] = [];
  let rest = packet.length;
  while (rest >= 255) {
    segments.push(255);
    rest -= 255;
  }
  segments.push(rest);
  header.writeUInt8(segments.length, 26);
  return Buffer.concat([header, Buffer.from(segments), packet]);
}

const OPUS_PRE_SKIP = 312;

export interface OggOptions {
  codec: 'opus' | 'vorbis' | 'flac';
  seconds: number;
  /** The rate of a Vorbis recording; Opus always counts at 48 kHz. */
  sampleRate?: number;
}

/** An Ogg recording: its identification page, a page of sound, then the last page. */
export function ogg(options: OggOptions): Buffer {
  let head: Buffer;
  let last: bigint;
  if (options.codec === 'opus') {
    head = Buffer.alloc(19);
    head.write('OpusHead', 0, 'latin1');
    head.writeUInt8(1, 8);
    head.writeUInt8(1, 9);
    head.writeUInt16LE(OPUS_PRE_SKIP, 10);
    head.writeUInt32LE(48_000, 12);
    last = BigInt(Math.round(options.seconds * 48_000) + OPUS_PRE_SKIP);
  } else if (options.codec === 'vorbis') {
    const rate = options.sampleRate ?? 44_100;
    head = Buffer.alloc(30);
    head.write('\u0001vorbis', 0, 'latin1');
    head.writeUInt8(1, 11);
    head.writeUInt32LE(rate, 12);
    last = BigInt(Math.round(options.seconds * rate));
  } else {
    head = Buffer.from('\u007fFLAC\u0001\u0000\u0000\u0001', 'latin1');
    last = BigInt(Math.round(options.seconds * 44_100));
  }
  return Buffer.concat([
    page(0n, 0, head),
    page(last / 2n, 1, Buffer.alloc(300, 0x11)),
    page(last, 2, Buffer.alloc(40, 0x22)),
  ]);
}
