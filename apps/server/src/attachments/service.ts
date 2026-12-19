import type { Timers } from '../timers.js';
import { errorCode, type AttachmentFiles } from './files.js';

/** How long an attachment taken by no message is kept: a message abandoned leaves nothing behind. */
export const UNATTACHED_TTL_MS = 60 * 60 * 1000;

/** How often the attachments taken by nothing for an hour are looked for. */
export const PURGE_INTERVAL_MS = 10 * 60 * 1000;

/** Where the attachments tell what they erased, and what they could not; Fastify's logger. */
export interface AttachmentLog {
  info(details: object, message: string): void;
  warn(details: object, message: string): void;
}

/** The rows of the attachments of one kind, as the purge and the cleanup at startup need them. */
export interface AttachmentStore {
  get(id: string): { id: string } | undefined;
  /** Those attached to nothing, the oldest first, with their age by the store's clock. */
  listUnattached(): { id: string; ageMs: number }[];
  /** Removes one still attached to nothing; `false` when unknown or taken since. */
  removeIfUnattached(id: string): boolean;
  /** The ids of every row. */
  ids(): string[];
}

/** The attachments of one kind, rows and files together. */
export interface Attachments {
  /** The file of a known attachment; `undefined` for an unknown one, or one whose file is gone. */
  read(id: string): Promise<Buffer | undefined>;
  /** Erases the files of attachments whose rows are gone; a failure is logged, never thrown. */
  eraseFiles(ids: readonly string[]): Promise<void>;
  /**
   * At startup, before any request: creates the folder, erases the temporary files, the files
   * without a row and the rows attached to nothing without a file (an attached one stays: the app
   * shows it as a file that cannot be loaded), then those attached to nothing for an hour, and
   * does so again every 10 minutes.
   */
  start(): Promise<void>;
  /** Stops the purge. */
  close(): void;
}

/** Never thrown: the server goes on, and the code alone reaches the log, never a path. */
async function logged(
  work: () => Promise<void>,
  log: AttachmentLog,
  message: string,
  details = {},
): Promise<void> {
  try {
    await work();
  } catch (error) {
    log.warn({ ...details, code: errorCode(error) }, message);
  }
}

export function createAttachments(deps: {
  /** Read at each use: a test may replace it. */
  store: () => AttachmentStore;
  files: AttachmentFiles;
  timers: Timers;
  log: AttachmentLog;
  /** The attachment, as the log names it: `photo`, `document`. */
  label: string;
}): Attachments {
  const { store, files, timers, log, label } = deps;
  let purgeTimer: unknown;

  function eraseFile(id: string): Promise<void> {
    return logged(() => files.remove(id), log, `${label} file not erased`, {
      [`${label}Id`]: id,
    });
  }

  /** Erases the attachments taken by nothing for an hour: the rows at once, then their files. */
  async function purge(): Promise<void> {
    const rows = store();
    const erased = rows
      .listUnattached()
      .filter(({ id, ageMs }) => ageMs >= UNATTACHED_TTL_MS && rows.removeIfUnattached(id))
      .map(({ id }) => id);
    if (erased.length === 0) return;
    log.info({ count: erased.length }, `unattached ${label}s erased`);
    await Promise.all(erased.map(eraseFile));
  }

  return {
    async read(id) {
      const row = store().get(id);
      // The path comes from the id read in the database, never from the request.
      return row === undefined ? undefined : files.read(row.id);
    },
    async eraseFiles(ids) {
      await Promise.all(ids.map(eraseFile));
    },
    async start() {
      await files.prepare();
      const { ids: fileIds, temporary } = await files.list();
      await Promise.all(
        temporary.map((name) =>
          logged(() => files.removeTemporary(name), log, `temporary ${label} file not erased`),
        ),
      );
      const rows = store();
      const rowIds = new Set(rows.ids());
      const withoutRow = fileIds.filter((id) => !rowIds.has(id));
      await Promise.all(withoutRow.map(eraseFile));
      const withFile = new Set(fileIds);
      const rowsWithoutFile = [...rowIds].filter(
        (id) => !withFile.has(id) && rows.removeIfUnattached(id),
      ).length;
      const counts = {
        filesWithoutRow: withoutRow.length,
        temporaryFiles: temporary.length,
        rowsWithoutFile,
      };
      if (Object.values(counts).some((count) => count > 0)) {
        log.info(counts, `${label}s cleaned at startup`);
      }
      await purge();
      purgeTimer = timers.setInterval(() => {
        // A round that fails (a full disk, say) is logged; the next one tries again.
        void logged(purge, log, `${label} purge failed`);
      }, PURGE_INTERVAL_MS);
    },
    close() {
      timers.clearInterval(purgeTimer);
    },
  };
}
