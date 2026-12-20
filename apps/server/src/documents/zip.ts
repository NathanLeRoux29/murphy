import { crc32, createInflateRaw, inflateRawSync } from 'node:zlib';

import { DocumentError } from './errors.js';

/**
 * The bounds of an archive (Word, spreadsheets): how many entries, and how many bytes all of them
 * make once unzipped, counted as they come out, never as the headers claim.
 */
export interface ZipLimits {
  maxEntries: number;
  maxTotalBytes: number;
}

/** An archive whose every entry was unzipped once within the limits. */
export interface ZipArchive {
  /** The names of the entries, in the order of the central directory. */
  readonly names: readonly string[];
  has(name: string): boolean;
  /** The entry, unzipped, its first `maxBytes` bytes only when given; `undefined` if absent. */
  read(name: string, maxBytes?: number): Buffer | undefined;
  /** `read`, decoded as UTF-8 (a character cut at the end becomes `�`). */
  text(name: string, maxBytes?: number): string | undefined;
  /**
   * The same entries, unzipped as measured and stored, in an archive of their own: what a reader
   * that walks the archive its own way (mammoth) is given, so that it reads nothing else.
   */
  rebuild(): Buffer;
}

interface Entry {
  name: string;
  method: number;
  flags: number;
  /** Where its local header starts. */
  local: number;
  /** Its local header carries the ZIP64 extra field: the sizes of its data descriptor are 8 bytes. */
  zip64: boolean;
  /** Where its compressed data starts, and its length. */
  start: number;
  length: number;
}

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_HEADER = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const DATA_DESCRIPTOR = 0x08074b50;
const END_RECORD_SIZE = 22;
/** The end record is followed by a comment of at most 65 535 bytes. */
const MAX_COMMENT = 0xffff;
const STORED = 0;
const DEFLATED = 8;
/** Bit 0 of the flags of an entry: encrypted. */
const ENCRYPTED = 0x1;
/** Bit 3: its CRC and sizes follow its data (a data descriptor). */
const DESCRIBED_AFTER = 0x8;
/** The ID of the ZIP64 extra field. */
const ZIP64_EXTRA = 0x0001;
/** Bit 11: its name is UTF-8. */
const UTF8_NAME = 0x800;

function unreadable(): DocumentError {
  return new DocumentError('unreadable');
}

/** The end record: searched backwards, past the comment that may follow it. */
function findEnd(bytes: Buffer): number {
  const lowest = Math.max(0, bytes.length - END_RECORD_SIZE - MAX_COMMENT);
  for (let at = bytes.length - END_RECORD_SIZE; at >= lowest; at -= 1) {
    if (bytes.readUInt32LE(at) === END_OF_CENTRAL_DIRECTORY) return at;
  }
  throw unreadable();
}

/**
 * Where the entry, read from `entry.local`, ends: past its data, and past the data descriptor that
 * follows it when its flags say so (with or without its signature, its compressed size the one
 * of the central directory; its sizes on 8 bytes when the local header carries the ZIP64 extra
 * field, as a writer that streams writes them).
 */
function entryEnd(bytes: Buffer, entry: Entry, limit: number): number {
  const after = entry.start + entry.length;
  if ((entry.flags & DESCRIBED_AFTER) === 0) return after;
  const signed = after + 4 <= limit && bytes.readUInt32LE(after) === DATA_DESCRIPTOR;
  const sizes = signed ? after + 4 : after;
  // The CRC, then both sizes: 4 bytes each, or 8 when the local header says ZIP64.
  const length = entry.zip64 ? 20 : 12;
  if (sizes + length > limit) throw unreadable();
  const compressed = entry.zip64
    ? bytes.readBigUInt64LE(sizes + 4)
    : BigInt(bytes.readUInt32LE(sizes + 4));
  if (compressed !== BigInt(entry.length)) throw unreadable();
  return sizes + length;
}

/** Whether the extra fields of a local header hold the ZIP64 one. */
function hasZip64Extra(bytes: Buffer, start: number, end: number): boolean {
  for (let at = start; at + 4 <= end; at += 4 + bytes.readUInt16LE(at + 2)) {
    if (bytes.readUInt16LE(at) === ZIP64_EXTRA) return true;
  }
  return false;
}

/**
 * The entries of the central directory, each checked to lie within the archive. ZIP64 (a count
 * or an offset at its maximum) is not read: no document of 20 MiB needs it.
 *
 * Readers do not all walk an archive the same way: some follow the central directory, others
 * the local headers, and they keep the first or the last of two entries of the same name. So
 * that what is measured here is all any reader can find, the archive must be exactly what its
 * central directory announces: entries of distinct names, laid end to end from its first byte up
 * to the central directory, nothing between them, before it or after it but the end record.
 */
