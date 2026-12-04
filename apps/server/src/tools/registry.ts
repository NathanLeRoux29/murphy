import { MAX_TOOL_CALLS_PER_REPLY, toolNameSchema } from '@murphy/shared';
import { jsonSchema, tool, zodSchema, type JSONValue, type ToolSet } from 'ai';
import type { output, ZodType } from 'zod';

import type { Db } from '../db/client.js';
import type { ReplyMemory } from '../memory/replyMemory.js';
import type { ReplySources } from './sources.js';

/**
 * What a tool gets to run: the database and the conversation of the reply, the reply's abort
 * signal, the reply's sources (the web pages it has seen, and how many searches and page reads
 * it has left) and its memory card (the short refs of the facts, and the reply its writes belong
 * to).
 */
export interface ToolContext {
  db: Db;
  conversationId: string;
  signal: AbortSignal;
  sources: ReplySources;
  memory: ReplyMemory;
}

/**
 * What a tool gives back. A failure's `outage` says the service the tool relies on broke down
 * (unreachable, or an answer it could not read): its bubble then shows the failure. Without it, the
 * tool refused on its own (a limit reached, a page already read, an address not allowed): the
 * bubble shows it as done, and the model's text tells the rest. The model never sees the flag.
 */
export type ToolResult =
  { ok: true; value: JSONValue } | { ok: false; error: string; outage?: true };

/**
 * One wording of a call's bubble, French text that follows « Murphy » in the app: a verb in the
 * third person, without a subject nor a capital. The three go together: a call keeps the wording
 * it got from its start to its result.
 */
export interface ToolLabels {
  /** While the tool runs, e.g. « feuillette le web pour “crêpes” ». */
  running: string;
  /** Once done, e.g. « a feuilleté le web pour “crêpes” ». */
  done: string;
  /** When its service broke down, e.g. « n'a pas pu feuilleter le web pour “crêpes” ». */
  failed: string;
}

/** Builds one wording of the bubble for the arguments of a call. */
export type ToolWording = (args: unknown) => ToolLabels;

/**
 * One tool of the agent. `description` is for the model (English, never shown to the user); the
 * labels are French text the server builds for the app's bubbles, so the app never needs to know
 * what tools exist. The arguments come from the model: they are validated by `parameters` before
 * `execute` runs, whatever happens, and `execute` gets them as the schema outputs them.
 */
export interface ToolDefinition<Parameters extends ZodType = ZodType> {
  name: string;
  description: string;
  /** Zod schema of the arguments, parsed once from what the model sent; the model gets it as JSON Schema. */
  parameters: Parameters;
  /**
   * A `read` tool runs as soon as the model calls it; a `write` tool only after the owner approved
   * the proposed action. The memory tool is a `read` one although it writes: the owner chose to let
   * Murphy keep the card alone, every change shown under the reply and undoable.
   */
  kind: 'read' | 'write';
  /**
   * The wordings of the bubble, one at least (checked at registration) unless the tool shows no
   * bubble: each call gets one of them at random, so that Murphy does not always say the same
   * thing.
   */
  labels: readonly ToolWording[];
  /**
   * `false` for a tool whose calls show no bubble, because the app shows what they did otherwise
   * (the memory line under the reply).
   */
  bubble?: false;
  /**
   * The confirmation card, for a `write` tool. Required for one, checked at registration.
   *
   * `labels` and `proposal` only ever run on validated arguments (`execute`'s contract): they go to
   * the owner's screen as is, so a future tool must keep them free of raw model output.
   */
  proposal?(args: unknown): { title: string; detail: string };
  /**
   * A failure returns `{ ok: false }` with a short message: the model gets it and adapts. The
   * `value` must be JSON-serializable (the SDK converts it for the model), and the message must
   * stay free of the owner's data: it goes back to the model, never to a log. `outage` marks a
   * breakdown of the service (see `ToolResult`).
   */
  execute(args: output<Parameters>, context: ToolContext): Promise<ToolResult>;
}

export interface ToolRegistry {
  all(): readonly ToolDefinition[];
}

/**
 * The tools of production, in one place; names are unique (letters, digits, dash and underscore,
 * kept short: provider tools are addressed by name), each tool words its bubble, and a `write`
 * tool proposes its action.
 */
