import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPhotoFiles, PhotoFileError, photosDirFor, type PhotoFiles } from './files.js';

const ID = '00000000-0000-4000-8000-000000000001';
const OTHER_ID = '00000000-0000-4000-8000-000000000002';

function mode(file: string): number {
  return fs.statSync(file).mode & 0o777;
}

describe('photosDirFor', () => {
  it('puts the photos in a folder next to the database, named after it', () => {
    expect(photosDirFor(path.join('data', 'murphy.sqlite'))).toBe(
      path.join('data', 'murphy.photos'),
    );
    expect(photosDirFor(path.join('data', 'essai.sqlite'))).toBe(path.join('data', 'essai.photos'));
    expect(photosDirFor(path.join('data', 'base'))).toBe(path.join('data', 'base.photos'));
  });
});

describe('PhotoFiles', () => {
  let root: string;
  let dir: string;
  let files: PhotoFiles;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-photos-'));
    dir = path.join(root, 'photos');
    files = createPhotoFiles(dir);
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('creates its folder readable by the server alone, and tightens one too open', async () => {
    await files.prepare();
    expect(mode(dir)).toBe(0o700);
    fs.chmodSync(dir, 0o755);
    await files.prepare();
    expect(mode(dir)).toBe(0o700);
  });

  it('writes a photo named by its id, readable by the server alone, without a temporary file left', async () => {
    await files.prepare();
    await files.write(ID, Buffer.from('photo'));
    expect(fs.readdirSync(dir)).toEqual([`${ID}.jpg`]);
    expect(mode(path.join(dir, `${ID}.jpg`))).toBe(0o600);
    expect(await files.read(ID)).toEqual(Buffer.from('photo'));
  });

  it('syncs the folder once the file is renamed', async () => {
    const synced: string[] = [];
    const spied = createPhotoFiles(dir, {
      syncFolder: (folder) => {
        synced.push(folder);
        expect(fs.readdirSync(folder)).toEqual([`${ID}.jpg`]);
        return Promise.resolve();
      },
    });
    await spied.prepare();
    await spied.write(ID, Buffer.from('photo'));
    expect(synced).toEqual([dir]);
  });

  it('keeps a photo whose folder cannot be synced, and logs the code alone', async () => {
    const warnings: unknown[] = [];
    const unsynced = createPhotoFiles(dir, {
      log: { warn: (details, message) => warnings.push({ ...details, message }) },
      syncFolder: () => Promise.reject(Object.assign(new Error(`EIO: ${dir}`), { code: 'EIO' })),
    });
    await unsynced.prepare();
    await expect(unsynced.write(ID, Buffer.from('photo'))).resolves.toBeUndefined();
    expect(fs.readdirSync(dir)).toEqual([`${ID}.jpg`]);
    expect(warnings).toEqual([{ code: 'EIO', message: 'photo folder not synced' }]);
  });

  it('reads nothing for a photo without a file', async () => {
    await files.prepare();
    expect(await files.read(ID)).toBeUndefined();
  });

  it('never follows a link in the place of a photo', async () => {
    await files.prepare();
    const elsewhere = path.join(root, 'elsewhere.jpg');
    fs.writeFileSync(elsewhere, 'not a photo of the server');
    fs.symlinkSync(elsewhere, path.join(dir, `${ID}.jpg`));
    expect(await files.read(ID)).toBeUndefined();
  });

  it.skipIf(process.getuid?.() === 0)(
    'keeps the PhotoFileError when the temporary file cannot be cleaned up either',
    async () => {
      await files.prepare();
      fs.chmodSync(dir, 0o000);
      try {
        const failure = await files
          .write(ID, Buffer.from('photo'))
          .catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(PhotoFileError);
        expect((failure as PhotoFileError).code).toBe('EACCES');
      } finally {
        fs.chmodSync(dir, 0o700);
      }
    },
  );

  it('removes a photo, and a file already gone is no failure', async () => {
    await files.prepare();
    await files.write(ID, Buffer.from('photo'));
    await files.remove(ID);
    expect(fs.readdirSync(dir)).toEqual([]);
    await expect(files.remove(ID)).resolves.toBeUndefined();
  });

  it('wraps a failed write in a PhotoFileError with its code, never with the path', async () => {
    const failure = await files.write(ID, Buffer.from('photo')).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PhotoFileError);
    expect((failure as PhotoFileError).code).toBe('ENOENT');
    expect((failure as PhotoFileError).message).not.toContain(root);
  });

  it('says so when a failure has no code', () => {
    const failure = new PhotoFileError(new Error('/chemin/photo.jpg'));
    expect(failure.code).toBeUndefined();
    expect(failure.message).toBe('Photo file operation failed (unknown).');
  });

  it('lets the failures of the read, the erasing and the rename through', async () => {
    // No folder: the write and the read cannot happen.
    await expect(files.write(ID, Buffer.from('photo'))).rejects.toThrow();
    fs.mkdirSync(path.join(dir, `${ID}.jpg`), { recursive: true });
    await expect(files.read(ID)).rejects.toThrow();
    await expect(files.remove(ID)).rejects.toThrow();
    // A folder in the way of the rename: the temporary file does not stay.
    await expect(files.write(ID, Buffer.from('photo'))).rejects.toThrow();
    expect(fs.readdirSync(dir)).toEqual([`${ID}.jpg`]);
  });

  it('lists its photos and the temporary files left by a write cut short, nothing else', async () => {
    await files.prepare();
    await files.write(ID, Buffer.from('photo'));
    fs.writeFileSync(path.join(dir, `${OTHER_ID}.jpg.tmp`), 'cut short');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'not ours');
    fs.writeFileSync(path.join(dir, 'abc.jpg'), 'not ours either');
    expect(await files.list()).toEqual({ ids: [ID], temporary: [`${OTHER_ID}.jpg.tmp`] });
    await files.removeTemporary(`${OTHER_ID}.jpg.tmp`);
    expect(fs.readdirSync(dir).sort()).toEqual([`${ID}.jpg`, 'abc.jpg', 'notes.txt']);
  });
});
