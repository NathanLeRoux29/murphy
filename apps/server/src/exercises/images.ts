import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

/** A drawing of the catalog, as the import names it, relative to the data folder. */
const DRAWING_PATH = /^exercises\/[a-z0-9]+(?:-[a-z0-9]+)*-(?:start|end)\.svg$/;

/** The largest drawing served: the import refuses larger ones. */
const MAX_DRAWING_BYTES = 256 * 1024;

/** Read only, and never through a link put in the place of a drawing. */
const READ_FLAGS = fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW;

/**
 * A drawing of the catalog, read from the data folder by the path its entry holds (never by one
 * a client gave); `undefined` when the path is not one the import writes, when the file is not
 * there, is a link, is not a plain file or is too large.
 */
export async function readExerciseDrawing(
  dataDir: string,
  relativePath: string,
): Promise<Buffer | undefined> {
  if (!DRAWING_PATH.test(relativePath)) return undefined;
  let handle: fs.FileHandle;
  try {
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
