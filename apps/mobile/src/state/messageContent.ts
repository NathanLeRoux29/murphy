import { createMessageRequestSchema, MAX_PHOTOS_PER_MESSAGE } from '@murphy/shared';

/**
 * The text of a message as sent, trimmed, by the server's rule (`createMessageRequestSchema`): at
 * most `MAX_MESSAGE_LENGTH` code points, and not empty without a photo; `null` when it cannot be
 * sent, or with more than `MAX_PHOTOS_PER_MESSAGE` photos.
 */
export function messageContent(content: string, photoCount: number): string | null {
  if (photoCount > MAX_PHOTOS_PER_MESSAGE) return null;
  const parsed = createMessageRequestSchema.shape.content.safeParse(content);
  if (!parsed.success) return null;
  return parsed.data !== '' || photoCount > 0 ? parsed.data : null;
}
