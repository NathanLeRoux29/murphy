import { Marked, type MarkedToken, type Token } from 'marked';

import type { Source } from './streamEvents';

/** A reply's text, and the sources it cites, both with the numbers the owner sees. */
export interface CitedText {
  text: string;
  /** The cited sources only, numbered 1, 2, 3… in the order the text first cites them. */
  sources: Source[];
}

/** A citation in a piece of text: `[n]`, or a group `[n, m…]`. */
export interface CitationMark {
  /** Where its `[` stands. */
  start: number;
  /** Just after its `]`. */
  end: number;
  /** The numbers it cites, as written. */
  numbers: number[];
}

/** `[n]` or `[n, m…]`, each number of 9 digits at most. */
const CITATION = /\[(\d{1,9}(?:[ \t]*,[ \t]*\d{1,9})*)\]/g;

/**
 * The citations of a text, in order, a `[` escaped by a backslash aside. The one reading of a
 * citation: `renumberCitations` reads the text tokens with it, and so does the app's renderer.
 */
export function findCitations(text: string): CitationMark[] {
  const marks: CitationMark[] = [];
  for (const match of text.matchAll(CITATION)) {
    if (isEscaped(text, match.index)) continue;
    const [written] = match;
    marks.push({
      start: match.index,
      end: match.index + written.length,
      numbers: written.slice(1, -1).split(',').map(Number),
    });
  }
  return marks;
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let at = index - 1; at >= 0 && text[at] === '\\'; at -= 1) backslashes += 1;
  return backslashes % 2 === 1;
}

/** The app's Markdown renderer (react-native-marked) cuts the text with these options. */
const markdown = new Marked({ gfm: true });

/** The private use area: characters no reply needs, used to mark the citations while parsing. */
const PRIVATE_USE_START = 0xe000;
const PRIVATE_USE_END = 0xf8ff;

/** Line ends as the renderer reads them: `\r\n` and a lone `\r` are `\n`. */
const LINE_END = /\r\n?/g;

/** What may stand before a line's text in a quote or a list: the containers' marks. */
const CONTAINER_PREFIX = /^[ \t>]*$/;

/** What may stand before a definition in its line: containers and list bullets. */
const BLOCK_PREFIX = /^[ \t>*+\-.)\d]*$/;

/** A citation of the text, and where its marked form stands in the text the lexer reads. */
interface MarkedCitation extends CitationMark {
  markedStart: number;
  markedEnd: number;
}

/** What the renderer makes of the marked text, in its order. */
type Reading =
  /** A citation in rendered text. */
  | { kind: 'citation'; citation: MarkedCitation }
  /**
   * A link whose text holds citations: replaced by them, its address dropped. `anchor`, the
   * first of them, tells where it stands.
   */
  | { kind: 'link'; raw: string; anchor: MarkedCitation; citations: MarkedCitation[] }
  /** A reference definition: dropped. */
  | { kind: 'definition'; raw: string };

/** The text the lexer reads: each citation's numbers swapped for a marker, `[` and `]` kept. */
interface MarkedText {
  text: string;
  marker: string;
  citations: MarkedCitation[];
}