function readEntries(bytes: Buffer, limits: ZipLimits): Entry[] {
  const end = findEnd(bytes);
  const count = bytes.readUInt16LE(end + 10);
  const size = bytes.readUInt32LE(end + 12);
  const central = bytes.readUInt32LE(end + 16);
  if (count === 0xffff || central === 0xffffffff || central + size !== end) throw unreadable();
  if (count > limits.maxEntries) throw new DocumentError('too_complex');
  const entries: Entry[] = [];
  const names = new Set<string>();
  let at = central;
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > end || bytes.readUInt32LE(at) !== CENTRAL_HEADER) throw unreadable();
    const flags = bytes.readUInt16LE(at + 8);
    const method = bytes.readUInt16LE(at + 10);
    const length = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const nameEnd = at + 46 + nameLength;
    if (nameEnd > end) throw unreadable();
    const name = bytes.toString('utf8', at + 46, nameEnd);
    if (names.has(name)) throw unreadable();
    names.add(name);
    if ((flags & ENCRYPTED) !== 0) throw new DocumentError('password');
    if (method !== STORED && method !== DEFLATED) throw unreadable();
    if (local + 30 > central || bytes.readUInt32LE(local) !== LOCAL_HEADER) throw unreadable();
    const extra = local + 30 + bytes.readUInt16LE(local + 26);
    const start = extra + bytes.readUInt16LE(local + 28);
    if (start + length > central) throw unreadable();
    const zip64 = hasZip64Extra(bytes, extra, start);
    entries.push({ name, method, flags, local, zip64, start, length });
    at = nameEnd + extraLength + commentLength;
  }
  if (at !== end) throw unreadable();
  let next = 0;
  for (const entry of [...entries].sort((a, b) => a.local - b.local)) {
    if (entry.local !== next) throw unreadable();
    next = entryEnd(bytes, entry, central);
  }
  if (next !== central) throw unreadable();
  return entries;
}

/** An archive of these entries, stored, their names UTF-8. */
function storedArchive(entries: readonly { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_HEADER, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(UTF8_NAME, 6);
    local.writeUInt16LE(STORED, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(CENTRAL_HEADER, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    local.copy(header, 8, 6, 30);
    header.writeUInt32LE(offset, 42);
    parts.push(local, nameBytes, data);
    centrals.push(header, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const record = Buffer.alloc(END_RECORD_SIZE);
  record.writeUInt32LE(END_OF_CENTRAL_DIRECTORY, 0);
  record.writeUInt16LE(entries.length, 8);
  record.writeUInt16LE(entries.length, 10);
  record.writeUInt32LE(directory.length, 12);
  record.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, record]);
}

/**
 * Unzips a deflated entry as a stream, `budget` bytes at most: the output is counted chunk by
 * chunk and thrown away, so that a ZIP bomb is stopped as soon as it goes past the budget, its
 * memory never held whole. Resolves with the size unzipped.
 */
function measureDeflated(data: Buffer, budget: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const inflater = createInflateRaw();
    let size = 0;
    inflater.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > budget) inflater.destroy(new DocumentError('too_complex'));
    });
    inflater.on('error', (error) => {
      reject(error instanceof DocumentError ? error : unreadable());
    });
    inflater.on('end', () => {
      resolve(size);
    });
    inflater.end(data);
  });
}

/**
 * Opens a ZIP archive and unzips each of its entries once, counting the bytes that come out:
 * more than `maxEntries` entries, or more than `maxTotalBytes` bytes unzipped in all (entries
 * that share their data counted each time), and the archive is refused (`too_complex`). An
 * encrypted entry refuses it too (`password`), and so does anything malformed (`unreadable`).
 * The entries are then read again on demand, each within what was measured.
 */
export async function openZip(data: Uint8Array, limits: ZipLimits): Promise<ZipArchive> {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (bytes.length < END_RECORD_SIZE) throw unreadable();
  const entries = readEntries(bytes, limits);
  let left = limits.maxTotalBytes;
  const sizes = new Map<Entry, number>();
  for (const entry of entries) {
    const compressed = bytes.subarray(entry.start, entry.start + entry.length);
    const size = entry.method === STORED ? entry.length : await measureDeflated(compressed, left);
    if (size > left) throw new DocumentError('too_complex');
    left -= size;
    sizes.set(entry, size);
  }
  const byName = new Map(entries.map((entry) => [entry.name, entry]));

  const read = (name: string, maxBytes = Infinity): Buffer | undefined => {
    const entry = byName.get(name);
    if (entry === undefined) return undefined;
    const compressed = bytes.subarray(entry.start, entry.start + entry.length);
    const whole =
      entry.method === STORED
        ? compressed
        : inflateRawSync(compressed, { maxOutputLength: Math.max(1, sizes.get(entry) ?? 0) });
    return whole.length > maxBytes ? whole.subarray(0, maxBytes) : whole;
  };
  return {
    names: entries.map(({ name }) => name),
    has: (name) => byName.has(name),
    read,
    text: (name, maxBytes) => read(name, maxBytes)?.toString('utf8'),
    rebuild: () =>
      storedArchive(entries.map(({ name }) => ({ name, data: read(name) ?? Buffer.alloc(0) }))),
  };
}
