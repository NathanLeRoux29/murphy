import type { Db } from '../db/client.js';
import type { StoredPhoto } from '../db/photos.js';
import type { Timers } from '../timers.js';
import { errorCode, type PhotoFiles } from './files.js';

/** How long a photo attached to no message is kept: a message abandoned leaves nothing behind. */
export const UNATTACHED_PHOTO_TTL_MS = 60 * 60 * 1000;

/** How often the photos attached to nothing for an hour are looked for. */
export const PHOTO_PURGE_INTERVAL_MS = 10 * 60 * 1000;

/** Where the photos tell what they erased, and what they could not; satisfied by Fastify's logger. */
export interface PhotoLog {
  info(details: object, message: string): void;
  warn(details: object, message: string): void;
}

/** The photos, rows and files together. */
export interface Photos {
  /** Stores a checked JPEG: the row, then the file; no row is kept if the file is not written. */
  save(data: Buffer, size: { width: number; height: number }): Promise<StoredPhoto>;
  /** The file of a known photo; `undefined` for an unknown photo, or one whose file is gone. */
  read(id: string): Promise<Buffer | undefined>;
  /** Erases the files of photos whose rows are gone; a failure is logged, never thrown. */
  eraseFiles(ids: readonly string[]): Promise<void>;
  /**
   * At startup, before any request: creates the folder, erases the temporary files, the files
   * without a row and the rows attached to nothing without a file (an attached one stays: the app
   * shows it as a photo that cannot be loaded), then the photos attached to nothing for an hour,
   * and does so again every 10 minutes.
   */
  start(): Promise<void>;
  /** Stops the purge. */
  close(): void;
}

/** Never thrown: the server goes on, and the code alone reaches the log, never a path. */
async function logged(work: () => Promise<void>, log: PhotoLog, message: string, details = {}) {
  try {
    await work();
  } catch (error) {
    log.warn({ ...details, code: errorCode(error) }, message);
  }
}

export function createPhotos(deps: {
  db: Db;
  files: PhotoFiles;
  timers: Timers;
  log: PhotoLog;
}): Photos {
  const { db, files, timers, log } = deps;
  let purgeTimer: unknown;

  function eraseFile(id: string): Promise<void> {
    return logged(() => files.remove(id), log, 'photo file not erased', { photoId: id });
  }

  /** Erases the photos attached to nothing for an hour: the rows at once, then their files. */
  async function purge(): Promise<void> {
    const erased = db.photos
      .listUnattached()
      .filter(
        ({ id, ageMs }) => ageMs >= UNATTACHED_PHOTO_TTL_MS && db.photos.removeIfUnattached(id),
      )
      .map(({ id }) => id);
    if (erased.length === 0) return;
    log.info({ count: erased.length }, 'unattached photos erased');
    await Promise.all(erased.map(eraseFile));
  }

  return {
    async save(data, { width, height }) {
      const photo = db.photos.create({ width, height, bytes: data.length });
      try {
        await files.write(photo.id, data);
      } catch (error) {
        db.photos.remove(photo.id);
        throw error;
      }
      return photo;
    },
    async read(id) {
      const photo = db.photos.get(id);
      // The path comes from the id read in the database, never from the request.
      return photo === undefined ? undefined : files.read(photo.id);
    },
    async eraseFiles(ids) {
      await Promise.all(ids.map(eraseFile));
    },
    async start() {
      await files.prepare();
      const { ids: fileIds, temporary } = await files.list();
      await Promise.all(
        temporary.map((name) =>
          logged(() => files.removeTemporary(name), log, 'temporary photo file not erased'),
        ),
      );
      const rowIds = new Set(db.photos.ids());
      const withoutRow = fileIds.filter((id) => !rowIds.has(id));
      await Promise.all(withoutRow.map(eraseFile));
      const withFile = new Set(fileIds);
      const rowsWithoutFile = [...rowIds].filter(
        (id) => !withFile.has(id) && db.photos.removeIfUnattached(id),
      ).length;
      const counts = {
        filesWithoutRow: withoutRow.length,
        temporaryFiles: temporary.length,
        rowsWithoutFile,
      };
      if (Object.values(counts).some((count) => count > 0)) {
        log.info(counts, 'photos cleaned at startup');
      }
      await purge();
      purgeTimer = timers.setInterval(() => {
        // A round that fails (a full disk, say) is logged; the next one tries again.
        void logged(purge, log, 'photo purge failed');
      }, PHOTO_PURGE_INTERVAL_MS);
    },
    close() {
      timers.clearInterval(purgeTimer);
    },
  };
}
