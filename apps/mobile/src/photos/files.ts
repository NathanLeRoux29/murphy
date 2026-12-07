import { File, Paths } from 'expo-file-system';

/** A photo prepared on the phone: its JPEG file, and its size in pixels. */
export interface LocalPhoto {
  uri: string;
  width: number;
  height: number;
}

/** The bytes of a prepared photo, to send it (`uploadPhoto`). */
export function readPhotoBytes(uri: string): Promise<Uint8Array<ArrayBuffer>> {
  return new File(uri).bytes();
}

/** Deletes a prepared photo that is no longer needed. One already gone is left as is. */
export function deletePhotoFile(uri: string): void {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // Already gone, or out of reach: nothing is left to do, the system clears its cache anyway.
  }
}

/**
 * Deletes the copy of a photo the picker left in the app's cache, once it is no longer needed. A
 * file outside the cache (the photo itself, in the gallery) is never touched.
 */
export function deletePickedCopy(uri: string): void {
  if (uri.startsWith(Paths.cache.uri)) deletePhotoFile(uri);
}
