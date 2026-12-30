import { randomUUID } from 'node:crypto';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  listToolResultSchema,
  mailCardResultSchema,
  mealToolResultSchema,
  pantryToolResultSchema,
  recipeToolResultSchema,
  reminderToolResultSchema,
  timerToolResultSchema,
  type ListToolResult,
  type MailCardResult,
  type MealToolResult,
  type PantryToolResult,
  type RecipeToolResult,
  type ReminderToolResult,
  type TimerToolResult,
  type ToolResultState,
} from '@murphy/shared';
import {
  APICallError,
  generateText,
  InvalidResponseDataError,
  isStepCount,
  NoSuchToolError,
  streamText,
  type JSONValue,
  type TextStreamPart,
  type ToolSet,
} from 'ai';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import type { ReplyMemory } from '../memory/replyMemory.js';
import type { Timers } from '../timers.js';
import {
  toolCallCounter,
  toSdkTools,
  type ReplyActions,
  type ToolDefinition,
  type ToolLabels,
  type ToolResult,
  type ToolResultCard,
  type WordingContext,
} from '../tools/registry.js';
import type { ReplySources } from '../tools/sources.js';

export type LlmErrorKind = 'http' | 'network' | 'aborted' | 'empty';

/**
 * Deliberately poor error: no detail from the model or the SDK. SDK errors carry
 * the model URL, the request body and the model's response, so they are never
 * attached (no `cause`) and never logged.
 */
export class LlmError extends Error {
  constructor(
    public readonly kind: LlmErrorKind,
    public readonly status?: number,
  ) {
    super(`LLM ${kind}`);
    this.name = 'LlmError';
  }
}

/**
 * The `labels` of a tool failed: a wording threw, or there was none to draw. A bug of the server,
 * to be logged as such, never an LLM error. Its own error is dropped (no `cause`): it may carry the
 * arguments, the owner's data.
 */
export class ToolLabelError extends Error {
  constructor(toolName: string) {
    super(`Tool labels failed: ${toolName}`);
    this.name = 'ToolLabelError';
  }
}

/**
 * A part of a message of the owner that carries photos: a text, or a photo as its bytes, never as
 * an address (the SDK would go and fetch it).
 */
export type ChatContentPart =
  { type: 'text'; text: string } | { type: 'image'; image: Buffer; mediaType: 'image/jpeg' };

/** A message of the history: a text, or a list of parts for a message of the owner with photos. */
export type ChatMessage =
  { role: 'user'; content: string | ChatContentPart[] } | { role: 'assistant'; content: string };

/**
 * `tool-start` and `tool-result` frame one tool run, under an id of the server (a UUID, never the
 * model's), with the name of the tool: their labels are the French bubble texts the tool's
 * definition builds, in the one wording the call got. `failed` when the service the tool relies on
 * broke down.
 */
export type LlmChunk =
  | { type: 'text'; text: string }
  | { type: 'activity' }
  | { type: 'tool-start'; toolCallId: string; tool: string; label: string; detail?: string }
  | {
      type: 'tool-result';
      toolCallId: string;
      tool: string;
      label: string;
      state: ToolResultState;
      /** The line under the bubble, the same as at its start (`ToolLabels.detail`). */
      detail?: string;
      /** The structured result of a tool whose result is a card for the app, when it holds together:
       * the lists under `list`, the reminders under `reminder`, the timers under `timer`, the
       * mails Murphy shows under `mail`, the notebook of recipes under `recipe`, the week of meals
       * under `meal`, the stock under `pantry`. */
      list?: ListToolResult;
      reminder?: ReminderToolResult;
      timer?: TimerToolResult;
      mail?: MailCardResult;
      recipe?: RecipeToolResult;
      meal?: MealToolResult;
      pantry?: PantryToolResult;
    };

/** The tools the model may call during one reply, and what they run against. */
interface ChatTools {
  definitions: readonly ToolDefinition[];
  db: Db;
  /** The conversation the reply belongs to. */
  conversationId: string;
  /** The reply's own: every call of the reply numbers its pages there, and shares its budget. */
  sources: ReplySources;
  /** The reply's own: the refs of the card's facts, and the reply the memory writes belong to. */
  memory: ReplyMemory;
  /** The reply's own: the reply a write tool's proposal belongs to, and how the app hears of it. */
  actions: ReplyActions;
  /** The reply's own: the timers of the deadline of a proposal; the global ones by default. */
  timers?: Timers;
  /**
   * Tools held back (#524): each group is left out of the requests until one of its `after`
   * tools has been called in this reply, then offered from the next round on, the system message
   * becoming `instructions` of the tools offered then. None by default: every tool from the start.
   */
  held?: HeldTools;
}

