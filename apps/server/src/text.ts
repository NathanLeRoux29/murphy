const ELLIPSIS = '…';

const graphemes = new Intl.Segmenter('fr', { granularity: 'grapheme' });

/**
 * The text cut to `max` characters with an ellipsis, when it is longer. Characters are counted in
 * code points, as the shared schemas count them, and the result never has more than `max`. The cut
 * falls between two characters as shown on screen: never between a letter and its combining accent,
 * nor inside a flag; nor does it leave blanks before the ellipsis. Only a first character longer
 * than the limit on its own (a letter under dozens of accents) is cut by code points, rather than
 * leave the ellipsis alone. The one cut of the server for a text shown or given back shortened.
 */
export function shortened(text: string, max: number): string {
  const characters = Array.from(text);
  if (characters.length <= max) return text;
  // Room for the ellipsis.
  const room = max - 1;
  let kept = 0;
  for (const { segment } of graphemes.segment(text)) {
    const size = Array.from(segment).length;
    if (kept + size > room) break;
    kept += size;
  }
  if (kept === 0) kept = room;
  return `${characters.slice(0, kept).join('').trimEnd()}${ELLIPSIS}`;
}

/**
 * The text without its control characters, but the line breaks and tabs; without the invisible
 * format characters either (`\p{Cf}`: bidirectional, zero width, tags…), nor the separators of
 * lines and paragraphs. For any text of a third party (a service, MCP) kept, shown or given to
 * the model.
 */
export function withoutControls(text: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are what is removed
  return text.replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u2028\u2029\p{Cf}]/gu, '');
}
