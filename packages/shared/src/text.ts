import { z } from 'zod';

/**
 * What a reader cannot see, though a model reads it: other characters (controls, line breaks
 * included, formats such as bidi overrides and zero-width spaces, private use, surrogates,
 * unassigned), line and paragraph separators, default ignorable characters (combining grapheme
 * joiner, Hangul fillers, variation selectors…) and the blank Braille pattern that fonts draw
 * empty. Kept: the zero-width non-joiner and joiner that Persian, Indic scripts and emoji need
 * (the page reader keeps them too), and the emoji variation selector VS16 that colours a heart or
 * a sign. The three kept are set apart by an alternation: in a character class, a joiner or a
 * selector after another character would read as one combined sequence.
 */
const HIDDEN_CHARACTER =
  /(?!\u200c|\u200d|\ufe0f)[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u;

/** Every hidden character of a text (`HIDDEN_CHARACTER`). */
const HIDDEN_CHARACTERS = new RegExp(HIDDEN_CHARACTER.source, 'gu');

/** The hidden characters that stand for a space: the blank Braille pattern and Hangul fillers. */
const BLANK_FILLERS = /[\u115f\u1160\u2800\u3164\uffa0]/gu;

/**
 * Whether a text shows everything it holds, on one line: no hidden character (`HIDDEN_CHARACTER`).
 * The rule of every text shown as plain text: the sources' titles and sites, the memory's facts.
 */
export function isVisibleText(value: string): boolean {
  return !HIDDEN_CHARACTER.test(value);
}

/**
 * The text without its hidden characters (`HIDDEN_CHARACTER`), as `isVisibleText` wants it: the
 * blank fillers become spaces, for they stand between words; the others go. Spaces are the
 * caller's to collapse, line breaks its to turn into spaces first.
 */
export function withoutHiddenCharacters(value: string): string {
  return value.replace(BLANK_FILLERS, ' ').replace(HIDDEN_CHARACTERS, '');
}

/** Controls and every separator (spaces, line and paragraph separators). */
const SPACING = /[\p{Cc}\p{Z}]+/gu;

/**
 * One line of visible text: controls and separators become spaces, and so do the blank fillers;
 * the other hidden characters are removed (`withoutHiddenCharacters`); the spaces are collapsed
 * and the edges trimmed; last, the text is composed to NFC, so that a letter and its accent split
 * by a hidden character count as one. Empty or beyond a limit after this is the caller's to refuse.
 */
export function cleanLine(value: string): string {
  return withoutHiddenCharacters(value.replace(SPACING, ' '))
    .replace(SPACING, ' ')
    .replace(/ +/gu, ' ')
    .trim()
    .normalize('NFC');
}

/** A one-line text, cleaned (`cleanLine`), then 1 to `max` code points. */
export function cleanLineSchema(max: number) {
  return z.string().transform(cleanLine).pipe(z.string().min(1).max(max));
}

/**
 * A line cut to `max` code points, an ellipsis ending what was cut and no blank before it; a line
 * that fits is given back as it is.
 */
export function shortenedLine(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max
    ? text
    : `${points
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}