/** Tools offered only once a reading of the reply calls for them (`ChatTools.held`). */
interface HeldTools {
  groups: readonly { tools: readonly string[]; after: readonly string[] }[];
  instructions: (offered: ReadonlySet<string>) => string;
}

/**
 * How many rounds of tool calls one reply may make. The request after the last round declares no
 * tool, so the model has to answer with what it has.
 */
export const MAX_TOOL_ROUNDS = 8;

export interface LlmClient {
  /**
   * Iterates the chunks. `activity` means the model is working (reasoning) without producing text.
   * The instructions are the system message of this call, the same in every round: the personality
   * at the time of the reply, then the fixed rules of the tools offered. With `tools`, the model may call them: each call is run, and its result sent back to the model
   * in a new request, for at most `MAX_TOOL_ROUNDS` rounds.
   */
  streamChat(input: {
    instructions: string;
    messages: ChatMessage[];
    signal: AbortSignal;
    tools?: ChatTools;
    /** Added to every request of the reply, as for `complete` (`NO_THINKING`). */
    extraBody?: Record<string, JSONValue> | undefined;
  }): AsyncIterable<LlmChunk>;
  /**
   * Complete, non-streamed response, for the title. `extraBody` adds its fields to the request
   * body as they are, for an option of the model's server that the SDK does not know (`pnpm
   * smoke` tries those that turn the reasoning off).
   */
  complete(input: {
    instructions: string;
    prompt: string;
    signal: AbortSignal;
    extraBody?: Record<string, JSONValue>;
  }): Promise<string>;
}

function ignore(): void {
  // The SDK's default handlers print its errors and warnings; ours print nothing.
}

/** Options shared by every call: one attempt, no telemetry, no SDK output. */
export const QUIET = Object.freeze({
  maxRetries: 0,
  telemetry: Object.freeze({ isEnabled: false }),
  onWarning: ignore,
} as const);

export function toLlmError(error: unknown, signal: AbortSignal): LlmError {
  if (error instanceof LlmError) return error;
  // An aborted call fails with the signal's reason, which can be any value.
  if (signal.aborted) return new LlmError('aborted');
  const status = APICallError.isInstance(error) ? error.statusCode : undefined;
  // A connection cut mid-response is an API error with status 200: not an HTTP error.
  if (status !== undefined && status >= 400) return new LlmError('http', status);
  return new LlmError('network');
}

/**
 * A redirect is never followed: the conversation and the API key must not be
 * re-sent to another address than the configured one.
 */
const fetchWithoutRedirect: typeof fetch = (input, init) =>
  fetch(input, { ...init, redirect: 'error' });

/** The provider's name: its key in `providerOptions` passes extra fields into the request body. */
const PROVIDER_NAME = 'llm';

/**
 * The request field that turns the reasoning of the model off (#523), as vLLM and SGLang read it
 * for the chat template of GLM and Qwen3 (`pnpm smoke --no-thinking=chat_template_kwargs`): for
 * the replies said aloud, where a silent reasoning only delays the voice, and for the small calls
 * (titles, greetings, the sorting of the mails).
 */
export const NO_THINKING: Record<string, JSONValue> = Object.freeze({
  chat_template_kwargs: Object.freeze({ enable_thinking: false }),
});

/** The provider options that carry `extraBody` into the request body, if any. */
function bodyOptions(extraBody: Record<string, JSONValue> | undefined) {
  return extraBody === undefined ? {} : { providerOptions: { [PROVIDER_NAME]: extraBody } };
}

export function createChatModel(config: Config['llm']) {
  const provider = createOpenAICompatible({
    name: PROVIDER_NAME,
    baseURL: config.baseUrl,
    apiKey: config.apiKey,
    fetch: fetchWithoutRedirect,
  });
  return provider(config.model);
}

interface LlmClientOptions {
  /**
   * Draws the wording of each tool call's bubble, in [0, 1): `Math.random` by default. The tests
   * give their own, to know the wording.
   */
  random?: () => number;
}

