import { z } from 'zod';
import { actionSchema, isKnownActionState } from './actions';
import { displayTextSchema, toolNameSchema } from './display';
import { isKnownMemoryEventKind, memoryEventSchema } from './memory';
import { isVisibleText } from './text';
import { listToolResultSchema } from './lists';
import { mealToolResultSchema } from './mealCards';
import { pantryToolResultSchema } from './pantryCards';
import { recipeToolResultSchema } from './recipeCards';
import { reminderToolResultSchema, timerToolResultSchema } from './reminders';
import { mailCardResultSchema } from './mailResults';
import { activityDetailSchema } from './mcp';

const streamErrorCodeSchema = z.enum([
  'llm_error',
  'llm_timeout',
  'interrupted',
  'invalid_request',
  'not_found',
  'unauthorized',
  'internal',
]);

const startEventSchema = z.object({
  type: z.literal('start'),
  /** The message of the owner it answers; absent for a turn the app launched (#333). */
  userMessageId: z.uuid().optional(),
  assistantMessageId: z.uuid(),
});

const deltaEventSchema = z.object({
  type: z.literal('delta'),
  text: z.string(),
});

const titleEventSchema = z.object({
  type: z.literal('title'),
  title: z.string().trim().min(1),
});

const doneEventSchema = z.object({
  type: z.literal('done'),
  messageId: z.uuid(),
});

const errorEventSchema = z.object({
  type: z.literal('error'),
  code: streamErrorCodeSchema,
  message: z.string().min(1),
});

const toolStartEventSchema = z.object({
  type: z.literal('tool-start'),
  toolCallId: z.uuid(),
  tool: toolNameSchema.optional(),
  label: displayTextSchema,
  /** The line under the bubble (`activityEntrySchema`), read with tolerance. */
  detail: activityDetailSchema.optional().catch(undefined),
});

/**
 * How a tool call ended: `failed` when the service it relies on broke down (unreachable, or an
 * answer it could not read). Absent from an older server's events: read as `done`.
 */
const toolResultStateSchema = z.enum(['done', 'failed']);

const toolResultEventSchema = z.object({
  type: z.literal('tool-result'),
  toolCallId: z.uuid(),
  tool: toolNameSchema.optional(),
  label: displayTextSchema,
  state: toolResultStateSchema.optional(),
  /**
   * The structured result of an action of Murphy on the lists (`listToolResultSchema`), for the
   * small card the app shows in the conversation; absent from an older server, from a tool
   * without such a result, and read as absent from a card this version cannot read — one a
   * newer server sends, say. The bubble survives it. `reminder` and `timer` hold the cards of
   * the reminders and the timers (`reminderToolResultSchema`, `timerToolResultSchema`) the same
   * way, `mail` the card of the mails Murphy shows (`mailCardResultSchema`), `recipe` the card
   * of Murphy's tool of the notebook of recipes (`recipeToolResultSchema`), `meal` the card of
   * Murphy's tool of the week of meals (`mealToolResultSchema`), and `pantry` the card of Murphy's
   * tool of the stock (`pantryToolResultSchema`).
   */
  list: listToolResultSchema.optional().catch(undefined),
  reminder: reminderToolResultSchema.optional().catch(undefined),
  timer: timerToolResultSchema.optional().catch(undefined),
  mail: mailCardResultSchema.optional().catch(undefined),
  recipe: recipeToolResultSchema.optional().catch(undefined),
  meal: mealToolResultSchema.optional().catch(undefined),
  pantry: pantryToolResultSchema.optional().catch(undefined),
  /** The line under the bubble (`activityEntrySchema`), read with tolerance. */
  detail: activityDetailSchema.optional().catch(undefined),
});

/** Murphy proposed an action: the card, waiting for the owner (`pending`). */
const actionProposedEventSchema = z.object({
  type: z.literal('action-proposed'),
  action: actionSchema,
});

/**
 * The owner decided on an action of the reply while it was still streaming: the action as the
 * decision left it (`running`, then `done` or `failed`; `cancelled`).
 */
const actionDecidedEventSchema = z.object({
  type: z.literal('action-decided'),
  action: actionSchema,
});

