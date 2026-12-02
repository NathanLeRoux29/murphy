import { jsonSchema, tool, zodSchema, type JSONValue, type ToolSet } from 'ai';
import type { ZodType } from 'zod';

import type { Db } from '../db/client.js';
import type { ReplySources } from './sources.js';

/** Provider tools are addressed by name: letters, digits, dash and underscore, kept short. */
const NAME_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * What a tool gets to run: the database and the conversation of the reply, the reply's abort
 * signal, and the reply's sources (the web pages it has seen, and how many searches and page reads
 * it has left).
 */
export interface ToolContext {
  db: Db;
  conversationId: string;
  signal: AbortSignal;
  sources: ReplySources;
}

type ToolResult = { ok: true; value: JSONValue } | { ok: false; error: string };

/**
 * One tool of the agent. `description` is for the model (English, never shown to the user); the
 * labels are French text the server builds for the app's bubbles, so the app never needs to know
 * what tools exist. The arguments come from the model: they are validated by `parameters` before
 * `execute` runs, whatever happens.
 */
export interface ToolDefinition {
  name: string;
  description: string;
  /** Zod schema of the arguments, parsed once from what the model sent; the model gets it as JSON Schema. */
  parameters: ZodType;
  /** A `write` tool runs only after the owner approved the proposed action. */
  kind: 'read' | 'write';
  /** French bubble text while the tool runs, e.g. « regarde la météo à Villebidon ». */
  label(args: unknown): string;
  /** French bubble text once done, e.g. « a regardé la météo à Villebidon ». */
  resultLabel(args: unknown): string;
  /**
   * The confirmation card, for a `write` tool. Required for one, checked at registration.
   *
   * All three builders only ever run on validated arguments (`execute`'s contract): they go
   * to the owner's screen as is, so a future tool must keep them free of raw model output.
   */
  proposal?(args: unknown): { title: string; detail: string };
  /**
   * A failure returns `{ ok: false }` with a short message: the model gets it and adapts. The
   * `value` must be JSON-serializable (the SDK converts it for the model), and the message must
   * stay free of the owner's data: it goes back to the model, never to a log.
   */
  execute(args: unknown, context: ToolContext): Promise<ToolResult>;
}

export interface ToolRegistry {
  all(): readonly ToolDefinition[];
}

/** The tools of production, in one place; names are unique, and a `write` tool proposes its action. */
export function createToolRegistry(tools: readonly ToolDefinition[]): ToolRegistry {
  const names = new Set<string>();
  for (const definition of tools) {
    if (!NAME_PATTERN.test(definition.name)) {
      throw new Error(`Malformed tool name: ${definition.name}`);
    }
    if (names.has(definition.name)) throw new Error(`Duplicate tool name: ${definition.name}`);
    names.add(definition.name);
    if (definition.kind === 'write' && definition.proposal === undefined) {
      throw new Error(`Write tool without a proposal: ${definition.name}`);
    }
  }
  return { all: () => tools };
}

/**
 * The SDK tools for one model call: the definitions, bound to this reply's context. The SDK only
 * gets the JSON schema, for the model: it does not validate, so the wrapper parses what the model
 * sent exactly once before `execute` (a schema that transforms is never parsed twice), and a
 * definition never runs on unvalidated input whatever the caller.
 */
export function toSdkTools(definitions: readonly ToolDefinition[], context: ToolContext): ToolSet {
  const tools: ToolSet = {};
  for (const definition of definitions) {
    if (definition.name in tools) throw new Error(`Duplicate tool name: ${definition.name}`);
    tools[definition.name] = tool({
      description: definition.description,
      inputSchema: jsonSchema(() => zodSchema(definition.parameters).jsonSchema),
      execute: (input) => runDefinition(definition, input, context),
    });
  }
  return tools;
}

const INTERRUPTED: ToolResult = Object.freeze({ ok: false, error: 'Interrupted' });
/** The message may carry the owner's data: the model only learns that the tool failed. */
const FAILED: ToolResult = Object.freeze({ ok: false, error: 'Tool failed' });

/** Validation, then the run: whatever throws in either becomes a failure without its message. */
async function runDefinition(
  definition: ToolDefinition,
  input: unknown,
  context: ToolContext,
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