export function createLlmClient(config: Config['llm'], options: LlmClientOptions = {}): LlmClient {
  const model = createChatModel(config);
  const random = options.random ?? (() => Math.random());

  return {
    async *streamChat({ instructions, messages, signal, tools, extraBody }) {
      // A consumer that stops iterating (break, throw) does not make the SDK cancel
      // the request: this controller does, whatever way the iteration ends.
      const upstream = new AbortController();
      const abortSignal = AbortSignal.any([signal, upstream.signal]);
      // No bubble without tools: no call can be accepted then.
      const bubbles = tools === undefined ? undefined : toolBubbles(tools, random);
      // Built before the call: a malformed tool list is a bug of the server, not an LLM error.
      const loop = tools === undefined ? {} : toolLoop(tools, abortSignal);
      let hasText = false;
      try {
        const result = streamText({
          ...QUIET,
          model,
          instructions,
          messages,
          abortSignal,
          onError: ignore,
          ...bodyOptions(extraBody),
          ...loop,
        });
        // The text-only stream ends normally on every failure: only the full stream reports them.
        for await (const part of result.stream) {
          if (part.type === 'tool-call') {
            const chunk = bubbles?.start(part);
            if (chunk !== undefined) yield chunk;
          } else if (part.type === 'tool-result' || part.type === 'tool-error') {
            // Either one ends the call: `end` closes its bubble, if it had one.
            const chunk = bubbles?.end(part);
            if (chunk !== undefined) yield chunk;
          } else if (part.type === 'text-delta') {
            // This provider drops empty deltas, but the SDK core forwards one that
            // carries only provider metadata: it must not reach the consumer.
            if (part.text !== '') {
              // Whitespace is passed on, but only visible text makes a reply.
              hasText ||= /\S/.test(part.text);
              yield { type: 'text', text: part.text };
            }
          } else if (part.type === 'reasoning-delta') {
            yield { type: 'activity' };
          } else if (part.type === 'abort') {
            throw new LlmError('aborted');
          } else if (part.type === 'error' && !InvalidResponseDataError.isInstance(part.error)) {
            throw toLlmError(part.error, signal);
          }
          // An invalid-response error part has a single known source: the provider's
          // streaming path emits it when the stream ends without a finish reason. What
          // was received stands, and the check below handles a stream without text.
          // Re-verify that it is still the only source when upgrading the SDK.
        }
      } catch (error) {
        if (error instanceof ToolLabelError) throw error;
        // The caller's signal only: the internal abort is never reported as `aborted`.
        throw toLlmError(error, signal);
      } finally {
        upstream.abort();
      }
      if (!hasText) throw new LlmError('empty');
    },

    async complete({ instructions, prompt, signal, extraBody }) {
      try {
        const result = await generateText({
          ...QUIET,
          model,
          instructions,
          prompt,
          abortSignal: signal,
          ...bodyOptions(extraBody),
        });
        return result.text;
      } catch (error) {
        throw toLlmError(error, signal);
      }
    },
  };
}

type StreamPart<T extends TextStreamPart<ToolSet>['type']> = Extract<
  TextStreamPart<ToolSet>,
  { type: T }
>;

interface ToolRun {
  /** The server's id of the call, a UUID: the model's own id never leaves this client. */
  toolCallId: string;
  /** The tool's name. */
  tool: string;
  /** The wording the call got: the same from its start to its result. */
  labels: ToolLabels;
  /** The kind of structured card the success `value` of the tool carries, when it carries one. */
  resultCard: ToolResultCard | undefined;
}

/**
 * The bubbles of one reply: a `tool-start` when a call is accepted, a `tool-result` once it ran.
 * The start comes when the model's response announces the call, not when it runs: the SDK runs
 * the calls once that response ends, one at a time, so two calls of one round give start, start,
 * result, result. An abort can leave starts without a result: whoever shows the bubbles closes
 * them as cancelled (task 7).
 *
 * Only a call that runs gets them: never one the model got wrong (an unknown tool, arguments the
 * schema rejects), nor a write tool, which proposes its action instead of running (its card
 * replaces the bubble), nor a call beyond `MAX_TOOL_CALLS_PER_REPLY`, refused
 * too, nor a call of a tool without bubble (`bubble: false`). The calls are counted here as
 * `toSdkTools` counts them, in the same order: those without bubble too.
 */
