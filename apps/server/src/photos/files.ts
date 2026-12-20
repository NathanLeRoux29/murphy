import {
  attachmentsDirFor,
  createAttachmentFiles,
  errorCode,
  type AttachmentFiles,
  type AttachmentFilesOptions,
} from '../attachments/files.js';

export { errorCode };

/**
 * The files of the photos, named by their id (`<id>.jpg`): never by a name that came from the
 * phone. The failures of `write`, `read` and `remove` are `PhotoFileError`s.
 */
export type PhotoFiles = AttachmentFiles;

/**
 * The folder of the photos: next to the database file, named after it (`murphy.photos/` for
 * `murphy.sqlite`), so that two databases in one folder never share, nor clean up, their photos.
 */
export function photosDirFor(dbPath: string): string {
  return attachmentsDirFor(dbPath, 'photos');
}

/**
 * A photo file that could not be written, read or erased: only the code of the system error
 * (`ENOSPC`, `EACCES`...), never its message, which holds the absolute path of the file and would
 * reach the log.
 */
export class PhotoFileError extends Error {
  readonly code: string | undefined;

  constructor(error: unknown) {
    const code = errorCode(error);
    super(`Photo file operation failed (${code ?? 'unknown'}).`);
    this.name = 'PhotoFileError';
    this.code = code;
  }
}

export function createPhotoFiles(dir: string, options: AttachmentFilesOptions = {}): PhotoFiles {
  return createAttachmentFiles(
    dir,
    { suffix: '.jpg', label: 'photo', toError: (error) => new PhotoFileError(error) },
    options,
  );
}
