import { File } from 'expo-file-system';

/** The bytes of a dictation the phone recorded, to send them to the recognition. */
export function readRecording(uri: string): Promise<Uint8Array<ArrayBuffer>> {
  return new File(uri).bytes();
}

/**
 * Deletes a recording: the sound is never kept (#413), only the text heard. One already gone is
 * left as is.
 */
export function deleteRecording(uri: string): void {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // Already gone, or out of reach: the system clears the app's cache anyway.
  }
}
