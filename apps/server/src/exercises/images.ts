import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

/** The folder of the images (drawings and photos), in the data folder of the server. */
export const DRAWINGS_FOLDER = 'exercises';

/**
 * An image of the catalog, as the import names it, relative to the data folder: a drawing of
 * Everkinetic (`.svg`) or a photo of free-exercise-db (`.jpg`).
 */
export const DRAWING_PATH = /^exercises\/[a-z0-9]+(?:-[a-z0-9]+)*-(?:start|end)\.(?:svg|jpg)$/;

/** The largest drawing: the import refuses larger ones, the routes never serve one. */
export const MAX_DRAWING_BYTES = 256 * 1024;

/** The largest photo, the same way: the real ones weigh 230 KB at most. */
export const MAX_PHOTO_BYTES = 512 * 1024;

/** The longest side of a photo, in pixels: the real ones are 850 or 2 000 pixels wide. */
export const MAX_PHOTO_SIDE = 2048;

/** What an image of the catalog is, by the extension the import gave it. */
export function isPhotoPath(relativePath: string): boolean {
  return relativePath.endsWith('.jpg');
}

/** Read only, and never through a link put in the place of a drawing. */
const READ_FLAGS = fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW;

/**
 * Whether `folder` is a folder of its own: absent (`undefined`), a real folder (`true`), or
 * anything else, a symbolic link above all (`false`). `lstat`, so that a link is never followed.
 */
export async function isRealFolder(folder: string): Promise<boolean | undefined> {
  try {
    return (await fs.lstat(folder)).isDirectory();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * An image of the catalog (a drawing or a photo), read from the data folder by the path its entry
 * holds (never by one a client gave); `undefined` when the path is not one the import writes, when
 * the folder of the images or the file is not there or is a link, or when the file is not a plain
 * file or is too large for its kind.
 */
export async function readExerciseDrawing(
  dataDir: string,
  relativePath: string,
): Promise<Buffer | undefined> {
  if (!DRAWING_PATH.test(relativePath)) return undefined;
  let handle: fs.FileHandle;
  try {
    if ((await isRealFolder(path.join(dataDir, DRAWINGS_FOLDER))) !== true) return undefined;
    handle = await fs.open(path.join(dataDir, relativePath), READ_FLAGS);
  } catch {
    return undefined;
  }
  try {
    const stat = await handle.stat();
    const maxBytes = isPhotoPath(relativePath) ? MAX_PHOTO_BYTES : MAX_DRAWING_BYTES;
    if (!stat.isFile() || stat.size > maxBytes) return undefined;
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}
