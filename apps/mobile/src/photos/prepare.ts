import { MAX_PHOTO_BYTES, MAX_PHOTO_SIDE } from '@murphy/shared';
import { File } from 'expo-file-system';
import {
  ImageManipulator,
  SaveFormat,
  type ImageManipulatorContext,
  type ImageRef,
} from 'expo-image-manipulator';

import { deletePhotoFile, deletePickedCopy, type LocalPhoto } from './files';
import { PHOTO_UNPREPARED } from './notices';

/** The longest side of a photo once prepared, in pixels (design of step 7). */
export const PHOTO_LONG_SIDE = 1600;

/** The JPEG quality of a photo once prepared (design of step 7). */
export const PHOTO_QUALITY = 0.8;

/** The photo could not be prepared: unreadable, or too heavy or too large even once reduced. */
export class PhotoPreparationError extends Error {
  override readonly name = 'PhotoPreparationError';

  constructor() {
    super(PHOTO_UNPREPARED);
  }
}

/** Whether the server takes the photo saved: its weight and its sides (`POST /photos`). */
function fits(photo: LocalPhoto): boolean {
  const { width, height } = photo;
  const size = new File(photo.uri).size;
  return (
    Number.isFinite(size) &&
    size <= MAX_PHOTO_BYTES &&
    width >= 1 &&
    height >= 1 &&
    width <= MAX_PHOTO_SIDE &&
    height <= MAX_PHOTO_SIDE
  );
}

/**
 * Prepares a photo picked or taken for sending: reduced to `PHOTO_LONG_SIDE` on its longest side
 * and saved as a JPEG of quality `PHOTO_QUALITY` in the app's cache.
 *
 * The loader bounds both sides to `PHOTO_LONG_SIDE`, so the longest one is whichever it turns out
 * to be once the photo is upright: it applies the orientation the camera wrote in the photo before
 * reducing it, and never reads the sizes the picker gives. The JPEG written again from the pixels
 * is upright and carries no metadata (position, camera, orientation). The copy of the original the
 * picker left in the app's cache is deleted, whether the photo could be prepared or not.
 *
 * Throws a `PhotoPreparationError` when the photo cannot be read, or is still too heavy or too
 * large for the server once reduced; its reduced copy is then deleted.
 */
export async function preparePhoto(uri: string): Promise<LocalPhoto> {
  let context: ImageManipulatorContext | undefined;
  let image: ImageRef | undefined;
  /** The reduced copy, until it is known to fit. */
  let unchecked: string | undefined;
  try {
    context = ImageManipulator.manipulate(uri, {
      maxWidth: PHOTO_LONG_SIDE,
      maxHeight: PHOTO_LONG_SIDE,
    });
    image = await context.renderAsync();
    const saved = await image.saveAsync({ compress: PHOTO_QUALITY, format: SaveFormat.JPEG });
    unchecked = saved.uri;
    const photo = { uri: saved.uri, width: saved.width, height: saved.height };
    if (!fits(photo)) throw new PhotoPreparationError();
    unchecked = undefined;
    return photo;
  } catch {
    if (unchecked !== undefined) deletePhotoFile(unchecked);
    throw new PhotoPreparationError();
  } finally {
    image?.release();
    context?.release();
    deletePickedCopy(uri);
  }
}
