import { MAX_TITLE_LENGTH, type DocumentFile } from '@murphy/shared';
import { shortened } from '../text.js';
import { systemTimers, type Timers } from '../timers.js';
import { NO_THINKING, type LlmClient } from './client.js';

const FALLBACK_LENGTH = 40;
const MAX_WORDS = 6;
/** The title request carries at most this many characters of the message. */
const MAX_PROMPT_LENGTH = 2000;
const UNTITLED = 'Nouvelle conversation';
/** How long the app waits for a title, by default, before it falls back on `fallbackTitle`. */
export const TITLE_TIMEOUT_MS = 15_000;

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
 * The title used when the model gives none: the first line of the message with
 * something visible, code fences skipped, spaces reduced, cut after 40
 * characters and then ended by « … » (`shortened`, at 41 with the ellipsis).
 */
export function fallbackTitle(firstUserMessage: string): string {
  const line = stripInvisible(firstUserMessage)
    .split(LINE_BREAK)
    .map(collapseSpaces)
    .find((candidate) => !CODE_FENCE.test(candidate) && VISIBLE.test(candidate));
  if (line === undefined) return UNTITLED;
  return shortened(line, FALLBACK_LENGTH + 1);
}

/**
 * The title of a conversation started by photos alone, without text: there is nothing to ask the
 * model about.
 */
export function photoTitle(count: number): string {
  return count > 1 ? 'Photos' : 'Photo';
}

/**
 * The title of a conversation started by documents without text: the name of the first one, as the
 * owner named the file, cut like a title the model does not give (`fallbackTitle`).
 */
export function documentTitle({ name }: DocumentFile): string {
  return fallbackTitle(name);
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

/** The request of a title for this message: the same in the app and in `pnpm smoke`. */
export function titleRequest(firstUserMessage: string): { instructions: string; prompt: string } {
  return {
    instructions: TITLE_INSTRUCTIONS,
    prompt: characters(firstUserMessage).slice(0, MAX_PROMPT_LENGTH).join(''),
  };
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
      ...titleRequest(firstUserMessage),
      signal: AbortSignal.any([signal, timeout.signal]),
      // A title needs no reasoning, which only delays it (#523).
      extraBody: NO_THINKING,
    });
    return cleanTitle(raw) ?? fallbackTitle(firstUserMessage);
  } catch {
    return fallbackTitle(firstUserMessage);
  } finally {
    timers.clearTimeout(timer);
  }
}
