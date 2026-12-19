import { createMessageRequestSchema, MAX_ATTACHMENTS_PER_MESSAGE } from '@murphy/shared';

/**
 * The text of a message as sent, trimmed, by the server's rule (`createMessageRequestSchema`): at
 * most `MAX_MESSAGE_LENGTH` code points, and not empty without an attachment; `null` when it
 * cannot be sent, or with more than `MAX_ATTACHMENTS_PER_MESSAGE` photos and documents together.
 */
export function messageContent(content: string, attachmentCount: number): string | null {
  if (attachmentCount > MAX_ATTACHMENTS_PER_MESSAGE) return null;
  const parsed = createMessageRequestSchema.shape.content.safeParse(content);
  if (!parsed.success) return null;
  return parsed.data !== '' || attachmentCount > 0 ? parsed.data : null;
}
