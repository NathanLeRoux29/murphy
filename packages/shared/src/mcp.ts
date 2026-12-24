import { z } from 'zod';
import { cleanLineSchema } from './text';

/** The most MCP servers the owner adds, local ones included. */
export const MAX_MCP_SERVERS = 10;

/** The most local MCP servers, one per slot of the runner. */
export const MAX_LOCAL_MCP_SERVERS = 3;

/** The most MCP tools switched on at once, every server together, paused ones included. */
export const MAX_ACTIVE_MCP_TOOLS = 20;

/** The longest name of a server, in code points once cleaned. */
export const MAX_MCP_SERVER_NAME_LENGTH = 40;

/** The longest address of an online server. */
export const MAX_MCP_URL_LENGTH = 2048;

/** The longest key of an online server. */
export const MAX_MCP_KEY_LENGTH = 4096;

/** The longest description of a tool Murphy keeps, in code points, past which it is cut. */
export const MAX_MCP_TOOL_DESCRIPTION_LENGTH = 1000;

/** The longest arguments of a card of a tool, serialized: past them, no card is proposed. */
export const MAX_MCP_CARD_ARGS_LENGTH = 8 * 1024;

/**
 * The longest summary of a card, its line once folded (« Révision du vélo »), and the longest
 * title of an argument.
 */
export const MAX_MCP_CARD_SUMMARY_LENGTH = 60;

/** The longest error of a service an action keeps (`serviceError`), in code points. */
export const MAX_MCP_SERVICE_ERROR_LENGTH = 300;

/** The longest line of arguments under the step of a tool of a service (`detail`). */
export const MAX_ACTIVITY_DETAIL_LENGTH = 80;

/**
 * The longest last line of a local server that stopped, in characters: the runner cuts it, Murphy
 * cuts it again.
 */
export const MAX_MCP_LAST_LINE_LENGTH = 200;

/** The most environment variables of a local server. */
export const MAX_MCP_ENV_VARS = 20;

/** The longest original name of a tool, by the naming rule of MCP. */
const MAX_MCP_TOOL_NAME_LENGTH = 128;

/** The longest command of a local server, as typed in one line. */
const MAX_MCP_COMMAND_LENGTH = 4096;

/** A text of at most `max` code points, as the server cuts them: emoji count once. */
function withinCodePoints(max: number) {
  return (text: string) => Array.from(text).length <= max;
}

/**
 * The card of an action of a tool of a service (`mcp` of `actionProposalSchema`), built by the
 * server from its catalog, never by asking the service: the name the owner gave the service, the
 * original name of the tool and its description (cut, with « … »), the exact arguments that will
 * go (8 KB at most, serialized), the titles of their keys the schema gives, and the summary of the
 * folded line (the first text argument, 60 characters at most). The description and the titles
 * come from the service: plain text, never markup nor instructions.
 */
export const mcpCardSchema = z.object({
  service: z.string().trim().min(1).max(MAX_MCP_SERVER_NAME_LENGTH),
  tool: z.string().min(1).max(MAX_MCP_TOOL_NAME_LENGTH),
  description: z
    .string()
    .min(1)
    .refine(withinCodePoints(MAX_MCP_TOOL_DESCRIPTION_LENGTH + 1)),
  args: z
    .record(z.string(), z.json())
    .refine((args) => JSON.stringify(args).length <= MAX_MCP_CARD_ARGS_LENGTH),
  titles: z.record(z.string(), z.string().refine(withinCodePoints(MAX_MCP_CARD_SUMMARY_LENGTH))),
  summary: z
    .string()
    .trim()
    .min(1)
    .refine(withinCodePoints(MAX_MCP_CARD_SUMMARY_LENGTH))
    .optional(),
});

/**
 * The error a service answered to an action (`serviceError`): its text, cut at 300 code points,
 * control characters taken out by the server. Shown between quotes, never as instructions.
 */
export const mcpServiceErrorSchema = z
  .string()
  .trim()
  .min(1)
  .refine(withinCodePoints(MAX_MCP_SERVICE_ERROR_LENGTH));

/**
 * The line under the step of a tool of a service: its arguments in one line (« query : vélo »),
 * 80 code points at most.
 */
export const activityDetailSchema = z
  .string()
  .trim()
  .min(1)
  .refine(withinCodePoints(MAX_ACTIVITY_DETAIL_LENGTH));

/** `remote`: an `https://` address (Streamable HTTP). `local`: an `npx` or `uvx` command. */
export const mcpServerKindSchema = z.enum(['remote', 'local']);

/**
 * `connected`: its tools are read. `unreachable`: it did not answer, tried again every 5 minutes.
 * `error`: it refused the key, asks for OAuth, or a local one stopped twice; never tried again
 * alone.
 */
