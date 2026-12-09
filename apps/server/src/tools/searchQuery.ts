import { object, string } from 'zod';

import { shortened } from '../text.js';
import { LABEL_PART_LENGTH } from './labels.js';

/** The longest query, in characters, once trimmed. */
const MAX_QUERY_LENGTH = 200;

/**
 * Every "other" character (control, format such as bidi overrides or zero-width, lone surrogate,
 * private use, unassigned), and the line and paragraph separators. Shared by the arguments that
 * end up shown or spelled back: a query of search, a name of list.
 */
export const INVISIBLE = /[\p{C}\p{Zl}\p{Zp}]/u;

/**
 * The arguments of a search tool (`web_search`, `search_conversations`): one line of visible text,
 * since the query ends up in the bubble labels. A refinement, not a regex: a regex would reach the
 * model's JSON Schema as a `pattern` some providers reject.
 */
export const searchQueryParameters = object({
  query: string()
    .trim()
    .min(1)
    .max(MAX_QUERY_LENGTH)
    .refine((query) => !INVISIBLE.test(query)),
});

/** The query of validated arguments, trimmed. */
export function queryOf(args: unknown): string {
  return searchQueryParameters.parse(args).query;
}

/** The query as the bubbles show it, cut and in quotes: « crêpes ». */
export function quotedQuery(args: unknown): string {
  return `« ${shortened(queryOf(args), LABEL_PART_LENGTH)} »`;
}
