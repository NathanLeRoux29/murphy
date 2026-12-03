const ELLIPSIS = '…';

const graphemes = new Intl.Segmenter('fr', { granularity: 'grapheme' });

/**
 * The text cut to `max` characters with an ellipsis, when it is longer. Characters are counted in
 * code points, as the shared schemas count them, and the result never has more than `max`. The cut
 * falls between two characters as shown on screen: never between a letter and its combining accent,
 * nor inside a flag; nor does it leave blanks before the ellipsis.
 */
export function shortened(text: string, max: number): string {
  const characters = Array.from(text);
  if (characters.length <= max) return text;
  // Room for the ellipsis.
  let kept = 0;
  for (const { segment } of graphemes.segment(text)) {
    const size = Array.from(segment).length;
    if (kept + size > max - 1) break;
    kept += size;
  }
  return `${characters.slice(0, kept).join('').trimEnd()}${ELLIPSIS}`;
}
