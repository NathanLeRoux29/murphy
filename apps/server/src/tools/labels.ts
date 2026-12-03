/**
 * Helpers for the French bubble texts of the tools (`ToolDefinition.labels`). Each tool keeps its
 * own wordings, in its file: `webSearch.ts`, `readPage.ts` and `date.ts`.
 */

import type { ToolLabels, ToolWording } from './registry.js';

/** How much of a search or a site the bubbles show, in characters (`shortened`). */
export const LABEL_PART_LENGTH = 60;

/**
 * One wording per template, all built around what `take` reads from the arguments of the call:
 * the quoted search, the site… Only the wording drawn for a call is ever built.
 */
export function wordingsAround<T>(
  take: (args: unknown) => T,
  templates: readonly ((taken: T) => ToolLabels)[],
): ToolWording[] {
  return templates.map((template) => (args) => template(take(args)));
}
