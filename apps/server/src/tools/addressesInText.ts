/**
 * An http or https address as people write one in a message: the scheme, not glued to a word, then
 * everything up to a space, a quote, an angle bracket, a French quotation mark or an invisible
 * character.
 */
const ADDRESS = /(?<![\p{L}\p{N}])https?:\/\/[^\s"'<>\u00AB\u00BB\u201C\u201D\p{C}]+/giu;

/** Punctuation that ends a sentence or a clause, never an address. */
const TRAILING = /[.,;:!?\u2026]$/u;

const OPENER_OF: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' };

function count(text: string, character: string): number {
  return text.split(character).length - 1;
}

/**
 * The address without the punctuation that follows it in the sentence: `.`, `,`, `!`, etc. and a
 * closing bracket it does not open itself (`(voir https://x.fr/page)`), so that one it opens stays
 * (`https://x.fr/Crêpe_(cuisine)`).
 */
function withoutTrailingPunctuation(candidate: string): string {
  let address = candidate;
  for (;;) {
    const last = address.at(-1) ?? '';
    const opener = OPENER_OF[last];
    const unopened = opener !== undefined && count(address, last) > count(address, opener);
    if (!TRAILING.test(address) && !unopened) return address;
    address = address.slice(0, -1);
  }
}

/** Whether the text is an http or https address with a host. */
export function isWebAddress(text: string): boolean {
  const url = URL.parse(text);
  return url !== null && (url.protocol === 'http:' || url.protocol === 'https:') && url.host !== '';
}

/**
 * The http and https addresses written in a text, in order, as written: without the punctuation
 * that follows them. An address without its scheme (`exemple.fr/page`) is not one.
 */
export function addressesIn(text: string): string[] {
  return [...text.matchAll(ADDRESS)]
    .map(([match]) => withoutTrailingPunctuation(match))
    .filter(isWebAddress);
}
