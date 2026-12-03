/**
 * What a reader cannot see, though a model reads it: other characters (controls, line breaks
 * included, formats such as bidi overrides and zero-width spaces, private use, surrogates,
 * unassigned), line and paragraph separators, the other default ignorable characters (combining
 * grapheme joiner, Hangul fillers, Khmer inherent vowels, Mongolian and other variation selectors)
 * and the blank Braille pattern that fonts draw empty. Kept: the zero-width non-joiner and joiner
 * that Persian, Indic scripts and emoji need (the page reader keeps them too), and the emoji
 * variation selector VS16 that colours a heart or a sign.
 *
 * Written out rather than with `\p{Default_Ignorable_Code_Point}`, which the app's engine may not
 * know: a test compares it with that property over all of Unicode.
 *
 * Each combining character stands alone or first of its class: after another character in a
 * class, it would read as a combined sequence.
 */
const HIDDEN_CHARACTER = new RegExp(
  [
    '[^\\P{C}\u200c\u200d]',
    '[\u2028\u2029\u115f\u1160\u2800\u3164\uffa0]',
    '\u034f',
    '[\u17b4-\u17b5]',
    '[\u180b-\u180f]',
    '[\ufe00-\ufe0e]',
    '[\u{e0100}-\u{e01ef}]',
  ].join('|'),
  'u',
);

/**
 * Whether a text shows everything it holds, on one line: no hidden character (`HIDDEN_CHARACTER`).
 * The rule of every text shown as plain text: the sources' titles and sites, the memory's facts.
 */
export function isVisibleText(value: string): boolean {
  return !HIDDEN_CHARACTER.test(value);
}
