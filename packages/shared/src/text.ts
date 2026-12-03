/**
 * Control (line breaks included), format (bidi overrides, zero-width…), private use, surrogate
 * and unassigned characters, except the zero-width non-joiner and joiner that Persian, Indic
 * scripts and emoji need: the page reader keeps them too.
 */
const HIDDEN_CHARACTER = /[^\P{C}\u200C\u200D]/u;

/**
 * Whether a text shows everything it holds, on one line: no hidden character (`HIDDEN_CHARACTER`).
 * The rule of every text shown as plain text: the sources' titles and sites, the memory's facts.
 */
export function isVisibleText(value: string): boolean {
  return !HIDDEN_CHARACTER.test(value);
}
