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
import { MAX_RENDERED_PAGES, type RenderedPage } from './rendering.js';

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

/** `<document id>.<page>`: the id of the file of a rendered page, before its `.jpg`. */
const PAGE_ID = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[1-9]\d?$/;

function pageId(documentId: string, position: number): string {
  return `${documentId}.${String(position)}`;
}

/**
 * The files of the pages of scanned PDFs rendered as pictures, in the documents folder beside
 * them: `<document id>.<page>.jpg`. The failures are `DocumentFileError`s.
 */
export function createDocumentPageFiles(
  dir: string,
  options: AttachmentFilesOptions = {},
): AttachmentFiles {
  return createAttachmentFiles(
    dir,
    {
      suffix: '.jpg',
      ids: PAGE_ID,
      label: 'document page',
      toError: (error) => new DocumentFileError(error),
    },
    options,
  );
}

/** A page of a scanned PDF rendered as a picture, with its JPEG. */
interface DocumentPageImageFile {
  position: number;
  width: number;
  height: number;
  data: Buffer;
}

/**
 * The documents, rows, text and files together: stored once read, opened, and purged as the
 * photos are (attached to nothing for an hour, cleaned at startup, erased with their
 * conversation; see `Attachments`). A document is opened with its row (`open`): the file alone
 * (`read` of the photos) has no use here, and is not given.
 */
export interface Documents extends Omit<Attachments, 'read'> {
  /**
   * Stores a document read: its row, text and pages rendered (a scanned PDF's), then its file and
   * those of its pages; nothing is kept if one of the files is not.
   */
  save(
    data: Buffer,
    document: Omit<NewDocument, 'pageImages'>,
    pages?: readonly RenderedPage[],
  ): Promise<StoredDocument>;
  /** A known document and its file; `undefined` for an unknown one, or one whose file is gone. */
  open(id: string): Promise<{ document: StoredDocument; data: Buffer } | undefined>;
  /**
   * The pages of a scanned PDF rendered as pictures, in their order, those whose file is there:
   * among the first MAX_RENDERED_PAGES, a page without a picture (a drawing) or that could not be
   * read left out (the document's `pages` counts them all). None for any other document, or an
   * unknown one.
   */
  pageImages(id: string): Promise<DocumentPageImageFile[]>;
  /** The JPEG of one page rendered (from 1); `undefined` when there is none. */
  pageImage(id: string, position: number): Promise<Buffer | undefined>;
}

export function createDocuments(deps: {
  db: Db;
  files: AttachmentFiles;
  /** `createDocumentPageFiles`, on the same folder as `files`. */
  pageFiles: AttachmentFiles;
  timers: Timers;
  log: AttachmentLog;
}): Documents {
  const { db, files, pageFiles, timers, log } = deps;
  /** Erases the files of the pages of a document: those it may have, any already gone. */
  async function removePageFiles(id: string): Promise<void> {
    const positions = Array.from({ length: MAX_RENDERED_PAGES }, (_, i) => i + 1);
    await Promise.all(positions.map((position) => pageFiles.remove(pageId(id, position))));
  }

  const attachments = createAttachments({
    store: () => db.documents,
    // A document's file goes with those of its pages, whatever erases it: the purge, the
    // deletion of its conversation, the cleanup at startup.
    files: {
      ...files,
      async remove(id) {
        await Promise.all([files.remove(id), removePageFiles(id)]);
      },
    },
    timers,
    log,
    label: 'document',
  });

  /**
   * At startup, after the documents' own cleanup: erases the temporary files of pages, and the
   * pages of documents without a row.
   */
  async function cleanPageFiles(): Promise<void> {
    const { ids, temporary } = await pageFiles.list();
    await Promise.all(temporary.map((name) => pageFiles.removeTemporary(name)));
    const documentIds = new Set(db.documents.ids());
    const orphans = [
      ...new Set(ids.map((id) => PAGE_ID.exec(id)?.[1] ?? '').filter((id) => !documentIds.has(id))),
    ];
    await attachments.eraseFiles(orphans);
    if (orphans.length > 0 || temporary.length > 0) {
      log.info(
        { documents: orphans.length, temporaryFiles: temporary.length },
        'document pages cleaned at startup',
      );
    }
  }

  return {
    eraseFiles: (ids) => attachments.eraseFiles(ids),
    async start() {
      await attachments.start();
      await cleanPageFiles();
    },
    close: () => {
      attachments.close();
    },
    async save(data, input, pages = []) {
      const document = db.documents.create({
        ...input,
        pageImages: pages.map(({ position, width, height, data: jpeg }) => ({
          position,
          width,
          height,
          bytes: jpeg.length,
        })),
      });
      try {
        await files.write(document.id, data);
        for (const { position, data: jpeg } of pages) {
          await pageFiles.write(pageId(document.id, position), jpeg);
        }
      } catch (error) {
        db.documents.remove(document.id);
        await attachments.eraseFiles([document.id]);
        throw error;
      }
      return document;
    },
    async pageImages(id) {
      const read = await Promise.all(
        db.documents.pageImages(id).map(async ({ position, width, height }) => {
          // The path comes from the id read in the database, never from the request.
          const data = await pageFiles.read(pageId(id, position));
          return data === undefined ? [] : [{ position, width, height, data }];
        }),
      );
      return read.flat();
    },
    async pageImage(id, position) {
      const image = db.documents.pageImages(id).find((row) => row.position === position);
      return image === undefined ? undefined : pageFiles.read(pageId(id, image.position));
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
