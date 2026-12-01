import { z } from 'zod';
import { displayTextSchema } from './streamEvents';

export const messageRoleSchema = z.enum(['user', 'assistant']);
export const messageStatusSchema = z.enum(['complete', 'interrupted', 'error']);

// Datetimes are UTC with a `Z` suffix only (what `Date.toISOString()` produces); offsets are rejected.
export const conversationSchema = z.object({
  id: z.uuid(),
  title: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

/**
 * A tool bubble: `running` until its result, then `done` (whether the tool succeeded or not: the
 * reply's text says so), or `cancelled` when the reply ended before the result.
 */
export const activityStateSchema = z.enum(['running', 'done', 'cancelled']);
export const activityEntrySchema = z.object({
  label: displayTextSchema,
  state: activityStateSchema,
});
/**
 * An action card: `pending` while the owner decides, then `approved` or `refused`, or `cancelled`
 * when the reply ended before any decision.
 */
export const actionStateSchema = z.enum(['pending', 'approved', 'refused', 'cancelled']);
/** The action a write tool proposed, as the `action-proposed` event showed it; `kind` tells it apart. */
export const actionEntrySchema = z.object({
  kind: z.literal('action'),
  actionId: z.uuid(),
  title: displayTextSchema,
  detail: displayTextSchema,
  state: actionStateSchema,
});
/** One entry of a reply's activity: a tool bubble (no `kind`, as before), or an action card. */
export const messageActivityEntrySchema = z.union([actionEntrySchema, activityEntrySchema]);
/** What Murphy did during a reply, in order: one entry per tool call or proposed action. */
export const messageActivitySchema = z.array(messageActivityEntrySchema);

export const messageSchema = z.object({
  id: z.uuid(),
  conversationId: z.uuid(),
  role: messageRoleSchema,
  content: z.string(),
  status: messageStatusSchema,
  createdAt: z.iso.datetime(),
  /** Absent for a message without any tool call. */
  activity: messageActivitySchema.optional(),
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
/** The owner's answer to an action card. */
export const decideActionRequestSchema = z.object({ approved: z.boolean() });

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
export type ActivityState = z.infer<typeof activityStateSchema>;
export type ActivityEntry = z.infer<typeof activityEntrySchema>;
export type ActionState = z.infer<typeof actionStateSchema>;
export type ActionEntry = z.infer<typeof actionEntrySchema>;
export type MessageActivityEntry = z.infer<typeof messageActivityEntrySchema>;
export type MessageActivity = z.infer<typeof messageActivitySchema>;
export type CreateMessageRequest = z.infer<typeof createMessageRequestSchema>;
export type DecideActionRequest = z.infer<typeof decideActionRequestSchema>;
export type RenameConversationRequest = z.infer<typeof renameConversationRequestSchema>;
export type ConversationListResponse = z.infer<typeof conversationListResponseSchema>;
export type MessageListResponse = z.infer<typeof messageListResponseSchema>;
export type HealthResponse = z.infer<typeof healthResponseSchema>;
export type ApiError = z.infer<typeof apiErrorSchema>;
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;
