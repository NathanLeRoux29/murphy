import type { PickedFile } from '../documents/accepted';

/** The extensions of the images a phone shares, for a file shared without a media type. */
const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'heic',
  'heif',
  'gif',
  'bmp',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A text field, `null` when missing or empty. */
function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** A weight the module gives as a string of digits; `null` when it is not one. */
function bytes(value: unknown): number | null {
  const size = typeof value === 'string' && value !== '' ? Number(value) : NaN;
  return Number.isSafeInteger(size) && size >= 0 ? size : null;
}

/**
 * The files of a share to Murphy, as the Android module of expo-share-intent sends them (its
 * `onChange` event), in order. Each one is read through its `content://` address, given by the
 * app that shares, for the time of the share: the path in the phone's storage that comes with it
 * cannot be read by Murphy. A shared text, or anything unexpected, gives no file.
 */
export function readSharedFiles(value: unknown): PickedFile[] {
  if (!isRecord(value) || !Array.isArray(value['files'])) return [];
  return value['files'].flatMap((file: unknown) => {
    // With one file, the module slips its `"type" to "file"` pair into the list.
    if (!isRecord(file)) return [];
    const uri = text(file['contentUri']);
    if (uri === null) return [];
    return [
      {
        uri,
        name: text(file['fileName']) ?? 'document',
        mimeType: text(file['mimeType']),
        size: bytes(file['fileSize']),
      },
    ];
  });
}

/** A shared image becomes a photo of the message, the other files its documents. */
export function isSharedImage({ name, mimeType }: PickedFile): boolean {
  if (mimeType !== null) return mimeType.toLowerCase().startsWith('image/');
  const dot = name.lastIndexOf('.');
  return dot > 0 && IMAGE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}
