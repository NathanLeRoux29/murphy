import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDb } from '../db/client.js';
import { migrationsFolder } from '../../test/helpers.js';
import { manualTimers } from '../../test/timers.js';
import type { PhotoFiles } from './files.js';
import { createPhotos, PHOTO_PURGE_INTERVAL_MS } from './service.js';

const ID = '00000000-0000-4000-8000-000000000001';

/** Files that cannot be erased: `remove` throws `error`. */
function stuckFiles(error: Error): PhotoFiles {
  return {
    prepare: () => Promise.resolve(),
    write: () => Promise.resolve(),
    read: () => Promise.resolve(undefined),
    remove: () => Promise.reject(error),
    list: () => Promise.resolve({ ids: [], temporary: [] }),
    removeTemporary: () => Promise.resolve(),
  };
}

describe('Photos', () => {
  it.each([
    [
      'with its code',
      Object.assign(new Error('EACCES: /chemin/photo.jpg'), { code: 'EACCES' }),
      'EACCES',
    ],
    ['without a code', new Error('/chemin/photo.jpg'), undefined],
  ])('logs a file it cannot erase %s, never its message', async (_name, error, code) => {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    const warnings: unknown[] = [];
    const photos = createPhotos({
      db,
      files: stuckFiles(error),
      timers: manualTimers(),
      log: {
        info: () => undefined,
        warn: (details, message) => warnings.push({ ...details, message }),
      },
    });
    await photos.eraseFiles([ID]);
    expect(warnings).toEqual([{ photoId: ID, code, message: 'photo file not erased' }]);
  });

  it('logs a round of the purge that fails, and keeps going', async () => {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    let failing = false;
    const brokenDb = {
      ...db,
      photos: {
        ...db.photos,
        listUnattached: () => {
          if (failing) throw Object.assign(new Error('disque plein'), { code: 'SQLITE_FULL' });
          return db.photos.listUnattached();
        },
      },
    };
    const warnings: unknown[] = [];
    const timers = manualTimers();
    const photos = createPhotos({
      db: brokenDb,
      files: stuckFiles(new Error('unused')),
      timers,
      log: {
        info: () => undefined,
        warn: (details, message) => warnings.push({ ...details, message }),
      },
    });
    await photos.start();
    failing = true;
    timers.advance(PHOTO_PURGE_INTERVAL_MS);
    await vi.waitFor(() => {
      expect(warnings).toEqual([{ code: 'SQLITE_FULL', message: 'photo purge failed' }]);
    });
    expect(timers.pending()).toBe(1);
    photos.close();
  });

  it('starts all the same when a temporary file cannot be erased, and logs it', async () => {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    const warnings: unknown[] = [];
    const photos = createPhotos({
      db,
      files: {
        ...stuckFiles(new Error('unused')),
        list: () => Promise.resolve({ ids: [], temporary: [`${ID}.jpg.tmp`] }),
        removeTemporary: () =>
          Promise.reject(Object.assign(new Error('/chemin'), { code: 'EISDIR' })),
      },
      timers: manualTimers(),
      log: {
        info: () => undefined,
        warn: (details, message) => warnings.push({ ...details, message }),
      },
    });
    await expect(photos.start()).resolves.toBeUndefined();
    expect(warnings).toEqual([{ code: 'EISDIR', message: 'temporary photo file not erased' }]);
    photos.close();
  });
});
