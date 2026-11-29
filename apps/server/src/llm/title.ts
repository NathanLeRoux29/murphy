import { MAX_TITLE_LENGTH } from '@murphy/shared';
import { systemTimers, type Timers } from '../timers.js';
import type { LlmClient } from './client.js';

const FALLBACK_LENGTH = 40;
const MAX_WORDS = 6;
const UNTITLED = 'Nouvelle conversation';

const TITLE_INSTRUCTIONS =
  'Donne un titre de 6 mots maximum, sans guillemets ni ponctuation finale, dans la langue du message. Réponds par le titre seul.';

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

/**
 * The title used when the model gives none: the first non-blank line of the
 * message, spaces reduced, cut at 40 characters and then ended by « … ».
 */
export function fallbackTitle(firstUserMessage: string): string {
  const line = firstUserMessage
    .split(/\r\n|\r|\n/)
    .map(collapseSpaces)
    .find((candidate) => candidate !== '');
  if (line === undefined) return UNTITLED;
  const chars = characters(line);
  if (chars.length <= FALLBACK_LENGTH) return line;
  return `${chars.slice(0, FALLBACK_LENGTH).join('').trimEnd()}…`;
}

/**
 * The model's answer made a title: quotes, final period and line breaks
 * removed, spaces reduced. `undefined` when nothing usable is left, or when it
 * is longer than 6 words or `MAX_TITLE_LENGTH` characters.
 */
export function cleanTitle(raw: string): string | undefined {
  const title = collapseSpaces(
    collapseSpaces(raw.replace(/["«»“”„‟]/g, ''))
      .replace(/^['‘’`]+|['‘’`]+$/g, '')
      .replace(/[.…]+$/, ''),
  );
  if (title === '') return undefined;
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
      prompt: firstUserMessage,
      signal: AbortSignal.any([signal, timeout.signal]),
    });
    return cleanTitle(raw) ?? fallbackTitle(firstUserMessage);
  } catch {
    return fallbackTitle(firstUserMessage);
  } finally {
    timers.clearTimeout(timer);
  }
}
