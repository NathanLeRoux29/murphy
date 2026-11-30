import { DEFAULT_PERSONALITY } from '@murphy/shared';
import { generateText, tool } from 'ai';
import { z } from 'zod';
import type { Config } from '../config.js';
import {
  createChatModel,
  createLlmClient,
  QUIET,
  toLlmError,
  type LlmErrorKind,
} from './client.js';

type LlmConfig = Config['llm'];

export interface StreamingProbe {
  ok: boolean;
  firstTokenMs?: number;
  totalMs?: number;
  chars?: number;
  error?: LlmErrorKind;
  status?: number;
}

export interface ToolCallingProbe {
  supported: boolean;
  detail: string;
  /** Set when the request itself failed: the answer is then undetermined. */
  error?: LlmErrorKind;
  status?: number;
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
const STREAMING_PROMPT = 'Réponds par le mot : pong';
const TOOL_PROMPT = `Quelle heure est-il ? Utilise l'outil ${TOOL_NAME} pour le savoir.`;

const KIND_LABELS: Record<Exclude<LlmErrorKind, 'http'>, string> = {
  network: 'réseau ou réponse invalide',
  aborted: 'délai dépassé',
  empty: 'réponse vide',
};

function label(kind: LlmErrorKind, status?: number): string {
  if (kind !== 'http') return KIND_LABELS[kind];
  return status === undefined ? 'erreur HTTP' : `erreur HTTP ${String(status)}`;
}

/** Error fields of a probe result: the status only when there is one. */
function failure(error: unknown, signal: AbortSignal) {
  const { kind, status } = toLlmError(error, signal);
  return { error: kind, ...(status === undefined ? {} : { status }) };
}

export async function probeStreaming(
  config: LlmConfig,
  signal: AbortSignal,
): Promise<StreamingProbe> {
  const start = performance.now();
  let firstTokenMs = 0;
  let chars = 0;
  try {
    for await (const chunk of createLlmClient(config).streamChat({
      // A probe must not depend on the database: the default personality only.
      instructions: DEFAULT_PERSONALITY,
      messages: [{ role: 'user', content: STREAMING_PROMPT }],
      signal,
    })) {
      if (chunk.type !== 'text') continue;
      if (chars === 0) firstTokenMs = Math.round(performance.now() - start);
      chars += chunk.text.length;
    }
  } catch (error) {
    return { ok: false, ...failure(error, signal) };
  }
  return { ok: true, firstTokenMs, totalMs: Math.round(performance.now() - start), chars };
}

export async function probeToolCalling(
  config: LlmConfig,
  signal: AbortSignal,
): Promise<ToolCallingProbe> {
  try {
    const result = await generateText({
      ...QUIET,
      model: createChatModel(config),
      prompt: TOOL_PROMPT,
      tools: {
        [TOOL_NAME]: tool({
          description: "Donne l'heure courante.",
          inputSchema: z.object({}),
        }),
      },
      abortSignal: signal,
    });
    const calls = result.toolCalls.filter((call) => call.toolName === TOOL_NAME);
    if (calls.length === 0) {
      return { supported: false, detail: `Le modèle a répondu sans appeler l'outil ${TOOL_NAME}.` };
    }
    if (calls.every((call) => call.invalid === true)) {
      return {
        supported: false,
        detail: `Le modèle a mal formé son appel à l'outil ${TOOL_NAME}.`,
      };
    }
    return { supported: true, detail: `Le modèle a appelé l'outil ${TOOL_NAME}.` };
  } catch (error) {
    const failed = failure(error, signal);
    const detail =
      failed.error === 'http' && failed.status === 400
        ? "le serveur du modèle a refusé la requête avec outils (HTTP 400) ; les appels d'outils n'y sont probablement pas activés."
        : `Résultat indéterminé (${label(failed.error, failed.status)}).`;
    return { supported: false, detail, ...failed };
  }
}

export async function probeConsecutiveUserMessages(
  config: LlmConfig,
  signal: AbortSignal,
): Promise<ConsecutiveUsersProbe> {
  try {
    // The shape of a conversation after a failed reply: the user wrote twice in a row.
    // `streamChat` itself fails with `empty` when no text comes back.
    const chunks = createLlmClient(config)
      .streamChat({
        instructions: DEFAULT_PERSONALITY,
        messages: [
          { role: 'user', content: 'Bonjour' },
          { role: 'user', content: STREAMING_PROMPT },
        ],
        signal,
      })
      [Symbol.asyncIterator]();
    let step;
    do {
      step = await chunks.next();
    } while (step.done !== true);
    return { ok: true };
  } catch (error) {
    return { ok: false, ...failure(error, signal) };
  }
}

/**
 * Runs the three probes one after the other. Each has its own timeout, so a hang
 * in one cannot make the next report a failure for a request it never sent.
 */
export async function runSmoke(
  config: LlmConfig,
  { timeoutMs }: { timeoutMs: number },
): Promise<SmokeResults> {
  return {
    streaming: await probeStreaming(config, AbortSignal.timeout(timeoutMs)),
    toolCalling: await probeToolCalling(config, AbortSignal.timeout(timeoutMs)),
    consecutiveUsers: await probeConsecutiveUserMessages(config, AbortSignal.timeout(timeoutMs)),
  };
}

function streamingLine({
  ok,
  firstTokenMs,
  totalMs,
  chars,
  error,
  status,
}: StreamingProbe): string {
  if (ok) {
    return `OK, premier mot après ${String(firstTokenMs)} ms, réponse complète en ${String(totalMs)} ms (${String(chars)} caractères)`;
  }
  return `ÉCHEC (${label(error ?? 'network', status)})`;
}

function toolLine({ supported, detail, error, status }: ToolCallingProbe): string {
  if (supported) return `OUI : ${detail}`;
  if (error === undefined || (error === 'http' && status === 400)) return `NON : ${detail}`;
  return `NON DÉTERMINÉ : ${label(error, status)}.`;
}

function usersLine({ ok, error, status }: ConsecutiveUsersProbe): string {
  if (ok) return 'ACCEPTÉ';
  const reason = label(error ?? 'network', status);
  return error === 'http' ? `REFUSÉ (${reason})` : `NON DÉTERMINÉ (${reason})`;
}

/** Pure and secret-free: the report may be pasted in a public place. */
export function formatSmokeReport(results: SmokeResults, model: string): string {
  return [
    `Test contre le modèle « ${model} »`,
    `Streaming : ${streamingLine(results.streaming)}`,
    `Appels d'outils (informatif) : ${toolLine(results.toolCalling)}`,
    `Messages utilisateur consécutifs (informatif) : ${usersLine(results.consecutiveUsers)}`,
    "Remarque : ce test vérifie les appels d'outils sans streaming.",
  ].join('\n');
}
