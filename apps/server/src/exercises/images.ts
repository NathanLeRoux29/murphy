import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

/** The folder of the drawings, in the data folder of the server. */
export const DRAWINGS_FOLDER = 'exercises';

/** A drawing of the catalog, as the import names it, relative to the data folder. */
export const DRAWING_PATH = /^exercises\/[a-z0-9]+(?:-[a-z0-9]+)*-(?:start|end)\.svg$/;

/** The largest drawing: the import refuses larger ones, the routes never serve one. */
export const MAX_DRAWING_BYTES = 256 * 1024;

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
 * A drawing of the catalog, read from the data folder by the path its entry holds (never by one
 * a client gave); `undefined` when the path is not one the import writes, when the folder of the
 * drawings or the file is not there or is a link, or when the file is not a plain file or is too
 * large.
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
    if (!stat.isFile() || stat.size > MAX_DRAWING_BYTES) return undefined;
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}
