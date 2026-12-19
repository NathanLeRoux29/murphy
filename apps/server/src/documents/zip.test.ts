import { describe, expect, it } from 'vitest';

import { buildZip } from '../../test/documents.js';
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

  it('finds an entry whose data lies outside the archive unreadable', async () => {
    const zip = buildZip({ 'a.xml': '<a/>' });
    // The offset of the local header, in the central directory, pointed past the end.
    const central = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    zip.writeUInt32LE(zip.length + 100, central + 42);
    expect(await failure(zip)).toBe('unreadable');
  });
});
