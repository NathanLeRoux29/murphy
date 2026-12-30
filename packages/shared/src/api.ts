import { z } from 'zod';
import { messageActionsSchema } from './actions';
import { displayTextSchema, toolNameSchema } from './display';
import { messageMemorySchema } from './memory';
import { documentSchema, MAX_ATTACHMENTS_PER_MESSAGE } from './documents';
import { MAX_PHOTOS_PER_MESSAGE, photoSchema } from './photos';
import { sourceListSchema } from './streamEvents';
import { listToolResultSchema } from './lists';
import { mealToolResultSchema } from './mealCards';
import { pantryToolResultSchema } from './pantryCards';
import { recipeToolResultSchema } from './recipeCards';
import { reminderToolResultSchema, timerToolResultSchema } from './reminders';
import { mailCardResultSchema } from './mailResults';
import { activityDetailSchema, MAX_MCP_LAST_LINE_LENGTH } from './mcp';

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
 * A tool bubble: `running` until its result, then `done`, or `failed` when the service the tool
 * relies on broke down (a refusal of the tool itself, such as a limit reached, stays `done`: the
 * reply's text says so), or `cancelled` when the reply ended before the result.
 */
export const activityStateSchema = z.enum(['running', 'done', 'cancelled', 'failed']);
export const activityEntrySchema = z.object({
  /** The tool called; absent from the bubbles saved before it was. */
  tool: toolNameSchema.optional(),
  label: displayTextSchema,
  state: activityStateSchema,
  /**
   * The structured result of an action of Murphy on the lists (`listToolResultSchema`), kept with
   * the bubble for the small card the app shows in the conversation; absent from an older server,
   * from a bubble without such a result, and read as absent from a card this version cannot
   * read — one a newer server saved, say. Like `memory`, the bubble survives it. `reminder` and
   * `timer` keep the cards of the reminders and the timers (`reminderToolResultSchema`,
   * `timerToolResultSchema`) the same way, `mail` the card of the mails Murphy shows
   * (`mailCardResultSchema`), `recipe` the card of Murphy's tool of the notebook of recipes
   * (`recipeToolResultSchema`), `meal` the card of Murphy's tool of the week of meals
   * (`mealToolResultSchema`), and `pantry` the card of Murphy's tool of the stock
   * (`pantryToolResultSchema`).
   */
  list: listToolResultSchema.optional().catch(undefined),
  reminder: reminderToolResultSchema.optional().catch(undefined),
  timer: timerToolResultSchema.optional().catch(undefined),
  mail: mailCardResultSchema.optional().catch(undefined),
  recipe: recipeToolResultSchema.optional().catch(undefined),
  meal: mealToolResultSchema.optional().catch(undefined),
  pantry: pantryToolResultSchema.optional().catch(undefined),
  /**
   * A short line under the bubble: the arguments of a tool of a service, in one line (« query :
   * vélo »). Read with tolerance: one this version cannot read reads as none.
   */
  detail: activityDetailSchema.optional().catch(undefined),
});
/**
 * The most tool calls the server runs for one reply, every tool counted, those without a bubble
 * too: a call beyond is refused to the model. It also bounds the bubbles of a reply.
 */
export const MAX_TOOL_CALLS_PER_REPLY = 50;

/** What Murphy did during a reply, in order: one entry per tool call that shows a bubble. */
export const messageActivitySchema = z.array(activityEntrySchema).max(MAX_TOOL_CALLS_PER_REPLY);

export const messageSchema = z.object({
  id: z.uuid(),
  conversationId: z.uuid(),
  role: messageRoleSchema,
  content: z.string(),
  status: messageStatusSchema,
  createdAt: z.iso.datetime(),
  /** Absent for a message without any tool call. */
  activity: messageActivitySchema.optional(),
  /**
   * The sources the reply cites, numbered as its text shows them (`renumberCitations`). Absent
   * for a reply that cites none.
   */
  sources: sourceListSchema.optional(),
  /**
   * What Murphy did to the memory card during the reply, in order (`messageMemorySchema`): read
   * loosely, never keeping the conversation from being read. Absent for a reply that did nothing.
   */
  memory: messageMemorySchema,
  /**
   * The actions the reply proposed to the owner, in order, each with what became of it
   * (`messageActionsSchema`): read loosely, like `memory`. Absent for a reply that proposed none.
   */
  actions: messageActionsSchema,
  /** The photos of a message of the owner, in the order sent. Absent for a message without any. */
  photos: z.array(photoSchema).max(MAX_PHOTOS_PER_MESSAGE).optional(),
  /**
   * The documents of a message of the owner, in the order sent, after its photos. Absent for a
   * message without any.
   */
  documents: z.array(documentSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
  /**
   * The reply the server is still writing (#526), in a read of the conversation only: its row
   * holds what it had before. Absent for any other message.
   */
  replying: z.literal(true).optional(),
});

// Length limits are counted in Unicode code points (zod 4), not UTF-16 code units, after trimming.
export const MAX_MESSAGE_LENGTH = 20_000;
export const MAX_TITLE_LENGTH = 120;

/** Ids of attachments sent beforehand, each once, in the order given. */
const attachmentIdsSchema = (max: number) =>
  z
    .array(z.uuid())
    .max(max)
    .refine((ids) => new Set(ids).size === ids.length)
    .optional();

/**
 * A message of the owner: a text, photos (`POST /photos`) and documents (`POST /documents`) sent
 * beforehand by their ids, in the order given, `MAX_ATTACHMENTS_PER_MESSAGE` attachments at most
 * in all, or both. The text may be absent, empty or blank only with an attachment at least: it
 * then reads as `''`.
 */
export const createMessageRequestSchema = z
  .object({
    content: z.string().trim().max(MAX_MESSAGE_LENGTH).default(''),
    photos: attachmentIdsSchema(MAX_PHOTOS_PER_MESSAGE),
    documents: attachmentIdsSchema(MAX_ATTACHMENTS_PER_MESSAGE),
    /**
     * The message was said aloud (dictation, hands-free): the reply of this turn alone is short,
     * without Markdown, to be heard (#412).
     */
    spoken: z.boolean().optional(),
  })
  .refine(
    ({ photos = [], documents = [] }) =>
      photos.length + documents.length <= MAX_ATTACHMENTS_PER_MESSAGE,
  )
  .refine(
    ({ content, photos = [], documents = [] }) =>
      content !== '' || photos.length + documents.length > 0,
  );
export const renameConversationRequestSchema = z.object({
  title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
});

export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  model: z.string().min(1),
  /** The version of the server, `0.1.N` (`0.1.0-dev` outside its image); absent from older servers. */
  version: z.string().min(1).optional(),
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
  'unavailable',
  'internal',
]);
/**
 * The body of every error. `reason`: why, more precisely than `code`, for the app to choose its
 * text (`mcpFailureReasonSchema`, say); absent from most errors.
 */
