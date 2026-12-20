import type { DocumentFile } from '@murphy/shared';
import { File } from 'expo-file-system';

import { api } from '../api';
import { deletePickedCopy } from '../photos/files';
import type { PickedFile } from './accepted';

/**
 * Sends a document chosen or shared (`POST /documents`) as soon as it is chosen: its copy in the
 * cache is read, then deleted, whatever happens. Throws when the copy cannot be read, or when the
 * server refuses the document (an `ApiError`, with its French message).
 */
export async function uploadPickedDocument(
  file: PickedFile,
  signal: AbortSignal,
): Promise<DocumentFile> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = await new File(file.uri).bytes();
  } finally {
    deletePickedCopy(file.uri);
  }
  return api.uploadDocument(bytes, file.name, signal);
}