function toolBubbles(tools: ChatTools, random: () => number) {
  const byName = new Map(tools.definitions.map((definition) => [definition.name, definition]));
  // The model's call id → the run.
  const runs = new Map<string, ToolRun>();
  const admit = toolCallCounter();
  return {
    start(part: StreamPart<'tool-call'>): LlmChunk | undefined {
      const definition = byName.get(part.toolName);
      if (part.invalid === true || definition?.kind !== 'read') return undefined;
      const parsed = validate(definition, part.input);
      if (parsed === undefined || !admit() || definition.bubble === false) return undefined;
      // Built on the validated arguments only, as `execute` gets them.
      const { db, conversationId, sources } = tools;
      const labels = pickLabels(definition, parsed.args, random, { db, conversationId, sources });
      const run: ToolRun = {
        toolCallId: randomUUID(),
        tool: definition.name,
        labels,
        resultCard: definition.resultCard,
      };
      runs.set(part.toolCallId, run);
      const { toolCallId, tool } = run;
      return {
        type: 'tool-start',
        toolCallId,
        tool,
        label: labels.running,
        ...(labels.detail === undefined ? {} : { detail: labels.detail }),
      };
    },
    end(part: StreamPart<'tool-result' | 'tool-error'>): LlmChunk | undefined {
      const run = runs.get(part.toolCallId);
      if (run === undefined) return undefined;
      // Only a breakdown of the service fails the bubble of a plain tool: a refusal of the tool
      // is done, the reply's text tells it. A tool whose result is a card fails on a refusal
      // too: the card would have told the owner what was done, so its absence is a failure —
      // « n'a pas pu ajouter des éléments… », not « a ajouté… » without a card. Defensive:
      // `toSdkTools` turns every failure, a throwing schema included, into a result, so an error
      // part for a call that ran would be a failure of the SDK itself.
      const result: ToolResult | undefined =
        part.type === 'tool-result' ? (part.output as ToolResult) : undefined;
      // A refusal because all it asked already stood is no failure, when the wording says it
      // (« n'a rien ajouté, tout était déjà sur… », #538).
      const unchanged =
        result?.ok === false && result.unchanged === true ? run.labels.unchanged : undefined;
      const failed =
        part.type === 'tool-error' ||
        isOutage(result) ||
        (run.resultCard !== undefined && result?.ok !== true && unchanged === undefined);
      const state: ToolResultState = failed ? 'failed' : 'done';
      const { toolCallId, tool } = run;
      const card = part.type === 'tool-result' ? cardOf(run, part.output) : undefined;
      const base = {
        type: 'tool-result' as const,
        toolCallId,
        tool,
        label: failed ? run.labels.failed : (unchanged ?? run.labels.done),
        state,
        ...(run.labels.detail === undefined ? {} : { detail: run.labels.detail }),
      };
      return card === undefined ? base : { ...base, ...card };
    },
  };
}

/**
 * The structured result a success `value` carries, for the app's card, of a tool that says its
 * result is one: taken only when it holds together, so that a faulty value keeps the bubble whole.
 * The `untrusted…` keys the model reads are the card's plain ones: the marking is for the model,
 * the app shows the same data under `name` and `text`, like the routes do. The kind of the card
 * (`resultCard`) says which schema reads it.
 */
function cardOf(run: ToolRun, output: unknown): ToolCard | undefined {
  if (run.resultCard === undefined) return undefined;
  const result = output as ToolResult | undefined;
  if (!result?.ok) return undefined;
  const value = withoutUntrustedKeys(result.value);
  const kind = run.resultCard;
  switch (kind) {
    case 'list': {
      const parsed = listToolResultSchema.safeParse(value);
      return parsed.success ? { list: parsed.data } : undefined;
    }
    case 'reminder': {
      const parsed = reminderToolResultSchema.safeParse(value);
      return parsed.success ? { reminder: parsed.data } : undefined;
    }
    case 'timer': {
      const parsed = timerToolResultSchema.safeParse(value);
      return parsed.success ? { timer: parsed.data } : undefined;
    }
    case 'mail': {
      const parsed = mailCardResultSchema.safeParse(value);
      return parsed.success ? { mail: parsed.data } : undefined;
    }
    case 'recipe': {
      const parsed = recipeToolResultSchema.safeParse(value);
      return parsed.success ? { recipe: parsed.data } : undefined;
    }
    case 'meal': {
      const parsed = mealToolResultSchema.safeParse(value);
      return parsed.success ? { meal: parsed.data } : undefined;
    }
    case 'pantry': {
      const parsed = pantryToolResultSchema.safeParse(value);
      return parsed.success ? { pantry: parsed.data } : undefined;
    }
    default: {
      // Every kind has its case: a new one breaks the build here. A kind the types forbid (a
      // faulty registry) rides no card.
      kind satisfies never;
      return undefined;
    }
  }
}

/** A card, under the key the app reads it by. */
type ToolCard =
  | { list: ListToolResult }
  | { reminder: ReminderToolResult }
  | { timer: TimerToolResult }
  | { mail: MailCardResult }
  | { recipe: RecipeToolResult }
  | { meal: MealToolResult }
  | { pantry: PantryToolResult };

