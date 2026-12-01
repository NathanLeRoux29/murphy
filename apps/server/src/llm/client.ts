import { randomUUID } from 'node:crypto';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  APICallError,
  generateText,
  InvalidResponseDataError,
  isStepCount,
  streamText,
  type ToolSet,
} from 'ai';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import {
  toSdkTools,
  type ToolDefinition,
  type ToolHooks,
  type ToolResult,
  type ValidCall,
} from '../tools/registry.js';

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
 * A label builder of a tool threw: a bug of the server, to be logged as such, never an LLM error.
 * Its own error is dropped (no `cause`): it may carry the arguments, the owner's data.
 */
type ToolLabelBuilder = 'label' | 'resultLabel' | 'proposal';

export class ToolLabelError extends Error {
  constructor(builder: ToolLabelBuilder, toolName: string) {
    super(`Tool ${builder} failed: ${toolName}`);
    this.name = 'ToolLabelError';
  }
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** The action a write tool proposes, under an id of the server: the French card its definition builds. */
export interface ProposedAction {
  actionId: string;
  title: string;
  detail: string;
}

/**
 * `tool-start` and `tool-result` frame one tool run, under an id of the server (a UUID, never the
 * model's): their labels are the French bubble texts the tool's definition builds. A write tool's
 * call is first proposed (`action-proposed`), then decided (`action-decided`): it runs, with its
 * bubbles, only once approved.
 */
export type LlmChunk =
  | { type: 'text'; text: string }
  | { type: 'activity' }
  | { type: 'tool-start'; toolCallId: string; label: string }
  | { type: 'tool-result'; toolCallId: string; label: string; ok: boolean }
  | ({ type: 'action-proposed' } & ProposedAction)
  | { type: 'action-decided'; actionId: string; approved: boolean };

/** The tools the model may call during one reply, and what they run against. */
interface ChatTools {
  definitions: readonly ToolDefinition[];
  db: Db;
  /**
   * Asks the owner about a write tool's action: resolves `true` to run it. It should settle once
   * `signal` aborts; the reply never waits for it then anyway. Without it, no write tool ever runs.
   */
  confirm?: (action: ProposedAction, signal: AbortSignal) => Promise<boolean>;
}

/**
 * How many rounds of tool calls one reply may make. The request after the last round declares no
 * tool, so the model has to answer with what it has.
 */
export const MAX_TOOL_ROUNDS = 8;

export interface LlmClient {
  /**
   * Iterates the chunks. `activity` means the model is working (reasoning) without producing text.
   * The instructions are the system message of this call: the personality at the time of the reply.
   * With `tools`, the model may call them: each call is run, and its result sent back to the model
   * in a new request, for at most `MAX_TOOL_ROUNDS` rounds.
   */
  streamChat(input: {
    instructions: string;
    messages: ChatMessage[];
    signal: AbortSignal;
    tools?: ChatTools;
  }): AsyncIterable<LlmChunk>;
  /** Complete, non-streamed response, for the title. */
  complete(input: { instructions: string; prompt: string; signal: AbortSignal }): Promise<string>;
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

export function createChatModel(config: Config['llm']) {
  const provider = createOpenAICompatible({
    name: 'llm',
    baseURL: config.baseUrl,
    apiKey: config.apiKey,
    fetch: fetchWithoutRedirect,
  });
  return provider(config.model);
}

export function createLlmClient(config: Config['llm']): LlmClient {
  const model = createChatModel(config);

  return {
    async *streamChat({ instructions, messages, signal, tools }) {
      // A consumer that stops iterating (break, throw) does not make the SDK cancel
      // the request: this controller does, whatever way the iteration ends.
      const upstream = new AbortController();
      const abortSignal = AbortSignal.any([signal, upstream.signal]);
      // What the consumer gets: the model's parts, and the tools' chunks as they run.
      const queue = new ChunkQueue();
      const announced = new AnnouncedCalls();
      const fail = (error: unknown): void => {
        queue.fail(error);
        // At once: no further request may leave once the reply has failed.
        upstream.abort();
      };
      const onAbort = (): void => {
        queue.fail(new LlmError('aborted'));
        announced.release();
      };
      // Built before the call: a malformed tool list is a bug of the server, not an LLM error.
      const loop =
        tools === undefined
          ? {}
          : toolLoop(tools, abortSignal, toolEvents(tools, abortSignal, queue, announced, fail));
      abortSignal.addEventListener('abort', onAbort, { once: true });
      // An object: the stream's reader sets it, which a plain variable would hide from the checks.
      const received = { text: false };
      try {
        const result = streamText({
          ...QUIET,
          model,
          instructions,
          messages,
          abortSignal,
          onError: ignore,
          ...loop,
        });
        void (async () => {
          try {
            // The text-only stream ends normally on every failure: only the full stream reports them.
            for await (const part of result.stream) {
              if (part.type === 'tool-call') {
                // Its run, if any, comes once the model's response ended: its chunks wait for this.
                announced.reached(part.toolCallId);
              } else if (part.type === 'text-delta') {
                // This provider drops empty deltas, but the SDK core forwards one that
                // carries only provider metadata: it must not reach the consumer.
                if (part.text !== '') {
                  // Whitespace is passed on, but only visible text makes a reply.
                  received.text ||= /\S/.test(part.text);
                  queue.push({ type: 'text', text: part.text });
                }
              } else if (part.type === 'reasoning-delta') {
                queue.push({ type: 'activity' });
              } else if (part.type === 'abort') {
                throw new LlmError('aborted');
              } else if (
                part.type === 'error' &&
                !InvalidResponseDataError.isInstance(part.error)
              ) {
                throw toLlmError(part.error, signal);
              }
              // An invalid-response error part has a single known source: the provider's
              // streaming path emits it when the stream ends without a finish reason. What
              // was received stands, and the check below handles a stream without text.
              // Re-verify that it is still the only source when upgrading the SDK.
            }
            queue.end();
          } catch (error) {
            queue.fail(error);
          } finally {
            announced.release();
          }
        })();
        yield* queue;
      } catch (error) {
        if (error instanceof ToolLabelError) throw error;
        // The caller's signal only: the internal abort is never reported as `aborted`.
        throw toLlmError(error, signal);
      } finally {
        abortSignal.removeEventListener('abort', onAbort);
        upstream.abort();
      }
      if (!received.text) throw new LlmError('empty');
    },

    async complete({ instructions, prompt, signal }) {
      try {
        const result = await generateText({
          ...QUIET,
          model,
          instructions,
          prompt,
          abortSignal: signal,
        });
        return result.text;
      } catch (error) {
        throw toLlmError(error, signal);
      }
    },
  };
}

/**
 * The chunks of one reply, in the order the consumer gets them: the model's parts, and the tools'
 * chunks pushed as the calls run. Ends after its last chunk, or fails once they are all out.
 */
class ChunkQueue implements AsyncIterable<LlmChunk> {
  readonly #chunks: LlmChunk[] = [];
  #end: { error?: unknown } | undefined;
  #wake: (() => void) | undefined;

