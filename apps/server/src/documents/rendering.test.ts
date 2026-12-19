import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { buildPdf } from '../../test/documents.js';
import { buildJpeg, EXIF_WITH_GPS, FAKE_GPS, JFIF, plainJpeg } from '../../test/jpeg.js';
import { cleanJpeg } from '../photos/jpeg.js';
import {
  createPageRenderer,
  MAX_RENDERED_PAGES,
  MAX_WAITING_PAGE_RENDERINGS,
  PAGE_RENDERER_RSS_MB,
  PAGE_RENDERING_TIMEOUT_MS,
  RENDERED_PAGE_SIDE,
} from './rendering.js';

const dir = mkdtempSync(join(tmpdir(), 'murphy-rendering-'));

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A program that stands for pdftoppm: a shell script run with the arguments the renderer gives
 * (`-f <page> …`), without any environment, as pdftoppm would be.
 */
function fakeRenderer(name: string, script: string): string {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o700);
  return file;
}

/** A file the fake programs print. */
function fixture(name: string, data: Buffer): string {
  const file = join(dir, name);
  writeFileSync(file, data);
  return file;
}

function silentLog() {
  return { warn: vi.fn<(details: object, message: string) => void>() };
}

/** A scanned PDF of `count` pages: no text, a grey rectangle on each. */
function scanned(count: number): Buffer {
  return buildPdf(Array.from({ length: count }, () => []));
}

describe('createPageRenderer', () => {
  it(`renders the first ${String(MAX_RENDERED_PAGES)} pages of a scanned PDF as JPEG, ${String(RENDERED_PAGE_SIDE)} px on their long side`, async () => {
    expect(MAX_RENDERED_PAGES).toBe(10);
    expect(RENDERED_PAGE_SIDE).toBe(1600);
    const rendering = await createPageRenderer(silentLog()).renderPages(scanned(12), 12);
    expect(rendering.ok).toBe(true);
    const pages = rendering.ok ? rendering.pages : [];
    expect(pages.map(({ position }) => position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (const page of pages) {
      // An A4 page: 1600 px high, its width in proportion.
      expect(page.height).toBe(1600);
      expect(page.width).toBeGreaterThan(1100);
      expect(page.width).toBeLessThan(1150);
      expect(cleanJpeg(page.data, RENDERED_PAGE_SIDE)).toMatchObject({
        ok: true,
        width: page.width,
        height: page.height,
      });
    }
  });

  it('renders every page of a short PDF, and as many as it has when its count is unknown', async () => {
    const renderer = createPageRenderer(silentLog());
    const three = await renderer.renderPages(scanned(3), 3);
    expect(three.ok && three.pages.map(({ position }) => position)).toEqual([1, 2, 3]);
    const unknown = await renderer.renderPages(scanned(2), undefined);
    expect(unknown.ok && unknown.pages.map(({ position }) => position)).toEqual([1, 2]);
  });

  it('keeps nothing of a page but its picture: no metadata', async () => {
    const jpeg = fixture('gps.jpg', buildJpeg({ before: [JFIF, EXIF_WITH_GPS] }));
    const command = fakeRenderer('gps.sh', `/bin/cat ${jpeg}`);
    const rendering = await createPageRenderer(silentLog(), { command }).renderPages(scanned(1), 1);
    expect(rendering).toMatchObject({ ok: true, pages: [{ position: 1, width: 16, height: 8 }] });
    const data = rendering.ok ? rendering.pages[0]?.data : undefined;
    expect(data?.includes(FAKE_GPS)).toBe(false);
    expect(data).toEqual(plainJpeg());
  });

  it('finds unreadable a PDF whose first page cannot be rendered', async () => {
    const log = silentLog();
    const renderer = createPageRenderer(log);
    expect(await renderer.renderPages(Buffer.from('%PDF-1.4\nrien'), 3)).toEqual({
      ok: false,
      reason: 'unreadable',
    });
    const tooLarge = fixture('large.jpg', plainJpeg(RENDERED_PAGE_SIDE + 1, 10));
    const command = fakeRenderer('large.sh', `/bin/cat ${tooLarge}`);
    expect(await createPageRenderer(log, { command }).renderPages(scanned(1), 1)).toEqual({
      ok: false,
      reason: 'unreadable',
    });
  });

  it('keeps the pages rendered before one that cannot be', async () => {
    const jpeg = fixture('page.jpg', plainJpeg());
    // pdftoppm is given `-f <page>` first.
    const command = fakeRenderer('first-only.sh', `[ "$2" = 1 ] && exec /bin/cat ${jpeg}\nexit 99`);
    const rendering = await createPageRenderer(silentLog(), { command }).renderPages(scanned(5), 5);
    expect(rendering.ok && rendering.pages.map(({ position }) => position)).toEqual([1]);
  });

  it(`refuses as too complex a page whose rendering takes more than ${String(PAGE_RENDERER_RSS_MB)} MiB`, async () => {
    expect(PAGE_RENDERER_RSS_MB).toBe(512);
    const hog =
      'const kept = []; const grow = () => { kept.push(Buffer.alloc(16 * 1024 * 1024, 1)); setTimeout(grow, 5); }; grow();';
    const command = fakeRenderer('hog.sh', `exec ${process.execPath} -e '${hog}'`);
    const log = silentLog();
    expect(
      await createPageRenderer(log, { command, maxRssMb: 200 }).renderPages(scanned(1), 1),
    ).toEqual({ ok: false, reason: 'too_complex' });
    expect(log.warn).toHaveBeenCalledWith(
      { rssMb: expect.any(Number) as number, maxRssMb: 200 },
      'page rendering process failed',
    );
  });

  it(`refuses as too complex a PDF whose first page is not rendered within its time (${String(PAGE_RENDERING_TIMEOUT_MS / 1000)} s)`, async () => {
    expect(PAGE_RENDERING_TIMEOUT_MS).toBe(60_000);
    const command = fakeRenderer('slow.sh', 'exec /bin/sleep 10');
    const log = silentLog();
    expect(
      await createPageRenderer(log, { command, timeoutMs: 100 }).renderPages(scanned(1), 1),
    ).toEqual({ ok: false, reason: 'too_complex' });
    expect(log.warn).toHaveBeenCalledWith({ timeoutMs: 100 }, 'page rendering timed out');
  });

  it('renders one PDF at a time, lets a few wait, and answers busy to the next ones', async () => {
    expect(MAX_WAITING_PAGE_RENDERINGS).toBe(4);
    const jpeg = fixture('slow-page.jpg', plainJpeg());
    const command = fakeRenderer('slow-page.sh', `/bin/sleep 0.3\nexec /bin/cat ${jpeg}`);
    const renderer = createPageRenderer(silentLog(), { command });
    const accepted = Array.from({ length: 1 + MAX_WAITING_PAGE_RENDERINGS }, () =>
      renderer.renderPages(scanned(1), 1),
    );
    expect(await renderer.renderPages(scanned(1), 1)).toEqual({ ok: false, reason: 'busy' });
    for (const rendering of await Promise.all(accepted)) expect(rendering.ok).toBe(true);
  });

  it('stops as soon as the caller gives up', async () => {
    const command = fakeRenderer('abandoned.sh', 'exec /bin/sleep 10');
    const caller = new AbortController();
    const pending = createPageRenderer(silentLog(), { command }).renderPages(
      scanned(1),
      1,
      caller.signal,
    );
    setTimeout(() => {
      caller.abort(new Error('The client left.'));
    }, 50);
    await expect(pending).rejects.toThrow('The client left.');
  });
});
