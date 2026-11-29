import { MAX_TITLE_LENGTH } from '@murphy/shared';
import { systemTimers, type Timers } from '../timers.js';
import type { LlmClient } from './client.js';

const FALLBACK_LENGTH = 40;
const MAX_WORDS = 6;
/** The title request carries at most this many characters of the message. */
const MAX_PROMPT_LENGTH = 2000;
const UNTITLED = 'Nouvelle conversation';

const TITLE_INSTRUCTIONS =
  'Donne un titre de 6 mots maximum, sans guillemets ni ponctuation finale, dans la langue du message. Réponds par le titre seul.';

/**
 * Control characters other than whitespace, and the invisible marks that change
 * nothing visible or the direction of the text. Not the zero width joiner,
 * which holds family emoji together.
 */
const INVISIBLE = /[^\P{Cc}\s]|[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu;
/** A letter, a digit or a symbol such as an emoji: something to read. */
const VISIBLE = /[\p{L}\p{N}\p{So}]/u;
const LINE_BREAK = /\r\n|\r|\n/;
const CODE_FENCE = /^```[^`\s]*$/;
const graphemes = new Intl.Segmenter('fr', { granularity: 'grapheme' });

/**
 * Code points, as the API schemas count them (zod 4): never a half emoji. Not
 * graphemes: an emoji made of several code points counts as several.
 */
function characters(value: string): string[] {
  return Array.from(value);
}

function collapseSpaces(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function stripInvisible(value: string): string {
  return value.replace(INVISIBLE, '');
}

/**
 * The longest start of `line` within `max` code points that never splits a
 * character as shown (an emoji made with joiners, a letter and its accent).
 */
function cutAtGrapheme(line: string, max: number): string {
  let cut = '';
  let length = 0;
  for (const { segment } of graphemes.segment(line)) {
    length += characters(segment).length;
    if (length > max) break;
    cut += segment;
  }
  // A single character longer than the limit: cut it by code points rather than give nothing.
  return cut === '' ? characters(line).slice(0, max).join('') : cut;
}

/**
 * The title used when the model gives none: the first line of the message with
 * something visible, code fences skipped, spaces reduced, cut at 40 characters
 * and then ended by « … ».
 */
export function fallbackTitle(firstUserMessage: string): string {
  const line = stripInvisible(firstUserMessage)
    .split(LINE_BREAK)
    .map(collapseSpaces)
    .find((candidate) => !CODE_FENCE.test(candidate) && VISIBLE.test(candidate));
  if (line === undefined) return UNTITLED;
  if (characters(line).length <= FALLBACK_LENGTH) return line;
  return `${cutAtGrapheme(line, FALLBACK_LENGTH).trimEnd()}…`;
}

/** Quotes, emphasis and a final period around the title, until none is left. */
function stripWrappers(value: string): string {
  let current = collapseSpaces(value.replace(/["«»“”„‟]/g, ''));
  for (;;) {
    const next = collapseSpaces(
      current.replace(/^['‘’`*_]+|['‘’`*_]+$/g, '').replace(/[.…]+$/, ''),
    );
    if (next === current) return current;
    current = next;
  }
}

/**
 * The model's answer made a title: invisible marks, a markdown heading or
 * emphasis, a « Titre : » prefix, quotes and a final period removed, only the
 * first line kept, spaces reduced. HTML stays as it is: the app shows plain
 * text. `undefined` when nothing visible is left, or when it is longer than 6
 * words or `MAX_TITLE_LENGTH` characters.
 */
export function cleanTitle(raw: string): string | undefined {
  const answer = stripInvisible(raw)
    .trimStart()
    .replace(/^#+(?:\s+|$)/, '')
    .replace(/^[*_]+/, '')
    .replace(/^(?:titre|title)\s*:\s*/i, '')
    .replace(/^[*_]+/, '');
  const line = answer.split(LINE_BREAK).find((candidate) => candidate.trim() !== '') ?? '';
  const title = stripWrappers(line);
  if (!VISIBLE.test(title)) return undefined;
  if (title.split(' ').length > MAX_WORDS) return undefined;
  if (characters(title).length > MAX_TITLE_LENGTH) return undefined;
  return title;
}

export interface TitleOptions {
  /** Aborts the request; the fallback is then returned. */
  signal: AbortSignal;
  /** The request is abandoned after this long. */
  timeoutMs: number;
  timers?: Pick<Timers, 'setTimeout' | 'clearTimeout'>;
}

/**
 * Asks the model for a short title of the conversation. Never throws: on any
 * failure, timeout or unusable answer, returns `fallbackTitle`.
 */
export async function generateTitle(
  llm: LlmClient,
  firstUserMessage: string,
  { signal, timeoutMs, timers = systemTimers }: TitleOptions,
): Promise<string> {
  const timeout = new AbortController();
  const timer = timers.setTimeout(() => {
    timeout.abort();
  }, timeoutMs);
  try {
    const raw = await llm.complete({
      instructions: TITLE_INSTRUCTIONS,
      prompt: characters(firstUserMessage).slice(0, MAX_PROMPT_LENGTH).join(''),
      signal: AbortSignal.any([signal, timeout.signal]),
    });
    return cleanTitle(raw) ?? fallbackTitle(firstUserMessage);
  } catch {
    return fallbackTitle(firstUserMessage);
  } finally {
    timers.clearTimeout(timer);
  }
}
