import { z } from 'zod';

/** The heaviest photo the server takes (`POST /photos`): the app sends far lighter ones. */
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;

/** The longest side of a photo the server takes, in pixels, either way. */
export const MAX_PHOTO_SIDE = 4096;

const photoSideSchema = z.int().min(1).max(MAX_PHOTO_SIDE);

/** A photo stored by the server: the answer of `POST /photos`. */
export const photoSchema = z.object({
  id: z.uuid(),
  width: photoSideSchema,
  height: photoSideSchema,
});

export type Photo = z.infer<typeof photoSchema>;

/** The most photos one message carries. */
export const MAX_PHOTOS_PER_MESSAGE = 3;
