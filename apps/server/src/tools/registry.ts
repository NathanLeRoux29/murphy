import { tool, type ToolSet } from 'ai';
import type { ZodType } from 'zod';

import type { Db } from '../db/client.js';

/** What a tool gets to run: the database and the reply's abort signal. */
export interface ToolContext {
  db: Db;
  signal: AbortSignal;
}

type ToolResult = { ok: true; value: unknown } | { ok: false; error: string };

/**
 * One tool of the agent. `description` is for the model (English, never shown to the user); the
 * labels are French text the server builds for the app's bubbles, so the app never needs to know
 * what tools exist. The arguments come from the model: they are validated by `parameters` before
 * `execute` runs, whatever happens.
 */
export interface ToolDefinition {
  name: string;
  description: string;
  /** Zod schema of the arguments; the SDK converts it for the model. */
  parameters: ZodType;
  /** A `write` tool runs only after the owner approved the proposed action. */
  kind: 'read' | 'write';
  /** French bubble text while the tool runs, e.g. « regarde la météo à Lyon ». */
  label(args: unknown): string;
  /** French bubble text once done, e.g. « a regardé la météo à Lyon ». */
  resultLabel(args: unknown): string;
  /** The confirmation card, for a `write` tool. */
  proposal?(args: unknown): { title: string; detail: string };
  /** A failure returns `{ ok: false }` with a short message: the model gets it and adapts. */
  execute(args: unknown, context: ToolContext): Promise<ToolResult>;
}

export interface ToolRegistry {
  all(): readonly ToolDefinition[];
}

/** The tools of production, in one place; names are unique. */
export function createToolRegistry(tools: readonly ToolDefinition[]): ToolRegistry {
  const names = new Set<string>();
  for (const tool of tools) {
    if (names.has(tool.name)) throw new Error(`Duplicate tool name: ${tool.name}`);
    names.add(tool.name);
  }
  return { all: () => tools };
}

/**
 * The SDK tools for one model call: the definitions, bound to this reply's context. The SDK
 * validates the model's arguments against `parameters` too; the wrapper validates again before
 * `execute`, so a definition never runs on unvalidated input whatever the caller.
 */
export function toSdkTools(definitions: readonly ToolDefinition[], context: ToolContext): ToolSet {
  const tools: ToolSet = {};
  for (const definition of definitions) {
    tools[definition.name] = tool({
      description: definition.description,
      inputSchema: definition.parameters,
      execute: (input) => runDefinition(definition, input, context),
    });
  }
  return tools;
}

async function runDefinition(
  definition: ToolDefinition,
  input: unknown,
  context: ToolContext,
): Promise<ToolResult> {
  const parsed = definition.parameters.safeParse(input);
  if (!parsed.success) {
    // Short and French-free: the model reads this, not the user. The issue is enough to adapt.
    const issue = parsed.error.issues[0];
    return { ok: false, error: `Invalid arguments: ${issue?.path.join('.') ?? 'input'}` };
  }
  return definition.execute(parsed.data, context);
}
