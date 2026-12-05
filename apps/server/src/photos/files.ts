import fs from 'node:fs/promises';
import path from 'node:path';

/** The files of the photos, named by their id: never by a name that came from the phone. */
export interface PhotoFiles {
  /** Creates the folder if needed, readable by the server alone (`700`). */
  prepare(): Promise<void>;
  /** Writes the file whole or not at all (a temporary file, then a rename), at `600`. */
  write(id: string, data: Buffer): Promise<void>;
  /** The file; `undefined` when there is none. */
  read(id: string): Promise<Buffer | undefined>;
  /** Erases the file; one already gone is no failure. */
  remove(id: string): Promise<void>;
  /** The ids of the photo files, and the temporary files left by a write cut short. */
  list(): Promise<{ ids: string[]; temporary: string[] }>;
  removeTemporary(name: string): Promise<void>;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PHOTO_FILE = new RegExp(`^(${UUID})\\.jpg$`);
const TEMPORARY_FILE = new RegExp(`^${UUID}\\.jpg\\.tmp$`);

/** The folder of the photos: `photos/`, next to the database file. */
export function photosDirFor(dbPath: string): string {
  return path.join(path.dirname(dbPath), 'photos');
}

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown }).code === 'ENOENT';
}

export function createPhotoFiles(dir: string): PhotoFiles {
  const fileOf = (id: string) => path.join(dir, `${id}.jpg`);
  return {
    async prepare() {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      // The mode of `mkdir` goes through the umask, and an existing folder keeps its own.
      await fs.chmod(dir, 0o700);
    },
    async write(id, data) {
      const temporary = `${fileOf(id)}.tmp`;
      await fs.writeFile(temporary, data, { mode: 0o600, flag: 'wx' });
      try {
        await fs.chmod(temporary, 0o600);
        await fs.rename(temporary, fileOf(id));
      } catch (error) {
        await fs.rm(temporary, { force: true });
        throw error;
      }
    },
    async read(id) {
      try {
        return await fs.readFile(fileOf(id));
      } catch (error) {
        if (isMissing(error)) return undefined;
        throw error;
      }
    },
    async remove(id) {
      try {
        await fs.unlink(fileOf(id));
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    },
    async list() {
      const names = await fs.readdir(dir);
      return {
        ids: names.flatMap((name) => PHOTO_FILE.exec(name)?.[1] ?? []),
        temporary: names.filter((name) => TEMPORARY_FILE.test(name)),
      };
    },
    async removeTemporary(name) {
      await fs.rm(path.join(dir, name), { force: true });
    },
  };
}
