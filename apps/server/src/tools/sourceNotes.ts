import { MAX_SOURCES } from '@murphy/shared';

/**
 * For the model, after a tool that gives no more (a limit reached, a page that cannot be read):
 * what to do instead. Shared by every tool that numbers sources, web pages and earlier
 * conversations alike.
 */
export const ANSWER_WITH_WHAT_WAS_FOUND = 'Answer with what was already found.';

/**
 * For the model, when the reply has all its `MAX_SOURCES` sources: how many of what the tool
 * found (`Results` of a web search, `Excerpts` of the conversations) got no number, and were
 * left out.
 */
export function sourcesFull(dropped: number, what: 'Results' | 'Excerpts'): string {
  return `This reply has all its ${String(MAX_SOURCES)} sources. ${what} left out: ${String(dropped)}.`;
}