/** The value with every `untrusted…` key renamed to the plain one the app reads (`untrustedName` → `name`). */
function withoutUntrustedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutUntrustedKeys);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key.startsWith('untrusted')
          ? key.slice('untrusted'.length).replace(/^./, (first) => first.toLowerCase())
          : key,
        withoutUntrustedKeys(item),
      ]),
    );
  }
  return value;
}

function isOutage(result: ToolResult | undefined): boolean {
  return result !== undefined && !result.ok && result.outage === true;
}

/** One of the tool's wordings, drawn at random, built for these arguments: only that one is. */
function pickLabels(
  definition: ToolDefinition,
  args: unknown,
  random: () => number,
  context: WordingContext,
): ToolLabels {
  const { labels } = definition;
  // A draw out of [0, 1) still lands on a wording.
  const index = Math.min(Math.max(Math.floor(random() * labels.length), 0), labels.length - 1);
  // None only for a tool the registry would refuse.
  const wording = labels[index];
  if (wording === undefined) throw new ToolLabelError(definition.name);
  try {
    return wording(args, context);
  } catch {
    throw new ToolLabelError(definition.name);
  }
}

/**
 * The arguments, parsed from what the model sent, as `toSdkTools` does before running the tool;
 * `undefined` when the tool will not run on them (rejected, or a schema that throws).
 */
function validate(definition: ToolDefinition, input: unknown): { args: unknown } | undefined {
  try {
    const parsed = definition.parameters.safeParse(input);
    return parsed.success ? { args: parsed.data } : undefined;
  } catch {
    return undefined;
  }
}

/** The options that turn one model call into a loop over the tools. */
function toolLoop(tools: ChatTools, signal: AbortSignal) {
  const sdkTools: ToolSet = toSdkTools(tools.definitions, {
    db: tools.db,
    conversationId: tools.conversationId,
    signal,
    sources: tools.sources,
    memory: tools.memory,
    actions: tools.actions,
    ...(tools.timers === undefined ? {} : { timers: tools.timers }),
  });
  return {
    tools: sdkTools,
    // One call at a time, in the order the model made them.
    toolCallConcurrency: 1,
    stopWhen: isStepCount(MAX_TOOL_ROUNDS + 1),
    // The last request declares no tool: the model answers with the results it has.
    prepareStep: ({ stepNumber, steps }: { stepNumber: number; steps: readonly CalledStep[] }) =>
      stepNumber >= MAX_TOOL_ROUNDS
        ? { activeTools: [] }
        : heldStep(tools.definitions, tools.held, steps),
    // A held tool called before its reading (a name guessed, an earlier reply remembered): the
    // model gets a result that tells it to read first, and the reply goes on.
    repairToolCall: ({ toolCall, error }: { toolCall: { toolName: string }; error: unknown }) => {
      const group = tools.held?.groups.find((known) => known.tools.includes(toolCall.toolName));
      if (group === undefined || !NoSuchToolError.isInstance(error)) return Promise.resolve(null);
      throw new Error(heldRefusal(group.after));
    },
  };
}

/** What the model gets for a held tool it calls before one of `after` (`ChatTools.held`). */
function heldRefusal(after: readonly string[]): string {
  return `Cet outil n'est disponible qu'après ${after.join(' ou ')} : appelle-le d'abord, puis réessaie.`;
}

/** What `heldStep` reads of a round done: the tools its response called. */
interface CalledStep {
  toolCalls: readonly { toolName: string }[];
}

/**
 * The tools of the next round, and its instructions once a held group is open (`ChatTools.held`):
 * nothing to change without held tools. An override of the instructions carries forward.
 */
function heldStep(
  definitions: readonly ToolDefinition[],
  held: HeldTools | undefined,
  steps: readonly CalledStep[],
): { activeTools: string[]; instructions?: string } | undefined {
  if (held === undefined) return undefined;
  const called = new Set(
    steps.flatMap(({ toolCalls }) => toolCalls.map(({ toolName }) => toolName)),
  );
  const open = held.groups.filter(({ after }) => after.some((name) => called.has(name)));
  const hidden = new Set(
    held.groups.filter((group) => !open.includes(group)).flatMap(({ tools }) => tools),
  );
  const activeTools = definitions.map(({ name }) => name).filter((name) => !hidden.has(name));
  if (open.length === 0) return { activeTools };
  return { activeTools, instructions: held.instructions(new Set(activeTools)) };
}