/** The most sources one reply numbers: 3 searches of 8 results, and 6 pages read. */
export const MAX_SOURCES = 30;

/** The longest address of a source, in characters. */
export const MAX_SOURCE_URL_LENGTH = 2048;

/** The longest site of a source: a host name has 253 characters at most. */
export const MAX_SOURCE_SITE_LENGTH = 253;

/** The number a reply's text cites a source with, as `[n]`. */
const sourceNumberSchema = z.int().min(1).max(MAX_SOURCES);

/** The title of a source, shown as plain text: without any hidden character. */
const sourceTitleSchema = displayTextSchema.refine(isVisibleText, {
  error: 'A hidden character in the title.',
});

/** Credentials in an address: `user:password@` before the host. */
const CREDENTIALS = /^[a-z][a-z\d+.-]*:\/\/[^/?#]*@/i;

/**
 * A web page Murphy saw during a reply: what the app shows of it, never its text. The title and
 * the site come from the web: plain text, displayed as such, without any hidden character.
 */
export const sourceSchema = z.object({
  /** Absent from the sources saved before a reply could cite a conversation. */
  kind: z.literal('web').optional(),
  /** The number the text cites as `[n]`. */
  number: sourceNumberSchema,
  url: z
    .url({ protocol: /^https?$/ })
    .max(MAX_SOURCE_URL_LENGTH)
    .refine((url) => !CREDENTIALS.test(url), { error: 'An address with credentials.' }),
  title: sourceTitleSchema,
  /** The host name in Unicode, without `www.`: display only, the page opens from `url`. */
  site: z
    .string()
    .trim()
    .min(1)
    .max(MAX_SOURCE_SITE_LENGTH)
    .refine(isVisibleText, { error: 'A hidden character in the site.' }),
});

/**
 * A message of an earlier conversation, found by searching the conversations: what the app shows
 * of it, and where to open it. The title is the conversation's, `null` when it has none.
 */
export const conversationSourceSchema = z.object({
  kind: z.literal('conversation'),
  number: sourceNumberSchema,
  conversationId: z.uuid(),
  messageId: z.uuid(),
  title: sourceTitleSchema.nullable(),
  /** When the message cited was written. */
  date: z.iso.datetime(),
});

/** A source a reply cites: a web page, or a message of an earlier conversation. */
export const replySourceSchema = z.discriminatedUnion('kind', [
  sourceSchema,
  conversationSourceSchema,
]);

/** Whether a source of a reply is a web page, saved before sources had a kind or not. */
export function isWebSource(source: ReplySource): source is Source {
  return source.kind !== 'conversation';
}

/**
 * The sources of a reply as written: web pages and conversations numbered in one series, one per
 * number, `MAX_SOURCES` at most.
 */
const writtenSourceListSchema = z
  .array(replySourceSchema)
  .max(MAX_SOURCES)
  .refine((sources) => new Set(sources.map(({ number }) => number)).size === sources.length, {
    error: 'Two sources share a number.',
  });

const KNOWN_SOURCE_KINDS: ReadonlySet<unknown> = new Set([
  sourceSchema.shape.kind.unwrap().value,
  conversationSourceSchema.shape.kind.value,
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A list of sources without those of a kind this version does not know; anything else as is. */
function withoutUnknownSources(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.filter(
    (source) =>
      !isRecord(source) || source['kind'] === undefined || KNOWN_SOURCE_KINDS.has(source['kind']),
  );
}

/**
 * The sources of a reply as read (`writtenSourceListSchema`), one by one: a source it cannot
 * read, of a kind a newer server saved or saved before a rule grew stricter, is left out, the
 * others kept. Anything but a list, or two sources under one number, still refuse the list.
 */
export const sourceListSchema = z
  .array(z.unknown())
  .transform((sources) =>
    sources.flatMap((source) => {
      const parsed = replySourceSchema.safeParse(source);
      return parsed.success ? [parsed.data] : [];
    }),
  )
  .pipe(writtenSourceListSchema);

/** Every source of the reply so far, sent whenever the list grows. */
const sourcesEventSchema = z.object({
  type: z.literal('sources'),
  sources: writtenSourceListSchema,
});

/** What Murphy just did to the memory card. */
const memoryStreamEventSchema = z.object({
  type: z.literal('memory'),
  event: memoryEventSchema,
});

export const streamEventSchema = z.discriminatedUnion('type', [
  startEventSchema,
  deltaEventSchema,
  titleEventSchema,
  doneEventSchema,
  errorEventSchema,
  toolStartEventSchema,
  toolResultEventSchema,
  actionProposedEventSchema,
  actionDecidedEventSchema,
  sourcesEventSchema,
  memoryStreamEventSchema,
]);

export type StreamErrorCode = z.infer<typeof streamErrorCodeSchema>;
/** A web page among the sources of a reply. */
export type Source = z.infer<typeof sourceSchema>;
export type ConversationSource = z.infer<typeof conversationSourceSchema>;
export type ReplySource = z.infer<typeof replySourceSchema>;
export type ToolResultState = z.infer<typeof toolResultStateSchema>;
export type StreamEvent = z.infer<typeof streamEventSchema>;

const KNOWN_TYPES: ReadonlySet<unknown> = new Set(
  streamEventSchema.options.map((option) => option.shape.type.value),
);

const ACTION_EVENT_TYPES: ReadonlySet<unknown> = new Set([
  actionProposedEventSchema.shape.type.value,
  actionDecidedEventSchema.shape.type.value,
]);

/**
 * Whether a payload is one this version does not know: an event type, a kind of memory event, or
 * a state of an action, that a newer server sends.
 */
function isUnknownEvent(payload: Record<string, unknown>): boolean {
  if (!KNOWN_TYPES.has(payload['type'])) return true;
  const { event, action } = payload;
  if (payload['type'] === 'memory') {
    return isRecord(event) && event['kind'] !== undefined && !isKnownMemoryEventKind(event['kind']);
  }
  return (
    ACTION_EVENT_TYPES.has(payload['type']) &&
    isRecord(action) &&
    action['state'] !== undefined &&
    !isKnownActionState(action['state'])
  );
}

const DATA_FIELD = 'data:';

/**
 * Serialises one event as an SSE block, validating it first (unknown keys are stripped).
 * The JSON `type` field is the source of truth; the `event:` line is informational.
 * JSON.stringify never emits raw newlines, so the data stays on a single line.
 */
export function encodeStreamEvent(event: StreamEvent): string {
  const parsed = streamEventSchema.parse(event);
  return `event: ${parsed.type}\ndata: ${JSON.stringify(parsed)}\n\n`;
}

/**
 * Parses one SSE block. Returns null when the block carries no data (keep-alive, comments),
 * an event type, a kind of memory event or a state of an action this version does not know; leaves out a source of a
 * kind it does not know. Throws on invalid JSON or an invalid payload of a known type.
 */
export function decodeStreamEvent(block: string): StreamEvent | null {
  const dataLines = block
    .split(/\r\n|\r|\n/)
    .filter((line) => line.startsWith(DATA_FIELD))
    .map((line) => line.slice(DATA_FIELD.length).replace(/^ /, ''));
  if (dataLines.length === 0) {
    return null;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(dataLines.join('\n'));
  } catch (cause) {
    throw new Error('SSE data line is not valid JSON', { cause });
  }
  if (isRecord(payload) && isUnknownEvent(payload)) {
    return null;
  }
  if (isRecord(payload) && payload['type'] === 'sources') {
    payload = { ...payload, sources: withoutUnknownSources(payload['sources']) };
  }
  return streamEventSchema.parse(payload);
}

/**
 * Splits buffered SSE text into complete blocks and the unfinished tail.
 * CRLF and CR are normalised to LF; a trailing CR is held back since it may be half of a CRLF.
 */
export function splitSseBlocks(buffer: string): { blocks: string[]; rest: string } {
  const held = buffer.endsWith('\r') ? '\r' : '';
  const text = buffer.slice(0, buffer.length - held.length).replace(/\r\n?/g, '\n');
  const lastBreak = text.lastIndexOf('\n\n');
  if (lastBreak === -1) {
    return { blocks: [], rest: text + held };
  }
  const blocks = text
    .slice(0, lastBreak)
    .split('\n\n')
    .filter((block) => block.trim() !== '');
  return { blocks, rest: text.slice(lastBreak + 2) + held };
}
