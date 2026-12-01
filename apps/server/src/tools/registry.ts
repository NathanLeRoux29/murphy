import { jsonSchema, tool, zodSchema, type JSONValue, type ToolSet } from 'ai';
import type { ZodType } from 'zod';

import type { Db } from '../db/client.js';

/** Provider tools are addressed by name: letters, digits, dash and underscore, kept short. */
const NAME_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

/** What a tool gets to run: the database and the reply's abort signal. */
export interface ToolContext {
  db: Db;
  signal: AbortSignal;
}

export type ToolResult = { ok: true; value: JSONValue } | { ok: false; error: string };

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

/** A call the model made, once its arguments passed the schema: what the hooks get. */
export interface ValidCall {
  /** The model's id of the call, as the SDK gives it: never shown to the owner, never stored. */
  modelCallId: string;
  definition: ToolDefinition;
  /** Parsed by the definition's schema. */
  args: unknown;
}

/**
 * What the caller follows of the calls, and how a write tool gets the owner's decision. A hook that
 * throws makes the call fail without running the tool.
 */
export interface ToolHooks {
  /**
   * Asks the owner about a write tool's call: `true` runs it. Without it, no write tool ever runs.
   * The reply's abort settles the call at once, whatever this does.
   */
  confirm?: (call: ValidCall) => Promise<boolean>;
  /** The tool is about to run: awaited before it does. */
  started?: (call: ValidCall) => void | Promise<void>;
  /** The tool ran, whatever its result; never once the reply is aborted. */
  ended?: (call: ValidCall, result: ToolResult) => void;
}

/**
 * The SDK tools for one model call: the definitions, bound to this reply's context. The SDK only
 * gets the JSON schema, for the model: it does not validate, so the wrapper parses what the model
 * sent exactly once before `execute` (a schema that transforms is never parsed twice), and a
 * definition never runs on unvalidated input whatever the caller.
 */
export function toSdkTools(
  definitions: readonly ToolDefinition[],
  context: ToolContext,
  hooks: ToolHooks = {},
): ToolSet {
  const tools: ToolSet = {};
  for (const definition of definitions) {
    if (definition.name in tools) throw new Error(`Duplicate tool name: ${definition.name}`);
    tools[definition.name] = tool({
      description: definition.description,
      inputSchema: jsonSchema(() => zodSchema(definition.parameters).jsonSchema),
      execute: (input, options) =>
        runDefinition(definition, input, context, hooks, options.toolCallId),
    });
  }
  return tools;
}

const INTERRUPTED: ToolResult = Object.freeze({ ok: false, error: 'Interrupted' });
/** The message may carry the owner's data: the model only learns that the tool failed. */
const FAILED: ToolResult = Object.freeze({ ok: false, error: 'Tool failed' });
const UNCONFIRMED: ToolResult = Object.freeze({ ok: false, error: 'Confirmation required' });
const REFUSED: ToolResult = Object.freeze({ ok: false, error: 'Refused by the user' });

/**
 * Validation, the owner's decision for a write tool, then the run: whatever throws in any of them
 * becomes a failure without its message.
 */
async function runDefinition(
  definition: ToolDefinition,
  input: unknown,
  context: ToolContext,
  hooks: ToolHooks,
  modelCallId: string,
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
    const call: ValidCall = { modelCallId, definition, args: parsed.data };
    if (definition.kind === 'write') {
      // Without a way to ask the owner (the probe, for one), a write tool never runs.
      const { confirm } = hooks;
      if (confirm === undefined) return UNCONFIRMED;
      const approved = await untilAborted(() => confirm(call), context.signal);
      if (approved === undefined) return INTERRUPTED;
      if (!approved) return REFUSED;
    }
    if (isAborted(context.signal)) return INTERRUPTED;
    await hooks.started?.(call);
    const result = await untilAborted(
      () => runTool(definition, call.args, context),
      context.signal,
    );
    if (result === undefined) return INTERRUPTED;
    hooks.ended?.(call, result);
    return result;
  } catch {
    return FAILED;
  }
}

/** The tool's run: one that throws ended all the same, as a failure without its message. */
async function runTool(
  definition: ToolDefinition,
  args: unknown,
  context: ToolContext,
): Promise<ToolResult> {
  try {
    return await definition.execute(args, context);
  } catch {
    return FAILED;
  }
}

/** Read through a call: the signal may abort while awaiting, which type narrowing ignores. */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

/**
 * What `work` resolves with, or `undefined` once the reply is aborted, before or during it: a tool
 * or a decision that ignores the abort must not keep the reply waiting.
 */
async function untilAborted<T>(
  work: () => Promise<T>,
  signal: AbortSignal,
): Promise<T | undefined> {
  if (isAborted(signal)) return undefined;
  // Aborted once the work settles: it removes the listener from the reply's signal.
  const settled = new AbortController();
  const aborted = new Promise<undefined>((resolve) => {
    signal.addEventListener(
      'abort',
      () => {
        resolve(undefined);
      },
      { once: true, signal: settled.signal },
    );
  });
  try {
    const result = await Promise.race([work(), aborted]);
    // Settled by the work in the same turn as the abort, it may win the race: the abort still wins.
    return isAborted(signal) ? undefined : result;
  } finally {
    settled.abort();
  }
}
