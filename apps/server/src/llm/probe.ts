import { parseArgs } from 'node:util';
import { DEFAULT_PERSONALITY } from '@murphy/shared';
import { generateText, tool, type JSONValue } from 'ai';
import { z } from 'zod';
import type { Config } from '../config.js';
import {
  createChatModel,
  createLlmClient,
  NO_THINKING,
  QUIET,
  toLlmError,
  type LlmErrorKind,
} from './client.js';
import { cleanTitle, TITLE_TIMEOUT_MS, titleRequest } from './title.js';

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

/**
 * The request fields that turn the reasoning off, each named after its field: none is a standard
 * of the protocol, and a server may reject or ignore the ones it does not know.
 */
const NO_THINKING_FIELDS = {
  // vLLM and SGLang: read by the chat template of the model (GLM, Qwen3).
  chat_template_kwargs: NO_THINKING,
  // Zhipu's API for the GLM models.
  thinking: { thinking: { type: 'disabled' } },
  // The OpenAI form, which some servers and gateways translate.
  reasoning_effort: { reasoning_effort: 'none' },
} as const satisfies Record<string, Record<string, JSONValue>>;

export type NoThinking = keyof typeof NO_THINKING_FIELDS;

const NO_THINKING_NAMES = Object.keys(NO_THINKING_FIELDS) as NoThinking[];

function isNoThinking(value: string): value is NoThinking {
  return (NO_THINKING_NAMES as string[]).includes(value);
}

/** One title request: what came back, and how long it took. */
export type TitleRun =
  | { outcome: 'title'; ms: number; title: string }
  /** No visible text: the model only reasoned, or answered nothing. */
  | { outcome: 'empty'; ms: number }
  /** A text that makes no title: the app would fall back on the start of the message. */
  | { outcome: 'unusable'; ms: number }
  | { outcome: 'failed'; ms: number; error: LlmErrorKind; status?: number };

/** A series of title requests, with the reasoning or with one of the fields that turn it off. */
export interface TitleSeries {
  runs: TitleRun[];
  noThinking?: NoThinking;
}

export interface SmokeResults {
  streaming: StreamingProbe;
  toolCalling: ToolCallingProbe;
  consecutiveUsers: ConsecutiveUsersProbe;
  titles: TitleSeries[];
}

const TOOL_NAME = 'get_time';
const STREAMING_PROMPT = 'Réponds par le mot : pong';
/** The first message of a conversation, whose title the title probe asks for. */
const TITLE_QUESTION = 'Comment faire une tarte au citron meringuée ?';
const DEFAULT_TITLE_RUNS = 5;
const MAX_TITLE_RUNS = 50;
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
 * Asks for the title of a fixed message, with the request of the app, and times it. Without
 * `noThinking`, the reasoning stays on, for reference; with it, the request carries that field,
 * which turns the reasoning off: with `chat_template_kwargs`, the very request of the app (#523).
 */
export async function probeTitle(
  config: LlmConfig,
  signal: AbortSignal,
  noThinking?: NoThinking,
): Promise<TitleRun> {
  const start = performance.now();
  const elapsed = (): number => Math.round(performance.now() - start);
  try {
    const raw = await createLlmClient(config).complete({
      ...titleRequest(TITLE_QUESTION),
      signal,
      ...(noThinking === undefined ? {} : { extraBody: NO_THINKING_FIELDS[noThinking] }),
    });
    const ms = elapsed();
    if (raw.trim() === '') return { outcome: 'empty', ms };
    const title = cleanTitle(raw);
    return title === undefined ? { outcome: 'unusable', ms } : { outcome: 'title', ms, title };
  } catch (error) {
    return { outcome: 'failed', ms: elapsed(), ...failure(error, signal) };
  }
}

/** `runs` title requests, one after the other, each with its own timeout. */
export async function probeTitles(
  config: LlmConfig,
  { runs, timeoutMs, noThinking }: { runs: number; timeoutMs: number; noThinking?: NoThinking },
): Promise<TitleRun[]> {
  const results: TitleRun[] = [];
  for (let index = 0; index < runs; index += 1) {
    results.push(await probeTitle(config, AbortSignal.timeout(timeoutMs), noThinking));
  }
  return results;
}

export interface SmokeOptions {
  /** How many title requests each series makes; 0 for none. */
  titleRuns: number;
  /** Adds a second series of titles, with this field that turns the reasoning off. */
  noThinking?: NoThinking;
}

/** Thrown on a wrong option of `pnpm smoke`; the message, in French, says which. */
export class SmokeOptionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SmokeOptionsError';
  }
}

const OPTIONS_USAGE = `Options : --titles=<0 à ${String(MAX_TITLE_RUNS)}> (${String(DEFAULT_TITLE_RUNS)} par défaut), --no-thinking=<${NO_THINKING_NAMES.join('|')}>.`;

/**
 * The options of `pnpm smoke`, from its command line arguments. A first `--` is skipped: `pnpm
 * smoke -- --titles=3` passes it on.
 */
