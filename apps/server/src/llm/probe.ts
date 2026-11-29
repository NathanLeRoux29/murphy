import { APICallError, generateText, tool } from 'ai';
import { z } from 'zod';
import type { Config } from '../config.js';
import { createChatModel, createLlmClient, LlmError, QUIET, type LlmErrorKind } from './client.js';

type LlmConfig = Config['llm'];

export interface StreamingProbe {
  ok: boolean;
  firstTokenMs?: number;
  totalMs?: number;
  chars?: number;
  error?: LlmErrorKind;
}

export interface ToolCallingProbe {
  supported: boolean;
  detail: string;
}

export interface ConsecutiveUsersProbe {
  ok: boolean;
  error?: LlmErrorKind;
  status?: number;
}

export interface SmokeResults {
  streaming: StreamingProbe;
  toolCalling: ToolCallingProbe;
  consecutiveUsers: ConsecutiveUsersProbe;
}

const TOOL_NAME = 'get_time';

function errorKind(error: unknown): { kind: LlmErrorKind; status?: number } {
  return error instanceof LlmError
    ? { kind: error.kind, ...(error.status === undefined ? {} : { status: error.status }) }
    : { kind: 'network' };
}

export async function probeStreaming(
  config: LlmConfig,
  signal: AbortSignal,
): Promise<StreamingProbe> {
  const client = createLlmClient(config);
  const start = performance.now();
  let firstTokenMs: number | undefined;
  let chars = 0;
  try {
    for await (const chunk of client.streamChat({
      messages: [{ role: 'user', content: 'Réponds par le mot : pong' }],
      signal,
    })) {
      if (chunk.type !== 'text') continue;
      firstTokenMs ??= Math.round(performance.now() - start);
      chars += chunk.text.length;
    }
  } catch (error) {
    return { ok: false, error: errorKind(error).kind };
  }
  return {
    ok: true,
    firstTokenMs: firstTokenMs ?? 0,
    totalMs: Math.round(performance.now() - start),
    chars,
  };
}

export async function probeToolCalling(
  config: LlmConfig,
  signal: AbortSignal,
): Promise<ToolCallingProbe> {
  try {
    const result = await generateText({
      ...QUIET,
      model: createChatModel(config),
      prompt: "Quelle heure est-il ? Utilise l'outil get_time pour le savoir.",
      tools: {
        [TOOL_NAME]: tool({
          description: "Donne l'heure courante.",
          inputSchema: z.object({}),
        }),
      },
      abortSignal: signal,
    });
    return result.toolCalls.some((call) => call.toolName === TOOL_NAME)
      ? { supported: true, detail: `Le modèle a appelé l'outil ${TOOL_NAME}.` }
      : { supported: false, detail: `Le modèle a répondu sans appeler l'outil ${TOOL_NAME}.` };
  } catch (error) {
    const status = APICallError.isInstance(error) ? error.statusCode : undefined;
    if (status !== undefined && status >= 400) {
      return {
        supported: false,
        detail: `Le modèle a refusé la requête avec outils (HTTP ${String(status)}).`,
      };
    }
    return {
      supported: false,
      detail: 'La requête avec outils a échoué (réseau ou interruption).',
    };
  }
}

export async function probeConsecutiveUserMessages(
  config: LlmConfig,
  signal: AbortSignal,
): Promise<ConsecutiveUsersProbe> {
  const client = createLlmClient(config);
  try {
    // The shape of a conversation after a failed reply: the user wrote twice in a row.
    // `streamChat` itself fails with `empty` when no text comes back.
    const chunks = client.streamChat({
      messages: [
        { role: 'user', content: 'Bonjour' },
        { role: 'user', content: 'Réponds par le mot : pong' },
      ],
      signal,
    });
    let textChunks = 0;
    for await (const chunk of chunks) {
      if (chunk.type === 'text') textChunks += 1;
    }
    return textChunks > 0 ? { ok: true } : { ok: false, error: 'empty' };
  } catch (error) {
    const { kind, status } = errorKind(error);
    return { ok: false, error: kind, ...(status === undefined ? {} : { status }) };
  }
}

/** Pure and secret-free: the report may be pasted in a public place. */
export function formatSmokeReport(results: SmokeResults, model: string): string {
  const { streaming, toolCalling, consecutiveUsers } = results;
  const streamingLine = streaming.ok
    ? `OK, premier mot après ${String(streaming.firstTokenMs)} ms, réponse complète en ${String(streaming.totalMs)} ms (${String(streaming.chars)} caractères)`
    : `ÉCHEC (erreur : ${streaming.error ?? 'inconnue'})`;
  const toolLine = `${toolCalling.supported ? 'OUI' : 'NON'} : ${toolCalling.detail}`;
  const usersLine = consecutiveUsers.ok
    ? 'OK, le modèle accepte deux messages utilisateur de suite'
    : `REFUSÉ (erreur : ${consecutiveUsers.error ?? 'inconnue'}${consecutiveUsers.status === undefined ? '' : `, HTTP ${String(consecutiveUsers.status)}`})`;
  return [
    `Test contre le modèle « ${model} »`,
    `Streaming : ${streamingLine}`,
    `Appels d'outils (informatif) : ${toolLine}`,
    `Messages utilisateur consécutifs (informatif) : ${usersLine}`,
  ].join('\n');
}
