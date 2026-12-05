import { describe, expect, it, onTestFinished } from 'vitest';
import { createDb } from '../db/client.js';
import { migrationsFolder } from '../../test/helpers.js';
import { manualTimers } from '../../test/timers.js';
import type { PhotoFiles } from './files.js';
import { createPhotos } from './service.js';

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
});
