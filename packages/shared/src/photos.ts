import { z } from 'zod';

/** The heaviest photo the server takes (`POST /photos`): the app sends far lighter ones. */
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;

/** The longest side of a photo the server takes, in pixels, either way. */
export const MAX_PHOTO_SIDE = 4096;

/**
 * The message of the 400 the server answers when a photo of a message is unknown (deleted an hour
 * after its upload, with no message to carry it) or already taken: the app sends the photo again,
 * then the message.
 */
export const PHOTO_EXPIRED_MESSAGE = 'Une photo a expiré, renvoie-la.';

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
