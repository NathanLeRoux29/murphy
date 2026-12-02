import { Marked, type Token } from 'marked';

import type { Source } from './streamEvents';

/** A reply's text, and the sources it cites, both with the numbers the owner sees. */
export interface CitedText {
  text: string;
  /** The cited sources only, numbered 1, 2, 3… in the order the text first cites them. */
  sources: Source[];
}

/** `[n]`, or a group `[n, m…]`: the forms of a citation. */
const CITATION = /\[(\d+(?:[ \t]*,[ \t]*\d+)*)\]/g;

/** The app's Markdown renderer (react-native-marked) cuts the text with these options. */
const markdown = new Marked({ gfm: true });

/** The private use area: characters no reply needs, used to mark the citations while parsing. */
const PRIVATE_USE_START = 0xe000;
const PRIVATE_USE_END = 0xf8ff;

interface Citation {
  start: number;
  end: number;
  /** The numbers as written, digits only. */
  numbers: string[];
}

/** How the renderer sees each citation, by its index. */
interface Reading {
  /** Inside code: left exactly as written, and cites nothing. */
  inCode: Set<number>;
  /** The label of a reference definition (`[1]: https://…`): its line is dropped. */
  definitions: Set<number>;
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let at = index - 1; at >= 0 && text[at] === '\\'; at -= 1) backslashes += 1;
  return backslashes % 2 === 1;
}

/** Every citation of the text outside a backslash escape, code included. */
function findCitations(text: string): Citation[] {
  const citations: Citation[] = [];
  for (const match of text.matchAll(CITATION)) {
    if (isEscaped(text, match.index)) continue;
    const [written] = match;
    citations.push({
      start: match.index,
      end: match.index + written.length,
      numbers: written
        .slice(1, -1)
        .split(',')
        .map((number) => number.trim()),
    });
  }
  return citations;
}

/** A private use character the text does not hold, if any is left. */
function freeMarker(text: string): string | undefined {
  const used = new Set<number>();
  for (let at = 0; at < text.length; at += 1) {
    // UTF-16 units: the area is in the first plane, a surrogate never falls in it.
    const code = text.charCodeAt(at);
    if (code >= PRIVATE_USE_START && code <= PRIVATE_USE_END) used.add(code);
  }
  for (let code = PRIVATE_USE_START; code <= PRIVATE_USE_END; code += 1) {
    if (!used.has(code)) return String.fromCharCode(code);
  }
  return undefined;
}

/**
 * Parses the text as the renderer does, each citation's numbers swapped for a marker the text
 * does not hold, `[` + marker + index + marker + `]`: the brackets stay, so the Markdown means the
 * same. The markers found in code, and those used as a definition's label, tell how each
 * citation is read. Without any free marker (a text made of all 6 400 private use characters),
 * every citation is read as text.
 */
function readCitations(text: string, citations: readonly Citation[]): Reading {
  const reading: Reading = { inCode: new Set(), definitions: new Set() };
  const marker = freeMarker(text);
  if (marker === undefined) return reading;
  let marked = '';
  let cursor = 0;
  citations.forEach((citation, index) => {
    marked += `${text.slice(cursor, citation.start)}[${marker}${String(index)}${marker}]`;
    cursor = citation.end;
  });
  marked += text.slice(cursor);
  const markers = new RegExp(`${marker}(\\d+)${marker}`, 'g');
  const indexesIn = (value: string) =>
    Array.from(value.matchAll(markers), (match) => Number(match[1]));
  const tokens = markdown.lexer(marked);
  // Synchronous: the callback returns nothing to wait for.
  void markdown.walkTokens(tokens, (token: Token) => {
    if (token.type === 'code' || token.type === 'codespan') {
      for (const index of indexesIn(token.raw)) reading.inCode.add(index);
    }
  });
  for (const label of Object.keys(tokens.links)) {
    for (const index of indexesIn(label)) reading.definitions.add(index);
  }
  return reading;
}

/** The whole line around `[start, end)`, its line break included. */
function lineAround(text: string, start: number, end: number): { start: number; end: number } {
  const lineEnd = text.indexOf('\n', end);
  return {
    start: text.lastIndexOf('\n', start - 1) + 1,
    end: lineEnd === -1 ? text.length : lineEnd + 1,
  };
}

/**
 * Keeps the sources the text cites, renumbered 1, 2, 3… in the order the text first cites them,
 * and rewrites the text with those numbers. The server applies it when a reply stops, the app
 * while it streams; applying it again changes nothing.
 *
 * The text is read as the app's Markdown renderer reads it (marked):
 * - a citation is `[n]` outside code, side by side (`[1][2]`), in a group (`[1, 2]`, rewritten
 *   `[1][2]`) or as the text of a link (`[1](https://…)`, whose address the app ignores);
 * - inside code, fenced or inline, nothing changes and nothing is cited;
 * - an escaped `\[n]` is text, never a citation;
 * - a number without a source is neutralized, escaped as `\[n]`: it stays text, and can never
 *   point to a real source once the others are renumbered (a group without any source is
 *   escaped whole: `\[2020, 2024]`);
 * - a reference definition the model writes (`[1]: https://…`) is dropped, line and all: a
 *   source always opens its own address, and `[1][2]` stays two citations.
 */
export function renumberCitations(text: string, sources: readonly Source[]): CitedText {
  const citations = findCitations(text);
  const { inCode, definitions } = readCitations(text, citations);
  const byNumber = new Map(sources.map((source) => [source.number, source]));
  const shown = new Map<number, number>();
  const cited: Source[] = [];
  const numberShown = (written: string): number | undefined => {
    const number = Number(written);
    const source = byNumber.get(number);
    if (source === undefined) return undefined;
    let shownNumber = shown.get(number);
    if (shownNumber === undefined) {
      shownNumber = cited.length + 1;
      shown.set(number, shownNumber);
      cited.push({ ...source, number: shownNumber });
    }
    return shownNumber;
  };

  let rewritten = '';
  let cursor = 0;
  citations.forEach((citation, index) => {
    // On a dropped definition's line, or in code: left to what surrounds it.
    if (citation.start < cursor || inCode.has(index)) return;
    if (definitions.has(index)) {
      const line = lineAround(text, citation.start, citation.end);
      rewritten += text.slice(cursor, Math.max(cursor, line.start));
      cursor = line.end;
      return;
    }
    const parts = citation.numbers.map((written) => ({ written, shown: numberShown(written) }));
    rewritten += text.slice(cursor, citation.start);
    rewritten += parts.every(({ shown }) => shown === undefined)
      ? `\\${text.slice(citation.start, citation.end)}`
      : parts
          .map(({ written, shown }) =>
            shown === undefined ? `\\[${written}]` : `[${String(shown)}]`,
          )
          .join('');
    cursor = citation.end;
  });
  rewritten += text.slice(cursor);
  return { text: rewritten, sources: cited };
}
