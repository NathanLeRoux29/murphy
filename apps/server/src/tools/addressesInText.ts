import { webAddress } from './searxng.js';

/**
 * An http or https address as people write one in a message: the scheme, not glued to a word, then
 * everything up to a space, a double quote, an angle bracket, a French quotation mark or an
 * invisible character. An apostrophe belongs to the address (`Côte_d'Ivoire`) unless it ends it.
 */
const ADDRESS = /(?<![\p{L}\p{N}])https?:\/\/[^\s"<>\u00AB\u00BB\u201C\u201D\p{C}]+/giu;

/** Punctuation that ends a sentence or a clause, a quotation or an elision, never an address. */
const TRAILING = new Set(['.', ',', ';', ':', '!', '?', '\u2026', "'", '\u2019']);

/**
 * Where two quoted addresses meet without a space (`'https://a.fr','https://b.fr'`): a closing
 * quote, the punctuation between them, then an opening quote right before a scheme. An apostrophe
 * inside an address is never followed by a quote and a scheme.
 */
// Case-insensitive, as `ADDRESS`: the scheme may be written in capitals (`HTTPS://`).
const GLUED = /['\u2019][.,;:!?\u2026]*['\u2018](?=https?:\/\/)/iu;

const OPENER_OF: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' };

/**
 * The address without the punctuation that follows it in the sentence: `.`, `,`, `!`, etc. and a
 * closing bracket it does not open itself (`(voir https://x.fr/page)`), so that one it opens stays
 * (`https://x.fr/Crêpe_(cuisine)`). Linear: the brackets are counted once, then followed as the
 * end moves back.
 */
function withoutTrailingPunctuation(candidate: string): string {
  const counts = new Map<string, number>();
  for (const character of candidate) counts.set(character, (counts.get(character) ?? 0) + 1);
  const countOf = (character: string): number => counts.get(character) ?? 0;
  // Every character trimmed is a single UTF-16 unit: the end moves back one unit at a time.
  let end = candidate.length;
  while (end > 0) {
    const last = candidate.charAt(end - 1);
    const opener = OPENER_OF[last];
    const unopened = opener !== undefined && countOf(last) > countOf(opener);
    if (!TRAILING.has(last) && !unopened) break;
    counts.set(last, countOf(last) - 1);
    end -= 1;
  }
  return candidate.slice(0, end);
}

/**
 * The http and https addresses written in a text, in order, as written: without the punctuation
 * that follows them, and two quoted addresses glued by a comma told apart. An address without its
 * scheme (`exemple.fr/page`) is not one, nor one with credentials.
 */
export function addressesIn(text: string): string[] {
  return [...text.matchAll(ADDRESS)]
    .flatMap(([match]) => match.split(GLUED))
    .map(withoutTrailingPunctuation)
    .filter((address) => webAddress(address) !== null);
}
