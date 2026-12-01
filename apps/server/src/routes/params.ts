import type { Conversation } from '@murphy/shared';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { invalidRequest, notFound } from '../errors.js';

const idSchema = z.uuid();

/** The `:id` route parameter, or a French 400. */
export function parseId(params: unknown): string {
  const id = idSchema.safeParse((params as { id?: unknown }).id);
  if (!id.success) throw invalidRequest('Identifiant de conversation invalide.');
  return id.data;
}

/** The `:actionId` route parameter, or a French 400. */
export function parseActionId(params: unknown): string {
  const id = idSchema.safeParse((params as { actionId?: unknown }).actionId);
  if (!id.success) throw invalidRequest("Identifiant d'action invalide.");
  return id.data;
}

/** The conversation, or a French 404. */
export function requireConversation(db: Db, id: string): Conversation {
  const conversation = db.conversations.get(id);
  if (conversation === undefined) throw notFound('Conversation introuvable.');
  return conversation;
}
