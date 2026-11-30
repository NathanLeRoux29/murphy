import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { APICallError, generateText, InvalidResponseDataError, streamText } from 'ai';
import type { Config } from '../config.js';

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

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export type LlmChunk = { type: 'text'; text: string } | { type: 'activity' };

export interface LlmClient {
  /**
   * Iterates the chunks. `activity` means the model is working (reasoning) without producing text.
   * The instructions are the system message of this call: the personality at the time of the reply.
   */
  streamChat(input: {
    instructions: string;
    messages: ChatMessage[];
    signal: AbortSignal;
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
    async *streamChat({ instructions, messages, signal }) {
      // A consumer that stops iterating (break, throw) does not make the SDK cancel
      // the request: this controller does, whatever way the iteration ends.
      const upstream = new AbortController();
      let hasText = false;
      try {
        const result = streamText({
          ...QUIET,
          model,
          instructions,
          messages,
          abortSignal: AbortSignal.any([signal, upstream.signal]),
          onError: ignore,
        });
        // The text-only stream ends normally on every failure: only the full stream reports them.
        for await (const part of result.stream) {
          if (part.type === 'text-delta') {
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
        // The caller's signal only: the internal abort is never reported as `aborted`.
        throw toLlmError(error, signal);
      } finally {
        upstream.abort();
      }
      if (!hasText) throw new LlmError('empty');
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
