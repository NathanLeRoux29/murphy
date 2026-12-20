import { describe, expect, it } from 'vitest';

import { buildZip, buildZipEntries } from '../../test/documents.js';
import { DocumentError } from './errors.js';
import { openZip, type ZipLimits } from './zip.js';

const LIMITS: ZipLimits = { maxEntries: 10, maxTotalBytes: 1024 * 1024 };

async function failure(bytes: Uint8Array, limits = LIMITS): Promise<string | undefined> {
  try {
    await openZip(bytes, limits);
    return undefined;
  } catch (error) {
    if (error instanceof DocumentError) return error.reason;
    throw error;
  }
}

describe('openZip', () => {
  it('lists the entries and reads them, stored or deflated', async () => {
    const zip = await openZip(
      buildZip({ mimetype: 'application/test', 'dossier/été.xml': '<a>é</a>'.repeat(100) }),
      LIMITS,
    );
    expect(zip.names).toEqual(['mimetype', 'dossier/été.xml']);
    expect(zip.has('mimetype')).toBe(true);
    expect(zip.has('absent.xml')).toBe(false);
    expect(zip.text('mimetype')).toBe('application/test');
    expect(zip.text('dossier/été.xml')).toBe('<a>é</a>'.repeat(100));
    expect(zip.text('absent.xml')).toBeUndefined();
  });

  it('reads the head of an entry only, when asked', async () => {
    const zip = await openZip(buildZip({ 'a.xml': 'abcdef'.repeat(1000) }), LIMITS);
    expect(zip.text('a.xml', 10)).toBe('abcdefabcd');
  });

  it('refuses an archive of more entries than the limit', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 11 }, (_, i) => [`f${String(i)}.txt`, 'x']),
    );
    expect(await failure(buildZip(files))).toBe('too_complex');
  });

  it('refuses an archive that unzips to more than the limit, whatever its headers claim', async () => {
    // About 2 MiB of zeros, a few kilobytes once compressed, claiming 10 bytes: a ZIP bomb.
    const bomb = buildZip(
      { 'a.xml': new Uint8Array(2 * 1024 * 1024) },
      { 'a.xml': { claimedSize: 10 } },
    );
    expect(bomb.length).toBeLessThan(10_000);
    expect(await failure(bomb)).toBe('too_complex');
  });

  it('counts every entry against the limit, the same data counted each time', async () => {
    const half = new Uint8Array(600 * 1024);
    expect(await failure(buildZip({ 'a.xml': half, 'b.xml': half }))).toBe('too_complex');
    await expect(openZip(buildZip({ 'a.xml': half }), LIMITS)).resolves.toBeDefined();
  });

  it('tells an archive whose entries are encrypted', async () => {
    const zip = buildZip({ 'a.xml': '<a/>' }, { 'a.xml': { encrypted: true } });
    expect(await failure(zip)).toBe('password');
  });

  it.each([
    [
      'an unknown method of compression',
      buildZip({ 'a.xml': '<a/>' }, { 'a.xml': { method: 12 } }),
    ],
    ['an archive cut short', buildZip({ 'a.xml': '<a/>'.repeat(50) }).subarray(0, 60)],
    ['no archive at all', Buffer.from('PK\u0003\u0004 mais rien après')],
    [
      'deflated data that is not',
      buildZip({ 'a.xml': Buffer.from('pas compressé') }, { 'a.xml': { method: 8 } }).fill(
        0xff,
        30 + 'a.xml'.length,
        30 + 'a.xml'.length + 4,
      ),
    ],
  ])('finds %s unreadable', async (_case, bytes) => {
    expect(await failure(bytes)).toBe('unreadable');
  });

  it('reads an archive whose sizes follow the data of its entries, as streaming writers write them', async () => {
    for (const descriptor of [true, 'unsigned'] as const) {
      const zip = await openZip(
        buildZipEntries([
          { name: 'a.xml', content: '<a/>'.repeat(20), descriptor },
          { name: 'b.xml', content: 'bé', method: 0, descriptor },
        ]),
        LIMITS,
      );
      expect(zip.text('a.xml')).toBe('<a/>'.repeat(20));
      expect(zip.text('b.xml')).toBe('bé');
    }
  });

  it('reads an archive streamed with ZIP64 sizes after the data of its entries', async () => {
    for (const descriptor of [true, 'unsigned'] as const) {
      const zip = await openZip(
        buildZipEntries([
          { name: 'a.xml', content: '<a/>'.repeat(20), descriptor, zip64: true },
          { name: 'b.xml', content: 'bé', descriptor, zip64: true },
        ]),
        LIMITS,
      );
      expect(zip.text('a.xml')).toBe('<a/>'.repeat(20));
      expect(zip.text('b.xml')).toBe('bé');
    }
  });

  it('finds unreadable a ZIP64 data descriptor whose size is not the one announced', async () => {
    const zip = buildZipEntries([
      { name: 'a.xml', content: '<a/>', descriptor: true, zip64: true },
    ]);
    // The compressed size of the descriptor (8 bytes, after its signature and CRC), one too many.
    const central = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    const at = central - 24 + 8;
    zip.writeUInt32LE(zip.readUInt32LE(at) + 1, at);
    expect(await failure(zip)).toBe('unreadable');
  });

  it('finds two entries of the same name unreadable: readers do not agree on which one counts', async () => {
    const twice = buildZipEntries([
      { name: 'a.xml', content: '<a/>' },
      { name: 'a.xml', content: '<b/>' },
    ]);
    expect(await failure(twice)).toBe('unreadable');
  });

  it('finds an entry the central directory hides unreadable, however small it seems', async () => {
    // A second `a.xml` of 2 MiB, a few kilobytes compressed, that the central directory leaves out:
    // a reader that walks the local headers would unzip it, uncounted.
    const hidden = buildZipEntries([
      { name: 'a.xml', content: '<a/>' },
      { name: 'a.xml', content: new Uint8Array(2 * 1024 * 1024), hidden: true },
    ]);
    expect(hidden.length).toBeLessThan(10_000);
    expect(await failure(hidden)).toBe('unreadable');
    const first = buildZipEntries([
      { name: 'b.xml', content: new Uint8Array(2 * 1024 * 1024), hidden: true },
      { name: 'a.xml', content: '<a/>' },
    ]);
    expect(await failure(first)).toBe('unreadable');
  });

  it('finds bytes that no header announces, between the entries, unreadable', async () => {
    const gap = buildZipEntries([
      { name: 'a.xml', content: '<a/>', trailing: 1 },
      { name: 'b.xml', content: '<b/>' },
    ]);
    expect(await failure(gap)).toBe('unreadable');
    const beforeCentral = buildZipEntries([{ name: 'a.xml', content: '<a/>', trailing: 64 }]);
    expect(await failure(beforeCentral)).toBe('unreadable');
  });

  it('finds two entries that share their data unreadable', async () => {
    const zip = buildZip({ 'a.xml': '<a/>', 'b.xml': '<b/>' });
    // The second entry of the central directory pointed at the local header of the first.
    const second = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    zip.writeUInt32LE(0, second + 42);
    expect(await failure(zip)).toBe('unreadable');
  });

  it('rebuilds the archive from its measured entries only, stored, for a reader of its own', async () => {
    const zip = await openZip(
      buildZip({ mimetype: 'application/test', 'dossier/été.xml': '<a>é</a>'.repeat(100) }),
      LIMITS,
    );
    const rebuilt = zip.rebuild();
    const again = await openZip(rebuilt, LIMITS);
    expect(again.names).toEqual(['mimetype', 'dossier/été.xml']);
    expect(again.text('dossier/été.xml')).toBe('<a>é</a>'.repeat(100));
    // Stored: its data appear as they are, and each local header says method 0.
    expect(rebuilt.includes(Buffer.from('<a>é</a><a>é</a>'))).toBe(true);
    expect(rebuilt.readUInt16LE(8)).toBe(0);
  });

  it('finds an entry whose data lies outside the archive unreadable', async () => {
    const zip = buildZip({ 'a.xml': '<a/>' });
    // The offset of the local header, in the central directory, pointed past the end.
    const central = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    zip.writeUInt32LE(zip.length + 100, central + 42);
    expect(await failure(zip)).toBe('unreadable');
  });
});