export const mcpServerStateSchema = z.enum(['connected', 'unreachable', 'error']);

/** Why a server is in `error`: a fixed reason, never the text of the server. */
export const mcpServerErrorSchema = z.enum([
  'refused_key',
  'oauth_required',
  'crashed',
  'local_unavailable',
]);

/** `changed`: the tool changed, paused until « J'ai lu ». `new`: it came after the adding. */
export const mcpToolReviewSchema = z.enum(['changed', 'new']);

/** What changed in a tool: what pauses it. */
export const mcpToolChangeSchema = z.enum(['description', 'schema', 'readOnly']);

/** Why Murphy cannot offer a tool: its schema is too big, or unreadable, or its name invalid. */
export const mcpToolRefusalSchema = z.enum(['too_big', 'bad_schema', 'bad_name']);

/**
 * Why adding a server, or replacing its key, failed: the `reason` of the error envelope. Nothing
 * is saved after any of them.
 */
export const mcpFailureReasonSchema = z.enum([
  'invalid_url',
  'private_address',
  'invalid_header',
  'invalid_command',
  'invalid_env',
  'duplicate_name',
  'too_many_servers',
  'local_unavailable',
  'no_local_slot',
  'refused_key',
  'oauth_required',
  'unreachable',
  'not_mcp',
  'crashed',
]);

/** The name the owner gives a server (« Notes de test »), unique without its case. */
export const mcpServerNameSchema = cleanLineSchema(MAX_MCP_SERVER_NAME_LENGTH);

/**
 * The key of an online server: visible ASCII characters and spaces, neither first nor last, never a
 * line break. It goes as is in an HTTP header.
 */
export const mcpKeySchema = z
  .string()
  .max(MAX_MCP_KEY_LENGTH)
  .regex(/^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/);

/**
 * The headers a key never goes in: those of HTTP itself, of the body, and of MCP's transport.
 * Compared lowercase; a name ending in `-` is a prefix.
 */
const FORBIDDEN_HEADERS = [
  'host',
  'content-',
  'accept',
  'mcp-',
  'connection',
  'cookie',
  'transfer-encoding',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
  'expect',
  'proxy-',
  'last-event-id',
  // Murphy's own: `x-murphy-call` ties an answer to its call, and is never sent to the server.
  'x-murphy-',
];

function forbiddenHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return FORBIDDEN_HEADERS.some((forbidden) =>
    forbidden.endsWith('-') || forbidden === 'accept'
      ? lower.startsWith(forbidden)
      : lower === forbidden,
  );
}

/** The header « Autre en-tête » sends the key alone in: an HTTP token, never a reserved one. */
export const mcpHeaderNameSchema = z
  .string()
  .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/)
  .refine((name) => !forbiddenHeader(name));

/**
 * The address of an online server, if it may be one: `https://`, no credentials, no fragment,
 * 2 048 characters at most, any port. Whether it leads to the local network is the server's to
 * check, once resolved.
 */
export function parseMcpUrl(input: string): URL | null {
  if (input.length > MAX_MCP_URL_LENGTH) return null;
  const url = URL.parse(input);
  if (url?.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.hash !== '' || input.includes('#')) return null;
  return url;
}

const envVarSchema = z.strictObject({
  name: z.string().regex(/^[A-Z_][A-Z0-9_]{0,63}$/),
  value: z
    .string()
    .max(4096)
    .refine((value) => !value.includes('\u0000')),
});

/**
 * `POST /mcp/servers`: an online server (`url`, `key` and its `header` optional, `header` only
 * with a key) or a local one (`command`, `env`). The server checks the address and the command.
 */
export const mcpAddServerRequestSchema = z.discriminatedUnion('kind', [
  z
    .strictObject({
      kind: z.literal('remote'),
      name: mcpServerNameSchema,
      url: z.string().min(1).max(MAX_MCP_URL_LENGTH),
      key: mcpKeySchema.optional(),
      header: mcpHeaderNameSchema.optional(),
    })
    .refine((body) => body.header === undefined || body.key !== undefined),
  z.strictObject({
    kind: z.literal('local'),
    name: mcpServerNameSchema,
    command: z.string().min(1).max(MAX_MCP_COMMAND_LENGTH),
    env: z.array(envVarSchema).max(MAX_MCP_ENV_VARS).default([]),
  }),
]);

/** `PATCH /mcp/servers/:id/tools/:name`: one switch at least. */
export const mcpToolUpdateRequestSchema = z
  .strictObject({ enabled: z.boolean().optional(), confirm: z.boolean().optional() })
  .refine((body) => body.enabled !== undefined || body.confirm !== undefined);

