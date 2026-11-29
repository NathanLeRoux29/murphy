import { z } from 'zod';

export const messageRoleSchema = z.enum(['user', 'assistant']);
export const messageStatusSchema = z.enum(['complete', 'interrupted', 'error']);

// Datetimes are UTC with a `Z` suffix only (what `Date.toISOString()` produces); offsets are rejected.
export const conversationSchema = z.object({
  id: z.uuid(),
  title: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const messageSchema = z.object({
  id: z.uuid(),
  conversationId: z.uuid(),
  role: messageRoleSchema,
  content: z.string(),
  status: messageStatusSchema,
  createdAt: z.iso.datetime(),
});

// Length limits are counted in Unicode code points (zod 4), not UTF-16 code units, after trimming.
export const MAX_MESSAGE_LENGTH = 20_000;
export const MAX_TITLE_LENGTH = 120;

export const createMessageRequestSchema = z.object({
  content: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
});
export const renameConversationRequestSchema = z.object({
  title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
});

export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  model: z.string().min(1),
});
export const conversationListResponseSchema = z.object({
  conversations: z.array(conversationSchema),
});
export const messageListResponseSchema = z.object({ messages: z.array(messageSchema) });

export const apiErrorCodeSchema = z.enum([
  'invalid_request',
  'unauthorized',
  'not_found',
  'conflict',
  'rate_limited',
  'internal',
]);
export const apiErrorSchema = z.object({
  error: z.object({ code: apiErrorCodeSchema, message: z.string().min(1) }),
});

export type Conversation = z.infer<typeof conversationSchema>;
export type Message = z.infer<typeof messageSchema>;
export type MessageRole = z.infer<typeof messageRoleSchema>;
export type MessageStatus = z.infer<typeof messageStatusSchema>;
export type CreateMessageRequest = z.infer<typeof createMessageRequestSchema>;
export type RenameConversationRequest = z.infer<typeof renameConversationRequestSchema>;
export type ConversationListResponse = z.infer<typeof conversationListResponseSchema>;
export type MessageListResponse = z.infer<typeof messageListResponseSchema>;
export type HealthResponse = z.infer<typeof healthResponseSchema>;
export type ApiError = z.infer<typeof apiErrorSchema>;
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;