/** A piece of the marked text to replace. */
interface Edit {
  start: number;
  end: number;
  text: string;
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

/** The citations whose markers `value` holds (`marker` + index + `marker`), in order. */
function markedIn(value: string, { marker, citations }: MarkedText): MarkedCitation[] {
  return value
    .split(marker)
    .filter((_, at) => at % 2 === 1)
    .flatMap((index) => citations.slice(Number(index), Number(index) + 1));
}

/** The tokens inside a token, whatever holds them. */
function childrenOf(token: MarkedToken): Token[] {
  if (token.type === 'list') return token.items;
  if (token.type === 'table') {
    return [...token.header, ...token.rows.flat()].flatMap((cell) => cell.tokens);
  }
  return ('tokens' in token ? token.tokens : undefined) ?? [];
}

/** Left as written, citing nothing: code, raw HTML, images. */
const UNREAD: ReadonlySet<string> = new Set(['code', 'codespan', 'html', 'image']);

/**
 * The citations, links and definitions of the tokens, in their order. Only text the renderer
 * shows counts: code, raw HTML, images, autolinks and addresses are left alone.
 */
function* readTokens(tokens: Token[], marked: MarkedText): Generator<Reading> {
  for (const generic of tokens) {
    const token = generic as MarkedToken;
    if (UNREAD.has(token.type)) continue;
    if (token.type === 'def') {
      yield { kind: 'definition', raw: token.raw };
    } else if (token.type === 'link') {
      // An autolink or a bare address starts otherwise: its text is its address.
      if (!token.raw.startsWith('[')) continue;
      // Only text in a link: neither a link nor a definition.
      const inLink = [...readTokens(token.tokens, marked)]
        .filter((reading) => reading.kind === 'citation')
        .map(({ citation }) => citation);
      for (const anchor of inLink.slice(0, 1)) {
        yield { kind: 'link', raw: token.raw, anchor, citations: inLink };
      }
    } else if (token.type === 'text' && token.tokens === undefined) {
      for (const citation of markedIn(token.raw, marked)) yield { kind: 'citation', citation };
    } else {
      yield* readTokens(childrenOf(token), marked);
    }
  }
}

/**
 * Where `line` starts, from `from` on: right there for the first line of a token, or after the
 * marks of its containers (`> `, indentation), which the lexer took off. A line that is not the
 * last must end there.
 */
function lineStart(
  text: string,
  from: number,
  line: string,
  first: boolean,
  last: boolean,
): number | undefined {
  for (
    let start = from;
    start <= text.length && CONTAINER_PREFIX.test(text.slice(from, start));
    start += 1
  ) {
    if (text.startsWith(line, start) && (last || text[start + line.length] === '\n')) return start;
    if (first) break;
  }
  return undefined;
}

/** Where `raw`, a token as the lexer saw it inside its containers, ends in `text` from `start`. */
function endOf(text: string, start: number, raw: string): number | undefined {
  const lines = raw.split('\n');
  let at = start;
  for (const [index, line] of lines.entries()) {
    // A line but the last is followed by its line break (`lineStart`): the next one comes after.
    const from = index > 0 ? at + 1 : at;
    const found = lineStart(text, from, line, index === 0, index === lines.length - 1);
    if (found === undefined) return undefined;
    at = found + line.length;
  }
  return at;
}

/** Where a link holding `citation` stands, `undefined` if it cannot be found. */
function linkEdit(
  text: string,
  raw: string,
  citation: MarkedCitation,
  replacement: string,
): Edit | undefined {
  const offset = raw.indexOf(text.slice(citation.markedStart, citation.markedEnd));
  // Each line before the citation may have lost the marks of its containers.
  const linesBefore = raw.slice(0, offset).split('\n').length - 1;
  const latest = citation.markedStart - offset;
  for (let start = latest; start >= Math.max(0, latest - linesBefore * 16); start -= 1) {
    const end = endOf(text, start, raw);
    if (end !== undefined) return { start, end, text: replacement };
  }
  return undefined;
}

/** Where the next definition stands, from `from` on, `undefined` if it cannot be found. */
function definitionEdit(text: string, raw: string, from: number): Edit | undefined {
  const newline = raw.indexOf('\n');
  const firstLine = newline === -1 ? raw : raw.slice(0, newline);
  for (let start = text.indexOf(firstLine, from); start !== -1;) {
    const lineBegins = text.lastIndexOf('\n', start - 1) + 1;
    const end = BLOCK_PREFIX.test(text.slice(lineBegins, start))
      ? endOf(text, start, raw)
      : undefined;
    if (end !== undefined) return { start, end, text: '' };
    start = text.indexOf(firstLine, start + 1);
  }
  return undefined;
}

/** Every citation escaped as `\[n]`: what is left when the text cannot be read safely. */
function neutralized(text: string, citations: readonly CitationMark[]): CitedText {
  let rewritten = '';
  let cursor = 0;
  for (const { start, end } of citations) {
    rewritten += `${text.slice(cursor, start)}\\${text.slice(start, end)}`;
    cursor = end;
  }
  return { text: rewritten + text.slice(cursor), sources: [] };
}

/**
 * Keeps the sources the text cites, renumbered 1, 2, 3… in the order the text first cites them,
 * and rewrites the text with those numbers. The server applies it when a reply stops, the app
 * while it streams; applying it again changes nothing.
 *
 * The text is read as the app's Markdown renderer reads it (marked), so that the server and the
 * app find the same citations:
 * - a citation is `[n]` or a group `[n, m]` (rewritten `[n][m]`, `findCitations`) in rendered
 *   text, bold, a list, a quote, a heading or a table included;
 * - code, raw HTML, images, autolinks, bare addresses and the address of a link are left as
 *   written, and cite nothing; so is an escaped `\[n]`;
 * - a link whose text holds citations is replaced by them: its address, chosen by the model,
 *   never reaches a citation (`[1](https://…)`, `[1][x]`, `[[1]](https://…)`);
 * - every reference definition (`[x]: https://…`) is dropped, so no citation can turn into a
 *   link to an address the model wrote;
 * - a number without a source is neutralized, escaped as `\[n]`: it stays text, and can never
 *   point to a real source once the others are renumbered (a group without any source is
 *   escaped whole: `\[2020, 2024]`).
 *
 * Line ends come back as `\n`. A text that cannot be read safely (a link whose place is lost, a
 * text holding all 6 400 private use characters) has every citation neutralized.
 */
export function renumberCitations(text: string, sources: readonly Source[]): CitedText {
  const normalized = text.replace(LINE_END, '\n');
  const citations = findCitations(normalized);
  const marker = freeMarker(normalized);
  if (marker === undefined) return neutralized(normalized, citations);

  // Each citation's numbers swapped for a marker, its brackets kept: the Markdown means the same.
  let withMarkers = '';
  let cursor = 0;
  const markedCitations: MarkedCitation[] = citations.map((citation, index) => {
    withMarkers += normalized.slice(cursor, citation.start);
    const markedStart = withMarkers.length;
    withMarkers += `[${marker}${String(index)}${marker}]`;
    cursor = citation.end;
    return { ...citation, markedStart, markedEnd: withMarkers.length };
  });
  withMarkers += normalized.slice(cursor);
  const marked: MarkedText = { text: withMarkers, marker, citations: markedCitations };
  const readings = [...readTokens(markdown.lexer(withMarkers), marked)];

  const byNumber = new Map(sources.map((source) => [source.number, source]));
  const renumbered = new Map<number, number>();
  const cited: Source[] = [];
  const cite = (number: number): number | undefined => {
    const source = byNumber.get(number);
    if (source === undefined) return undefined;
    let shownAs = renumbered.get(number);
    if (shownAs === undefined) {
      shownAs = cited.length + 1;
      renumbered.set(number, shownAs);
      cited.push({ ...source, number: shownAs });
    }
    return shownAs;
  };
  const rewriteCitation = (citation: MarkedCitation): string => {
    const parts = citation.numbers.map((number) => ({ number, renumber: cite(number) }));
    if (parts.every(({ renumber }) => renumber === undefined)) {
      return `\\${normalized.slice(citation.start, citation.end)}`;
    }
    return parts
      .map(({ number, renumber }) =>
        renumber === undefined ? `\\[${String(number)}]` : `[${String(renumber)}]`,
      )
      .join('');
  };

  const edits: Edit[] = [];
  let definitionsFrom = 0;
  for (const reading of readings) {
    let edit: Edit | undefined;
    if (reading.kind === 'citation') {
      const { citation } = reading;
      edit = {
        start: citation.markedStart,
        end: citation.markedEnd,
        text: rewriteCitation(citation),
      };
    } else if (reading.kind === 'link') {
      const replacement = reading.citations.map(rewriteCitation).join('');
      edit = linkEdit(withMarkers, reading.raw, reading.anchor, replacement);
    } else {
      edit = definitionEdit(withMarkers, reading.raw, definitionsFrom);
    }
    if (edit === undefined) return neutralized(normalized, citations);
    if (reading.kind === 'definition') definitionsFrom = edit.end;
    edits.push(edit);
  }

  let rewritten = '';
  cursor = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    rewritten += withMarkers.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  rewritten += withMarkers.slice(cursor);
  // The markers left (code, addresses…) give back the citations as written.
  return {
    text: rewritten
      .split(marker)
      .map((piece, at) =>
        at % 2 === 0
          ? piece
          : markedCitations
              .slice(Number(piece), Number(piece) + 1)
              .map(({ start, end }) => normalized.slice(start + 1, end - 1))
              .join(''),
      )
      .join(''),
    sources: cited,
  };
}