/**
 * `PATCH /mcp/servers/:id/local`: the new command, or the variables, of a local server, one at
 * least. A variable without `value` keeps its value; one left out is taken away.
 */
export const mcpLocalUpdateRequestSchema = z
  .strictObject({
    command: z.string().min(1).max(MAX_MCP_COMMAND_LENGTH).optional(),
    env: z
      .array(envVarSchema.extend({ value: envVarSchema.shape.value.optional() }))
      .max(MAX_MCP_ENV_VARS)
      .optional(),
  })
  .refine((body) => body.command !== undefined || body.env !== undefined);

/** `PUT /mcp/servers/:id/key`: the new key, and the header it goes in (`Authorization` without). */
export const mcpKeyRequestSchema = z.strictObject({
  key: mcpKeySchema,
  header: mcpHeaderNameSchema.optional(),
});

/**
 * A server as the Settings show it: never its key nor the values of its variables (`hasKey`, the
 * names of the variables). `address` is the host and the path of an online one, without query;
 * `command` the command of a local one, as typed. `lastLine`: the last line of a local one that
 * stopped (`crashed`), the values of its variables hidden, and its `exitCode`. `toolsActive` counts its tools
 * switched on and usable, `toolsTotal` those the server lists, `toReview` those changed or new.
 */
export const mcpServerSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  kind: mcpServerKindSchema,
  state: mcpServerStateSchema,
  stateSince: z.iso.datetime(),
  error: mcpServerErrorSchema.optional().catch(undefined),
  address: z.string().optional(),
  command: z.string().optional(),
  lastLine: z.string().max(MAX_MCP_LAST_LINE_LENGTH).optional(),
  /** The exit code of a local server that stopped (`crashed`), when it exited by itself. */
  exitCode: z.int().optional(),
  hasKey: z.boolean(),
  header: z.string().optional(),
  env: z.array(z.string()),
  toolsActive: z.int().min(0),
  toolsTotal: z.int().min(0),
  toReview: z.int().min(0),
});

/** `GET /mcp/servers`. `localAvailable`: the local servers are installed on the server. */
export const mcpServersResponseSchema = z.object({
  servers: z.array(mcpServerSchema),
  localAvailable: z.boolean(),
  activeTools: z.int().min(0),
  maxActiveTools: z.int().min(1),
});

/**
 * A tool of a server, as the server gives it: its original name and its description, cut, both
 * untrusted text. `confirmRestored`: the validation was put back on by a change, it was off (from
 * the adding of the server, or switched off by the owner). `previousDescription`: the description before a change, for « Avant ».
 * `present` false once the server no longer lists it.
 */
export const mcpToolSchema = z.object({
  name: z.string().min(1),
  description: z.string(),
  readOnly: z.boolean(),
  enabled: z.boolean(),
  confirm: z.boolean(),
  confirmRestored: z.boolean(),
  review: mcpToolReviewSchema.nullable().catch(null),
  changes: z.array(mcpToolChangeSchema).catch([]),
  previousDescription: z.string().optional(),
  refused: mcpToolRefusalSchema.optional().catch(undefined),
  present: z.boolean(),
});

/** `GET /mcp/servers/:id`, and the answer of an adding: the server, then its tools in order. */
export const mcpServerDetailResponseSchema = z.object({
  server: mcpServerSchema,
  tools: z.array(mcpToolSchema),
});

export type McpServerKind = z.infer<typeof mcpServerKindSchema>;
export type McpServerState = z.infer<typeof mcpServerStateSchema>;
export type McpServerError = z.infer<typeof mcpServerErrorSchema>;
export type McpToolReview = z.infer<typeof mcpToolReviewSchema>;
export type McpToolChange = z.infer<typeof mcpToolChangeSchema>;
export type McpToolRefusal = z.infer<typeof mcpToolRefusalSchema>;
export type McpFailureReason = z.infer<typeof mcpFailureReasonSchema>;
export type McpAddServerRequest = z.infer<typeof mcpAddServerRequestSchema>;
export type McpToolUpdateRequest = z.infer<typeof mcpToolUpdateRequestSchema>;
export type McpKeyRequest = z.infer<typeof mcpKeyRequestSchema>;
export type McpLocalUpdateRequest = z.infer<typeof mcpLocalUpdateRequestSchema>;
export type McpServer = z.infer<typeof mcpServerSchema>;
export type McpServersResponse = z.infer<typeof mcpServersResponseSchema>;
export type McpTool = z.infer<typeof mcpToolSchema>;
export type McpCard = z.infer<typeof mcpCardSchema>;
export type McpServerDetailResponse = z.infer<typeof mcpServerDetailResponseSchema>;
