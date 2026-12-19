import { createInflateRaw, inflateRawSync } from 'node:zlib';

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
}

interface Entry {
  name: string;
  method: number;
  /** Where its compressed data starts, and its length. */
  start: number;
  length: number;
}

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_HEADER = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const END_RECORD_SIZE = 22;
/** The end record is followed by a comment of at most 65 535 bytes. */
const MAX_COMMENT = 0xffff;
const STORED = 0;
const DEFLATED = 8;
/** Bit 0 of the flags of an entry: encrypted. */
const ENCRYPTED = 0x1;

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
 * The entries of the central directory, each checked to lie within the archive. ZIP64 (a count
 * or an offset at its maximum) is not read: no document of 20 MiB needs it.
 */
function readEntries(bytes: Buffer, limits: ZipLimits): Entry[] {
  const end = findEnd(bytes);
  const count = bytes.readUInt16LE(end + 10);
  const size = bytes.readUInt32LE(end + 12);
  let at = bytes.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff || at + size > end) throw unreadable();
  if (count > limits.maxEntries) throw new DocumentError('too_complex');
  const entries: Entry[] = [];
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
    if ((flags & ENCRYPTED) !== 0) throw new DocumentError('password');
    if (method !== STORED && method !== DEFLATED) throw unreadable();
    if (local + 30 > bytes.length || bytes.readUInt32LE(local) !== LOCAL_HEADER) {
      throw unreadable();
    }
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    if (start + length > bytes.length) throw unreadable();
    entries.push({ name, method, start, length });
    at = nameEnd + extraLength + commentLength;
  }
  return entries;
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
  const byName = new Map<string, Entry>();
  // The first of two entries of the same name, as the readers of documents take it.
  for (const entry of entries) if (!byName.has(entry.name)) byName.set(entry.name, entry);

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
  };
}