export function parseSmokeOptions(argv: string[]): SmokeOptions {
  let values: { titles?: string; 'no-thinking'?: string };
  try {
    ({ values } = parseArgs({
      args: argv[0] === '--' ? argv.slice(1) : argv,
      options: { titles: { type: 'string' }, 'no-thinking': { type: 'string' } },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    throw new SmokeOptionsError(`Option inconnue ou incomplète. ${OPTIONS_USAGE}`);
  }
  const { titles, 'no-thinking': noThinking } = values;
  let titleRuns = DEFAULT_TITLE_RUNS;
  if (titles !== undefined) {
    titleRuns = /^\d+$/.test(titles) ? Number(titles) : Number.NaN;
    if (!(titleRuns <= MAX_TITLE_RUNS)) {
      throw new SmokeOptionsError(`Nombre de titres invalide. ${OPTIONS_USAGE}`);
    }
  }
  if (noThinking === undefined) return { titleRuns };
  if (!isNoThinking(noThinking)) {
    throw new SmokeOptionsError(`Champ de --no-thinking inconnu. ${OPTIONS_USAGE}`);
  }
  return { titleRuns, noThinking };
}

/**
 * Runs the three probes one after the other, then the series of titles: with the reasoning, then,
 * when asked, without. Each request has its own timeout, so a hang in one cannot make the next
 * report a failure for a request it never sent.
 */
export async function runSmoke(
  config: LlmConfig,
  { timeoutMs, titleRuns = 0, noThinking }: { timeoutMs: number } & Partial<SmokeOptions>,
): Promise<SmokeResults> {
  const results: SmokeResults = {
    streaming: await probeStreaming(config, AbortSignal.timeout(timeoutMs)),
    toolCalling: await probeToolCalling(config, AbortSignal.timeout(timeoutMs)),
    consecutiveUsers: await probeConsecutiveUserMessages(config, AbortSignal.timeout(timeoutMs)),
    titles: [],
  };
  if (titleRuns === 0) return results;
  results.titles.push({ runs: await probeTitles(config, { runs: titleRuns, timeoutMs }) });
  if (noThinking !== undefined) {
    results.titles.push({
      runs: await probeTitles(config, { runs: titleRuns, timeoutMs, noThinking }),
      noThinking,
    });
  }
  return results;
}

export interface TitleSummary {
  runs: number;
  titles: number;
  empty: number;
  unusable: number;
  failed: number;
  /** The reasons of the failures, each once, in order of appearance. */
  failures: string[];
  /** Over the requests that got an answer, title or not; none when no request did. */
  medianMs?: number;
  maxMs?: number;
  /** The answers that came later than `limitMs`: the app would have fallen back. */
  slow: number;
  /** The first title obtained. */
  example?: string;
}

function median(sorted: readonly number[]): number | undefined {
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  const low = sorted[middle - 1];
  const high = sorted[middle];
  return low === undefined || high === undefined ? undefined : Math.round((low + high) / 2);
}

/** Pure: the counts and durations of a series of title requests. */
export function summarizeTitleRuns(runs: readonly TitleRun[], limitMs: number): TitleSummary {
  const count = (outcome: TitleRun['outcome']): number =>
    runs.filter((run) => run.outcome === outcome).length;
  const answered = runs
    .filter((run) => run.outcome !== 'failed')
    .map((run) => run.ms)
    .sort((a, b) => a - b);
  const failures = [
    ...new Set(
      runs.flatMap((run) => (run.outcome === 'failed' ? [label(run.error, run.status)] : [])),
    ),
  ];
  const medianMs = median(answered);
  const maxMs = answered.at(-1);
  const example = runs.find((run) => run.outcome === 'title')?.title;
  return {
    runs: runs.length,
    titles: count('title'),
    empty: count('empty'),
    unusable: count('unusable'),
    failed: count('failed'),
    failures,
    ...(medianMs === undefined ? {} : { medianMs }),
    ...(maxMs === undefined ? {} : { maxMs }),
    slow: answered.filter((ms) => ms > limitMs).length,
    ...(example === undefined ? {} : { example }),
  };
}

/** One line of the report for a series of titles; `limitMs` is the app's title timeout. */
export function formatTitleLine({ runs, noThinking }: TitleSeries, limitMs: number): string {
  const summary = summarizeTitleRuns(runs, limitMs);
  const total = String(summary.runs);
  const ratio = (value: number): string => `${String(value)}/${total}`;
  const heading = noThinking === undefined ? 'Titres' : `Titres sans réflexion, par ${noThinking}`;
  const trials = summary.runs === 1 ? '1 essai' : `${total} essais`;
  const durations =
    summary.medianMs === undefined || summary.maxMs === undefined
      ? 'aucune réponse'
      : `médiane ${String(summary.medianMs)} ms, max ${String(summary.maxMs)} ms`;
  const reasons = summary.failures.length === 0 ? '' : ` (${summary.failures.join(', ')})`;
  const parts = [
    durations,
    `vides (raisonnement seul) : ${ratio(summary.empty)}`,
    `inutilisables : ${ratio(summary.unusable)}`,
    `échecs : ${ratio(summary.failed)}${reasons}`,
    `plus lents que le délai de l'appli (${String(limitMs / 1000)} s) : ${ratio(summary.slow)}`,
  ];
  if (summary.example !== undefined) parts.push(`exemple : « ${summary.example} »`);
  return `${heading} (informatif, ${trials}) : ${parts.join(' ; ')}`;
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
    ...results.titles.map((series) => formatTitleLine(series, TITLE_TIMEOUT_MS)),
    "Remarque : ce test vérifie les appels d'outils sans streaming.",
  ].join('\n');
}
