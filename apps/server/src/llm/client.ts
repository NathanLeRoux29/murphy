import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { APICallError, generateText, InvalidResponseDataError, streamText } from 'ai';
import type { Config } from '../config.js';
import { SYSTEM_PROMPT } from './systemPrompt.js';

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
  /** Iterates the chunks. `activity` means the model is working (reasoning) without producing text. */
  streamChat(input: { messages: ChatMessage[]; signal: AbortSignal }): AsyncIterable<LlmChunk>;
  /** Complete, non-streamed response, for the title. */
  complete(input: { instructions: string; prompt: string; signal: AbortSignal }): Promise<string>;
}

function ignore(): void {
  // The SDK's default handlers print its errors and warnings; ours print nothing.
}

/** Options shared by every call: one attempt, no telemetry, no SDK output. */
const QUIET = {
  maxRetries: 0,
  telemetry: { isEnabled: false },
  onWarning: ignore,
} as const;

function toLlmError(error: unknown, signal: AbortSignal): LlmError {
  if (error instanceof LlmError) return error;
  // An aborted call fails with the signal's reason, which can be any value.
  if (signal.aborted) return new LlmError('aborted');
  const status = APICallError.isInstance(error) ? error.statusCode : undefined;
  // A connection cut mid-response is an API error with status 200: not an HTTP error.
  if (status !== undefined && status >= 400) return new LlmError('http', status);
  return new LlmError('network');
}

export function createLlmClient(config: Config['llm']): LlmClient {
  const provider = createOpenAICompatible({
    name: 'llm',
    baseURL: config.baseUrl,
    apiKey: config.apiKey,
  });
  const model = provider(config.model);

  return {
    async *streamChat({ messages, signal }) {
      let hasText = false;
      try {
        const result = streamText({
          ...QUIET,
          model,
          instructions: SYSTEM_PROMPT,
          messages,
          abortSignal: signal,
          onError: ignore,
        });
        // The text-only stream ends normally on every failure: only the full stream reports them.
        for await (const part of result.stream) {
          if (part.type === 'text-delta') {
            // The SDK can forward an empty delta (one that only carries provider metadata).
            if (part.text !== '') {
              hasText = true;
              yield { type: 'text', text: part.text };
            }
          } else if (part.type === 'reasoning-delta') {
            yield { type: 'activity' };
          } else if (part.type === 'abort') {
            throw new LlmError('aborted');
          } else if (part.type === 'error' && !InvalidResponseDataError.isInstance(part.error)) {
            throw toLlmError(part.error, signal);
          }
          // An invalid-response part means the stream ended without a finish reason:
          // what was received stands, and the check below handles a stream without text.
        }
      } catch (error) {
        throw toLlmError(error, signal);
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
