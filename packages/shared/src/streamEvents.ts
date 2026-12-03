import { z } from 'zod';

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
  userMessageId: z.uuid(),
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

/** The longest French text the server builds for the app to display as is, in code points. */
export const MAX_DISPLAY_TEXT_LENGTH = 200;

/** French text built by the server for the app to display as is: a tool bubble, a card. */
export const displayTextSchema = z.string().trim().min(1).max(MAX_DISPLAY_TEXT_LENGTH);

/**
 * The name of a tool as the server registers it (`web_search`, `read_page`, `datetime`…): lets the
 * app pick an icon. The server always sends it; optional on reading, for the bubbles saved before.
 */
export const toolNameSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);

const toolStartEventSchema = z.object({
  type: z.literal('tool-start'),
  toolCallId: z.uuid(),
  tool: toolNameSchema.optional(),
  label: displayTextSchema,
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
});

const actionProposedEventSchema = z.object({
  type: z.literal('action-proposed'),
  actionId: z.uuid(),
  title: displayTextSchema,
  detail: displayTextSchema,
});

const actionDecidedEventSchema = z.object({
  type: z.literal('action-decided'),
  actionId: z.uuid(),
  approved: z.boolean(),
});

/** The most sources one reply numbers: 3 searches of 8 results, and 6 pages read. */
export const MAX_SOURCES = 30;

/** The longest address of a source, in characters. */
export const MAX_SOURCE_URL_LENGTH = 2048;

/** The longest site of a source: a host name has 253 characters at most. */
export const MAX_SOURCE_SITE_LENGTH = 253;

/** Credentials in an address: `user:password@` before the host. */
const CREDENTIALS = /^[a-z][a-z\d+.-]*:\/\/[^/?#]*@/i;

/**
 * Control, format (bidi overrides, zero-width…), private use, surrogate and
 * unassigned characters, except the zero-width non-joiner and joiner that
 * Persian, Indic scripts and emoji need: the page reader keeps them too.
 */
const HIDDEN_CHARACTER = /[^\P{C}\u200c\u200d]/u;

function visible(value: string): boolean {
  return !HIDDEN_CHARACTER.test(value);
}

/**
 * A web page Murphy saw during a reply: what the app shows of it, never its text. The title and
 * the site come from the web: plain text, displayed as such, without any hidden character.
 */
export const sourceSchema = z.object({
  /** The number the text cites as `[n]`. */
  number: z.int().min(1).max(MAX_SOURCES),
  url: z
    .url({ protocol: /^https?$/ })
    .max(MAX_SOURCE_URL_LENGTH)
    .refine((url) => !CREDENTIALS.test(url), { error: 'An address with credentials.' }),
  title: displayTextSchema.refine(visible, { error: 'A hidden character in the title.' }),
  /** The host name in Unicode, without `www.`: display only, the page opens from `url`. */
  site: z
    .string()
    .trim()
    .min(1)
    .max(MAX_SOURCE_SITE_LENGTH)
    .refine(visible, { error: 'A hidden character in the site.' }),
});

/** The sources of a reply: one per number, `MAX_SOURCES` at most. */
export const sourceListSchema = z
  .array(sourceSchema)
  .max(MAX_SOURCES)
  .refine((sources) => new Set(sources.map(({ number }) => number)).size === sources.length, {
    error: 'Two sources share a number.',
  });

/** Every source of the reply so far, sent whenever the list grows. */
const sourcesEventSchema = z.object({
  type: z.literal('sources'),
  sources: sourceListSchema,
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
]);

export type StreamErrorCode = z.infer<typeof streamErrorCodeSchema>;
export type Source = z.infer<typeof sourceSchema>;
export type ToolResultState = z.infer<typeof toolResultStateSchema>;
export type StreamEvent = z.infer<typeof streamEventSchema>;

const KNOWN_TYPES: ReadonlySet<unknown> = new Set(
  streamEventSchema.options.map((option) => option.shape.type.value),
);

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
 * Parses one SSE block. Returns null when the block carries no data (keep-alive, comments)
 * or an event type this version does not know. Throws on invalid JSON or an invalid payload
 * of a known type.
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
  if (
    typeof payload === 'object' &&
    payload !== null &&
    !Array.isArray(payload) &&
    !KNOWN_TYPES.has((payload as { type?: unknown }).type)
  ) {
    return null;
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
