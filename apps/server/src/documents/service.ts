import {
  attachmentsDirFor,
  createAttachmentFiles,
  errorCode,
  type AttachmentFiles,
  type AttachmentFilesOptions,
} from '../attachments/files.js';
import { createAttachments, type AttachmentLog, type Attachments } from '../attachments/service.js';
import type { Db } from '../db/client.js';
import type { NewDocument, StoredDocument } from '../db/documents.js';
import type { Timers } from '../timers.js';

/**
 * The folder of the documents: next to the database file, named after it (`murphy.documents/`
 * for `murphy.sqlite`), as the photos' folder.
 */
export function documentsDirFor(dbPath: string): string {
  return attachmentsDirFor(dbPath, 'documents');
}

/**
 * A document file that could not be written, read or erased: only the code of the system error
 * (`ENOSPC`, `EACCES`...), never its message, which holds the absolute path of the file.
 */
export class DocumentFileError extends Error {
  readonly code: string | undefined;

  constructor(error: unknown) {
    const code = errorCode(error);
    super(`Document file operation failed (${code ?? 'unknown'}).`);
    this.name = 'DocumentFileError';
    this.code = code;
  }
}

/**
 * The files of the documents, named by their id alone, without any extension: never by the name
 * that came from the phone. The failures are `DocumentFileError`s.
 */
export function createDocumentFiles(
  dir: string,
  options: AttachmentFilesOptions = {},
): AttachmentFiles {
  return createAttachmentFiles(
    dir,
    { suffix: '', label: 'document', toError: (error) => new DocumentFileError(error) },
    options,
  );
}

/**
 * The documents, rows, text and files together: stored once read, opened, and purged as the
 * photos are (attached to nothing for an hour, cleaned at startup, erased with their
 * conversation; see `Attachments`). A document is opened with its row (`open`): the file alone
 * (`read` of the photos) has no use here, and is not given.
 */
export interface Documents extends Omit<Attachments, 'read'> {
  /** Stores a document read: its row and text, then its file; nothing is kept if the file is not. */
  save(data: Buffer, document: NewDocument): Promise<StoredDocument>;
  /** A known document and its file; `undefined` for an unknown one, or one whose file is gone. */
  open(id: string): Promise<{ document: StoredDocument; data: Buffer } | undefined>;
}

export function createDocuments(deps: {
  db: Db;
  files: AttachmentFiles;
  timers: Timers;
  log: AttachmentLog;
}): Documents {
  const { db, files, timers, log } = deps;
  const attachments = createAttachments({
    store: () => db.documents,
    files,
    timers,
    log,
    label: 'document',
  });
  return {
    eraseFiles: (ids) => attachments.eraseFiles(ids),
    start: () => attachments.start(),
    close: () => {
      attachments.close();
    },
    async save(data, input) {
      const document = db.documents.create(input);
      try {
        await files.write(document.id, data);
      } catch (error) {
        db.documents.remove(document.id);
        throw error;
      }
      return document;
    },
    async open(id) {
      const document = db.documents.get(id);
      if (document === undefined) return undefined;
      // The path comes from the id read in the database, never from the request.
      const data = await files.read(document.id);
      return data === undefined ? undefined : { document, data };
    },
  };
}