  push(chunk: LlmChunk): void {
    if (this.#end !== undefined) return;
    this.#chunks.push(chunk);
    this.#wakeUp();
  }

  end(): void {
    this.#end ??= {};
    this.#wakeUp();
  }

  /** The first end stands: a failure after it, or after another failure, changes nothing. */
  fail(error: unknown): void {
    this.#end ??= { error };
    this.#wakeUp();
  }

  #wakeUp(): void {
    this.#wake?.();
    this.#wake = undefined;
  }

  async *[Symbol.asyncIterator](): AsyncIterator<LlmChunk> {
    for (;;) {
      const chunk = this.#chunks.shift();
      if (chunk !== undefined) {
        yield chunk;
      } else if (this.#end !== undefined) {
        if ('error' in this.#end) throw this.#end.error;
        return;
      } else {
        await new Promise<void>((resolve) => {
          this.#wake = resolve;
        });
      }
    }
  }
}

/**
 * The calls the model's stream has announced, by the model's id. The SDK runs a call once the
 * model's response ended, while the parts before it may still be on their way to the consumer: a
 * call's chunks wait until its announcement went through, so they always follow the text before it.
 */
class AnnouncedCalls {
  readonly #waiting = new Map<string, () => void>();
  readonly #reached = new Set<string>();
  #released = false;

