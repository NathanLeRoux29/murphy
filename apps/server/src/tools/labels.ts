/**
 * Helpers for the French bubble texts of the tools (`ToolDefinition.labels`). Each tool keeps its
 * own wordings, in its file: `webSearch.ts`, `readPage.ts`, `weather.ts` and `date.ts`.
 */

const ELLIPSIS = '…';

/** The text cut at `max` characters (code points), with an ellipsis if cut. */
export function shortened(text: string, max: number): string {
  const characters = Array.from(text);
  if (characters.length <= max) return text;
  return `${characters
    .slice(0, max - 1)
    .join('')
    .trimEnd()}${ELLIPSIS}`;
}

/** A leading « Le » or « Les », which `de` and `à` contract with: « du Mans », « aux Ulis ». */
const ARTICLE = /^(les?)\s+(.+)$/iu;

/**
 * Whether the name begins with a vowel, accented or not, before which `de` elides. Never before an
 * « h »: whether it is silent depends on the word, and « de » is never wrong there.
 */
function startsWithVowel(name: string): boolean {
  const first = name.normalize('NFD').charAt(0);
  return /[aeiouy]/iu.test(first);
}

/** « de » and the city, as French writes it: « de Brest », « d'Annecy », « du Mans ». */
export function ofPlace(city: string): string {
  const article = ARTICLE.exec(city);
  if (article !== null) {
    const [, word = '', rest = ''] = article;
    return `${word.toLowerCase() === 'le' ? 'du' : 'des'} ${rest}`;
  }
  return startsWithVowel(city) ? `d'${city}` : `de ${city}`;
}

/** « à » and the city, as French writes it: « à Brest », « au Mans », « aux Ulis ». */
export function atPlace(city: string): string {
  const article = ARTICLE.exec(city);
  if (article !== null) {
    const [, word = '', rest = ''] = article;
    return `${word.toLowerCase() === 'le' ? 'au' : 'aux'} ${rest}`;
  }
  return `à ${city}`;
}
