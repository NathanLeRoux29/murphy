/**
 * Helpers for the French bubble texts of the tools (`ToolDefinition.labels`). Each tool keeps its
 * own wordings, in its file: `webSearch.ts`, `readPage.ts`, `weather.ts` and `date.ts`.
 */

import type { ToolLabels, ToolWording } from './registry.js';

/** How much of a search or a site the bubbles show, in characters (`shortened`). */
export const LABEL_PART_LENGTH = 60;

/**
 * One wording per template, all built around what `take` reads from the arguments of the call:
 * the quoted search, the site, the city… Only the wording drawn for a call is ever built.
 */
export function wordingsAround<T>(
  take: (args: unknown) => T,
  templates: readonly ((taken: T) => ToolLabels)[],
): ToolWording[] {
  return templates.map((template) => (args) => template(take(args)));
}

/** A leading « Le » or « Les », which `de` and `à` contract with: « du Mans », « aux Ulis ». */
const ARTICLE = /^(les?)\s+(.+)$/iu;

/** The city without its leading « Le » or « Les », and whether it had one. */
function splitArticle(city: string): { article: 'le' | 'les' | undefined; rest: string } {
  const match = ARTICLE.exec(city);
  const [, word, rest] = match ?? [];
  if (word === undefined || rest === undefined) return { article: undefined, rest: city };
  return { article: word.toLowerCase() === 'le' ? 'le' : 'les', rest };
}

/**
 * Whether `de` elides before the name: a vowel, accented or not, « œ » and « æ » included, or a
 * « y » that a vowel does not follow (« d'Ys », but « de Yaoundé »). Never before an « h »: whether
 * it is silent depends on the word, and « de » is never wrong there.
 */
function elides(name: string): boolean {
  return /^(?:[aeiouœæ]|y(?![aeiouœæ]))/iu.test(name.normalize('NFD'));
}

/** « de » and the city, as French writes it: « de Brest », « d'Annecy », « du Mans ». */
export function ofPlace(city: string): string {
  const { article, rest } = splitArticle(city);
  if (article !== undefined) return `${article === 'le' ? 'du' : 'des'} ${rest}`;
  return elides(city) ? `d'${city}` : `de ${city}`;
}

/** « à » and the city, as French writes it: « à Brest », « au Mans », « aux Ulis ». */
export function atPlace(city: string): string {
  const { article, rest } = splitArticle(city);
  if (article !== undefined) return `${article === 'le' ? 'au' : 'aux'} ${rest}`;
  return `à ${city}`;
}