  reached(modelCallId: string): void {
    this.#reached.add(modelCallId);
    this.#waiting.get(modelCallId)?.();
    this.#waiting.delete(modelCallId);
  }

  /** The stream is over: nothing waits any more (the call's own checks then stop it). */
  release(): void {
    this.#released = true;
    for (const resolve of this.#waiting.values()) resolve();
    this.#waiting.clear();
  }

  wait(modelCallId: string): Promise<void> {
    if (this.#released || this.#reached.has(modelCallId)) return Promise.resolve();
    return new Promise((resolve) => {
      this.#waiting.set(modelCallId, resolve);
    });
  }
}

/**
 * The tools' chunks, from inside their runs: a `tool-start` when a tool starts running, its
 * `tool-result` once it ran, so two calls of one round give start, result, start, result. A write
 * tool's call is first proposed and decided; refused, it never runs and shows no bubble.
 *
 * Only a call whose arguments the schema accepts gets them: never one the model got wrong (an
 * unknown tool, rejected arguments), nor one the abort of the reply stops before it runs. An abort
 * can leave a start without its result, or a proposal without its decision: whoever shows them
 * closes them as cancelled.
 *
 * A label builder that throws is a bug of the server: the reply fails with a `ToolLabelError`.
 */
function toolEvents(
  tools: ChatTools,
  signal: AbortSignal,
  queue: ChunkQueue,
  announced: AnnouncedCalls,
  fail: (error: unknown) => void,
): ToolHooks {
  // The model's id of a call → the server's id of its bubble.
  const bubbles = new Map<string, string>();
  const guarded = <T>(call: ValidCall, builder: ToolLabelBuilder, build: () => T): T => {
    try {
      return build();
    } catch {
      const error = new ToolLabelError(builder, call.definition.name);
      fail(error);
      throw error;
    }
  };
  const { confirm } = tools;
  return {
    started: async (call) => {
      await announced.wait(call.modelCallId);
      signal.throwIfAborted();
      const toolCallId = randomUUID();
      const label = guarded(call, 'label', () => call.definition.label(call.args));
      bubbles.set(call.modelCallId, toolCallId);
      queue.push({ type: 'tool-start', toolCallId, label });
    },
    ended: (call, result: ToolResult) => {
      const toolCallId = bubbles.get(call.modelCallId);
      if (toolCallId === undefined) return;
      const label = guarded(call, 'resultLabel', () => call.definition.resultLabel(call.args));
      queue.push({ type: 'tool-result', toolCallId, label, ok: result.ok });
    },
    ...(confirm === undefined
      ? {}
      : {
          confirm: async (call) => {
            await announced.wait(call.modelCallId);
            signal.throwIfAborted();
            const { title, detail } = guarded(call, 'proposal', () => {
              // Checked at registration: a write tool without one is a bug of the server.
              if (call.definition.proposal === undefined) throw new Error('No proposal');
              return call.definition.proposal(call.args);
            });
            const action: ProposedAction = { actionId: randomUUID(), title, detail };
            queue.push({ type: 'action-proposed', ...action });
            const approved = await confirm(action, signal);
            // Once aborted, the end of the reply closes the card: no decision goes out.
            if (!signal.aborted) {
              queue.push({ type: 'action-decided', actionId: action.actionId, approved });
            }
            return approved;
          },
        }),
  };
}

/** The options that turn one model call into a loop over the tools. */
function toolLoop(tools: ChatTools, signal: AbortSignal, hooks: ToolHooks) {
  const sdkTools: ToolSet = toSdkTools(tools.definitions, { db: tools.db, signal }, hooks);
  return {
    tools: sdkTools,
    // One call at a time, in the order the model made them.
    toolCallConcurrency: 1,
    stopWhen: isStepCount(MAX_TOOL_ROUNDS + 1),
    // The last request declares no tool: the model answers with the results it has.
    prepareStep: ({ stepNumber }: { stepNumber: number }) =>
      stepNumber >= MAX_TOOL_ROUNDS ? { activeTools: [] } : undefined,
  };
}
