import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * The files of the attachments of one kind (photos, documents), named by their id: never by a
 * name that came from the phone.
 */
export interface AttachmentFiles {
  /** Creates the folder if needed, readable by the server alone (`700`). */
  prepare(): Promise<void>;
  /**
   * Writes the file whole or not at all (a temporary file, synced, then renamed), at `600`. The
   * failures of this method, `read` and `remove` are the errors made by `toError`.
   */
  write(id: string, data: Buffer): Promise<void>;
  /** The file; `undefined` when there is none, or when a link stands in its place. */
  read(id: string): Promise<Buffer | undefined>;
  /** Erases the file; one already gone is no failure. */
  remove(id: string): Promise<void>;
  /** The ids of the files, and the temporary files left by a write cut short. */
  list(): Promise<{ ids: string[]; temporary: string[] }>;
  removeTemporary(name: string): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The id a file name holds before `ending` (`.jpg`, `.jpg.tmp`), when it has the form of `ids`;
 * `undefined` for any other name.
 */
function idBefore(name: string, ending: string, ids: RegExp): string | undefined {
  if (!name.endsWith(ending)) return undefined;
  const id = name.slice(0, name.length - ending.length);
  return ids.test(id) ? id : undefined;
}

/**
 * The folder of the attachments of one kind: next to the database file, named after it
 * (`murphy.photos/` for `murphy.sqlite` and `photos`), so that two databases in one folder never
 * share, nor clean up, their files.
 */
export function attachmentsDirFor(dbPath: string, kind: string): string {
  const { dir, name } = path.parse(dbPath);
  return path.join(dir, `${name}.${kind}`);
}

/** Read only, and never through a link put in the place of a file. */
const READ_FLAGS = fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW;

/** The code of a system error (`ENOENT`...), if it has one. */
export function errorCode(error: unknown): string | undefined {
  const { code } = error as { code?: unknown };
  return typeof code === 'string' ? code : undefined;
}

/** Where a folder that could not be synced is told; satisfied by Fastify's logger. */
interface AttachmentFilesLog {
  warn(details: object, message: string): void;
}

/** Puts the entries of a folder (a rename, say) on the disk. */
async function syncFolder(folder: string): Promise<void> {
  const handle = await fs.open(folder, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export interface AttachmentFilesOptions {
  log?: AttachmentFilesLog;
  /** Test seam: the real sync of the folder by default. */
  syncFolder?: (folder: string) => Promise<void>;
}

export function createAttachmentFiles(
  dir: string,
  kind: {
    /** What follows the id in the name of a file: `.jpg`, or nothing. */
    suffix: string;
    /**
     * The form of the ids, a literal expression anchored at both ends: a file whose name holds
     * another is none of these attachments (`list` leaves it out). A UUID by default.
     */
    ids?: RegExp;
    /** The attachment, as the log names it: `photo`, `document`. */
    label: string;
    /**
     * The error a failure becomes: only the code of the system error (`ENOSPC`, `EACCES`...),
     * never its message, which holds the absolute path of the file and would reach the log.
     */
    toError: (error: unknown) => Error;
  },
  options: AttachmentFilesOptions = {},
): AttachmentFiles {
  const { suffix, label, toError, ids = UUID } = kind;
  const sync = options.syncFolder ?? syncFolder;
  const fileOf = (id: string) => path.join(dir, `${id}${suffix}`);
  return {
    async prepare() {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      // The mode of `mkdir` goes through the umask, and an existing folder keeps its own.
      await fs.chmod(dir, 0o700);
    },
    async write(id, data) {
      const temporary = `${fileOf(id)}.tmp`;
      try {
        const handle = await fs.open(temporary, 'wx', 0o600);
        try {
          await handle.writeFile(data);
          // On the disk before the rename: a power cut never leaves a renamed file half written.
          await handle.sync();
        } finally {
          await handle.close();
        }
        await fs.chmod(temporary, 0o600);
        await fs.rename(temporary, fileOf(id));
      } catch (error) {
        // A cleanup that fails too must not replace the error: its message holds the path.
        await fs.rm(temporary, { force: true }).catch(() => undefined);
        throw toError(error);
      }
      // The rename itself on the disk too. The file is already whole under its name: a sync that
      // fails is logged, by its code alone, and the file is kept.
      try {
        await sync(dir);
      } catch (error) {
        options.log?.warn({ code: errorCode(error) }, `${label} folder not synced`);
      }
    },
    async read(id) {
      try {
        const handle = await fs.open(fileOf(id), READ_FLAGS);
        try {
          return await handle.readFile();
        } finally {
          await handle.close();
        }
      } catch (error) {
        // No file, or a link in its place (`ELOOP`): nothing.
        const code = errorCode(error);
        if (code === 'ENOENT' || code === 'ELOOP') return undefined;
        throw toError(error);
      }
    },
    async remove(id) {
      try {
        await fs.unlink(fileOf(id));
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw toError(error);
      }
    },
    async list() {
      const names = await fs.readdir(dir);
      return {
        ids: names.flatMap((name) => idBefore(name, suffix, ids) ?? []),
        temporary: names.filter((name) => idBefore(name, `${suffix}.tmp`, ids) !== undefined),
      };
    },
    async removeTemporary(name) {
      await fs.rm(path.join(dir, name), { force: true });
    },
  };
}