export function createToolRegistry(tools: readonly ToolDefinition[]): ToolRegistry {
  const names = new Set<string>();
  for (const definition of tools) {
    if (!toolNameSchema.safeParse(definition.name).success) {
      throw new Error(`Malformed tool name: ${definition.name}`);
    }
    if (names.has(definition.name)) throw new Error(`Duplicate tool name: ${definition.name}`);
    names.add(definition.name);
    if (definition.labels.length === 0 && definition.bubble !== false) {
      throw new Error(`Tool without any wording: ${definition.name}`);
    }
    if (definition.kind === 'write' && definition.proposal === undefined) {
      throw new Error(`Write tool without a proposal: ${definition.name}`);
    }
  }
  return { all: () => tools };
}

/**
 * Counts the calls of one reply that would run (a known `read` tool, valid arguments), every tool
 * counted, those without a bubble too: the cap also stops a loop of memory writes. `true` while the
 * call is within `MAX_TOOL_CALLS_PER_REPLY`.
 */
export function toolCallCounter(): () => boolean {
  let calls = 0;
  return () => {
    calls += 1;
    return calls <= MAX_TOOL_CALLS_PER_REPLY;
  };
}

/**
 * The SDK tools for one model call: the definitions, bound to this reply's context. The SDK only
 * gets the JSON schema, for the model: it does not validate, so the wrapper parses what the model
 * sent exactly once before `execute` (a schema that transforms is never parsed twice), and a
 * definition never runs on unvalidated input whatever the caller. Over the reply, at most
 * `MAX_TOOL_CALLS_PER_REPLY` calls run: the model gets a refusal for the others.
 */
export function toSdkTools(definitions: readonly ToolDefinition[], context: ToolContext): ToolSet {
  const tools: ToolSet = {};
  const admit = toolCallCounter();
  for (const definition of definitions) {
    if (definition.name in tools) throw new Error(`Duplicate tool name: ${definition.name}`);
    tools[definition.name] = tool({
      description: definition.description,
      inputSchema: jsonSchema(() => zodSchema(definition.parameters).jsonSchema),
      execute: (input) => runDefinition(definition, input, context, admit),
      toModelOutput: ({ output }) => ({ type: 'json', value: forModel(output) }),
    });
  }
  return tools;
}

/** The result as the model gets it: without the outage flag, which is for the bubble only. */
function forModel(result: ToolResult): JSONValue {
  if (result.ok) return result;
  return { ok: false, error: result.error };
}

const INTERRUPTED: ToolResult = Object.freeze({ ok: false, error: 'Interrupted' });
/**
 * The message may carry the owner's data: the model only learns that the tool failed. A tool that
 * throws broke down: its bubble shows the failure.
 */
const FAILED: ToolResult = Object.freeze({ ok: false, error: 'Tool failed', outage: true });
/** A refusal of the tool, not a breakdown: the call never runs, and shows no bubble. */
const OVER_LIMIT: ToolResult = Object.freeze({
  ok: false,
  error: `Tool call limit reached: ${String(MAX_TOOL_CALLS_PER_REPLY)} calls per reply. Answer with the results you have.`,
});

/**
 * Validation, the cap of the reply, then the run: whatever throws in any becomes a failure without
 * its message.
 */
async function runDefinition(
  definition: ToolDefinition,
  input: unknown,
  context: ToolContext,
  admit: () => boolean,
): Promise<ToolResult> {
  try {
    const parsed = definition.parameters.safeParse(input);
    if (!parsed.success) {
      // Short and French-free: the model reads this, not the user. The issue path is enough to
      // adapt; a rejected root has no path at all, so `input` stands in for it.
      const issue = parsed.error.issues[0];
      const path = issue !== undefined && issue.path.length > 0 ? issue.path.join('.') : 'input';
      return { ok: false, error: `Invalid arguments: ${path}` };
    }
    // The owner's confirmation is not wired yet: until it is, a write tool never runs.
    if (definition.kind === 'write') return { ok: false, error: 'Confirmation required' };
    if (!admit()) return OVER_LIMIT;
    return await runUntilAborted(definition, parsed.data, context);
  } catch {
    return FAILED;
  }
}

/** A tool that ignores the abort must not keep the reply waiting: the abort settles the call. */
async function runUntilAborted(
  definition: ToolDefinition,
  args: unknown,
  context: ToolContext,
): Promise<ToolResult> {
  if (context.signal.aborted) return INTERRUPTED;
  // Aborted once the call settles: it removes the listener from the reply's signal.
  const settled = new AbortController();
  const aborted = new Promise<ToolResult>((resolve) => {
    context.signal.addEventListener(
      'abort',
      () => {
        resolve(INTERRUPTED);
      },
      { once: true, signal: settled.signal },
    );
  });
  try {
    return await Promise.race([definition.execute(args, context), aborted]);
  } finally {
    settled.abort();
  }
}