export const apiErrorSchema = z.object({
  error: z.object({
    code: apiErrorCodeSchema,
    message: z.string().min(1),
    reason: z.string().min(1).optional(),
    /**
     * The last line of a local MCP server that stopped as it started (`crashed`), the values of
     * its variables hidden: shown as the server wrote it, never as instructions.
     */
    lastLine: z.string().min(1).max(MAX_MCP_LAST_LINE_LENGTH).optional(),
    /** The exit code of that server, when it exited by itself: « Arrêté au démarrage (code 1) ». */
    exitCode: z.int().optional(),
  }),
});

export type Conversation = z.infer<typeof conversationSchema>;
export type Message = z.infer<typeof messageSchema>;
export type MessageRole = z.infer<typeof messageRoleSchema>;
export type MessageStatus = z.infer<typeof messageStatusSchema>;
export type ActivityState = z.infer<typeof activityStateSchema>;
export type ActivityEntry = z.infer<typeof activityEntrySchema>;
export type MessageActivity = z.infer<typeof messageActivitySchema>;
export type CreateMessageRequest = z.infer<typeof createMessageRequestSchema>;
export type RenameConversationRequest = z.infer<typeof renameConversationRequestSchema>;
export type ConversationListResponse = z.infer<typeof conversationListResponseSchema>;
export type MessageListResponse = z.infer<typeof messageListResponseSchema>;
export type HealthResponse = z.infer<typeof healthResponseSchema>;
export type ApiError = z.infer<typeof apiErrorSchema>;
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;
