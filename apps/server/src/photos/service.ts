import {
  createAttachments,
  PURGE_INTERVAL_MS,
  UNATTACHED_TTL_MS,
  type AttachmentLog,
  type Attachments,
} from '../attachments/service.js';
import type { Db } from '../db/client.js';
import type { StoredPhoto } from '../db/photos.js';
import type { Timers } from '../timers.js';
import type { PhotoFiles } from './files.js';

/** How long a photo attached to no message is kept: a message abandoned leaves nothing behind. */
export const UNATTACHED_PHOTO_TTL_MS = UNATTACHED_TTL_MS;

/** How often the photos attached to nothing for an hour are looked for. */
export const PHOTO_PURGE_INTERVAL_MS = PURGE_INTERVAL_MS;

/** Where the photos tell what they erased, and what they could not; satisfied by Fastify's logger. */
export type PhotoLog = AttachmentLog;

/**
 * The photos, rows and files together: read, erase the files of those gone, and the purge of the
 * photos attached to nothing (see `Attachments`).
 */
export interface Photos extends Attachments {
  /** Stores a checked JPEG: the row, then the file; no row is kept if the file is not written. */
  save(data: Buffer, size: { width: number; height: number }): Promise<StoredPhoto>;
}

export function createPhotos(deps: {
  db: Db;
  files: PhotoFiles;
  timers: Timers;
  log: PhotoLog;
}): Photos {
  const { db, files, timers, log } = deps;
  return {
    ...createAttachments({ store: () => db.photos, files, timers, log, label: 'photo' }),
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
  };
}
