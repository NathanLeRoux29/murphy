import { decode } from 'html-entities';
import { Marked, type MarkedToken, type Token, type Tokens } from 'marked';

import type { ReplySource } from './streamEvents';

/** A reply's text, and the sources it cites, both with the numbers the owner sees. */
export interface CitedText<S extends ReplySource = ReplySource> {
  text: string;
  /** The cited sources only, numbered 1, 2, 3… in the order the text first cites them. */
  sources: S[];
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

/** A number in a citation. */
const NUMBER = /\d+/g;

/** What the containers put before a line's text: quote marks and indentation. */
const CONTAINER_MARKS = ' \t>';

/** What may stand before a block's first line: the containers' marks and list bullets. */
const BLOCK_MARKS = ' \t>*+-.)0123456789';

/** A line break and the containers' marks after it. */
const LINE_MARKS = /\n[ \t>]*/g;

/** The containers' marks at the start of a line. */
const LEADING_MARKS = /^[ \t>]*/;

/** One of the containers' marks. */
const CONTAINER_MARK = /^[ \t>]$/;

/** Left as written, citing nothing: code and raw HTML. */
const UNREAD: ReadonlySet<string> = new Set(['code', 'codespan', 'html']);

/** A citation of the text, and its marked form in the text the lexer reads. */
interface MarkedCitation extends CitationMark {
  markedStart: number;
  markedEnd: number;
  /** Each number swapped for marker + index + marker; brackets, commas and spaces as written. */
  form: string;
}

/** The text the lexer reads: the numbers of each citation marked, everything else as written. */
interface MarkedText {
  text: string;
  marker: string;
  citations: MarkedCitation[];
  /** Each number marked, by index: the citation it belongs to, and its digits as written. */
  numbers: { citation: number; digits: string }[];
}

/** What the renderer makes of the marked text, in its order. */
type Reading =
  /** A citation in rendered text. */
  | { kind: 'citation'; citation: MarkedCitation }
  /**
   * A link whose text holds citations: replaced by them, its address dropped; by what it shows
   * if none has a source.
   */
  | { kind: 'link'; raw: string; first: MarkedCitation; citations: MarkedCitation[]; shown: string }
  /**
   * A link without citations that looks like one (`looksLikeCitation`), in the block starting
   * on line `line`: replaced by what it shows, its address dropped.
   */
  | { kind: 'shown link'; raw: string; shown: string; line: number }
  /** A citation in the text of an image, which can never show as one: dropped. */
  | { kind: 'alt'; citation: MarkedCitation }
  /** A reference definition, starting on line `line` of the text: dropped. */
  | { kind: 'definition'; raw: string; line: number };

/** A piece of the marked text to replace, and the citations its new text shows. */
interface Edit {
  start: number;
  end: number;
  text: string;
  cites: number[];
}

/** The text rewritten, the sources it cites, and the numbers of its citations in order. */
interface Rewritten<S extends ReplySource> {
  text: string;
  sources: S[];
  written: number[];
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
 * The text with each number of a citation swapped for marker + index + marker. The brackets,
 * commas and spaces stay: the lexer cuts the marked text exactly as it cuts the text.
 */
function markCitations(text: string, marker: string): MarkedText {
  const numbers: MarkedText['numbers'] = [];
  let marked = '';
  let cursor = 0;
  const citations = findCitations(text).map((citation, index): MarkedCitation => {
    marked += text.slice(cursor, citation.start);
    const form = text.slice(citation.start, citation.end).replace(NUMBER, (digits) => {
      numbers.push({ citation: index, digits });
      return `${marker}${String(numbers.length - 1)}${marker}`;
    });
    const markedStart = marked.length;
    marked += form;
    cursor = citation.end;
    return { ...citation, markedStart, markedEnd: marked.length, form };
  });
  return { text: marked + text.slice(cursor), marker, citations, numbers };
}

/**
 * The citations `value` holds, in order: those whose whole marked form it holds, or, in the text
 * of a link (whose brackets may be the citation's: `[1](https://…)`), any of whose numbers.
 */
function citationsIn(
  value: string,
  { marker, citations, numbers }: MarkedText,
  whole: boolean,
): MarkedCitation[] {
  const found = new Set<MarkedCitation>();
  let at = 0;
  for (const [index, piece] of value.split(marker).entries()) {
    // An odd piece is a number's index. A form starts with `[` just before its first marker:
    // for any other number of a group, a comma or a space stands there instead.
    if (index % 2 === 1) {
      const formStart = at - marker.length - 1;
      for (const { citation } of numbers.slice(Number(piece), Number(piece) + 1)) {
        for (const marked of citations.slice(citation, citation + 1)) {
          if (!whole || value.startsWith(marked.form, formStart)) found.add(marked);
        }
      }
    }
    at += piece.length + marker.length;
  }
  return [...found];
}

/** The marked text with the numbers still marked (code, addresses…) given back as written. */
function unmarked(value: string, { marker, numbers }: MarkedText): string {
  return value
    .split(marker)
    .map((piece, index) =>
      index % 2 === 0
        ? piece
        : numbers
            .slice(Number(piece), Number(piece) + 1)
            .map(({ digits }) => digits)
            .join(''),
    )
    .join('');
}

function lineBreaks(text: string): number {
  return text.split('\n').length - 1;
}

/** The tokens inside a token, whatever holds them. */
function childrenOf(token: MarkedToken): Token[] {
  if (token.type === 'list') return token.items;
  if (token.type === 'table') {
    return [...token.header, ...token.rows.flat()].flatMap((cell) => cell.tokens);
  }
  return ('tokens' in token ? token.tokens : undefined) ?? [];
}

/**
 * The readings of block tokens starting on line `line` of the text. The containers' children
 * start on the containers' first line, one line per line break of each token before them: that
 * is how a definition is found where the lexer read it, never by its text.
 */
function* readBlocks(tokens: Token[], line: number, marked: MarkedText): Generator<Reading> {
  let at = line;
  for (const generic of tokens) {
    const token = generic as MarkedToken;
    if (token.type === 'def') {
      yield { kind: 'definition', raw: token.raw, line: at };
    } else if (token.type === 'blockquote' || token.type === 'list_item') {
      yield* readBlocks(token.tokens, at, marked);
    } else if (token.type === 'list') {
      yield* readBlocks(token.items, at, marked);
    } else {
      yield* readInline([token], marked, at);
    }
    at += lineBreaks(token.raw);
  }
}

/**
 * The citations, links and images of the tokens of a block starting on line `line`, in their
 * order. Only text the renderer shows counts: code, raw HTML, autolinks and addresses are left
 * alone.
 */
function* readInline(
  tokens: Token[],
  marked: MarkedText,
  line: number,
  inLink = false,
): Generator<Reading> {
  for (const generic of tokens) {
    const token = generic as MarkedToken;
    if (UNREAD.has(token.type)) continue;
    if (token.type === 'image') {
      for (const citation of citationsIn(token.text, marked, true)) {
        yield { kind: 'alt', citation };
      }
    } else if (token.type === 'link') {
      // An autolink or a bare address starts otherwise: its text is its address.
      if (!token.raw.startsWith('[')) continue;
      const readings = [...readInline(token.tokens, marked, line, true)];
      const citations = readings.flatMap((reading) =>
        reading.kind === 'citation' ? [reading.citation] : [],
      );
      // What it shows, its numbers as written.
      const shown = unmarked(shownText(token.tokens), marked);
      const [first] = citations;
      if (first !== undefined) {
        yield { kind: 'link', raw: token.raw, first, citations, shown };
      } else if (looksLikeCitation(shown)) {
        yield { kind: 'shown link', raw: token.raw, shown, line };
      }
      // The images of the link.
      yield* readings.filter((reading) => reading.kind === 'alt');
    } else if (token.type === 'text' && token.tokens === undefined) {
      for (const citation of citationsIn(token.raw, marked, !inLink)) {
        yield { kind: 'citation', citation };
      }
    } else {
      yield* readInline(childrenOf(token), marked, line, inLink);
    }
  }
}

/**
 * Where a token starting at `start` ends, `undefined` if it does not stand there for sure: its
 * lines but the first may have lost their containers' marks, and the lexer may have rewritten
 * their indentation.
 */
function endOf(text: string, start: number, raw: string): number | undefined {
  const breaks = lineBreaks(raw);
  let end = start;
  for (let line = breaks; line > 0; line -= 1) end = text.indexOf('\n', end) + 1;
  if (breaks > 0) {
    while (CONTAINER_MARK.test(text.charAt(end))) end += 1;
    // Only the containers' marks: another space (a no-break one) stays in the text.
    end += raw.slice(raw.lastIndexOf('\n') + 1).replace(LEADING_MARKS, '').length;
  } else {
    end += raw.length;
  }
  const found = text.slice(start, end);
  return found.replace(LINE_MARKS, '\n') === raw.replace(LINE_MARKS, '\n') ? end : undefined;
}

/**
 * Where a link holding citations stands, `undefined` if it cannot be told for sure: its first
 * citation pins it.
 */
function linkEdit(
  text: string,
  { raw, first }: Extract<Reading, { kind: 'link' }>,
  replacement: Omit<Edit, 'start' | 'end'>,
): Edit | undefined {
  const before = raw.slice(0, raw.indexOf(first.form));
  let start = first.markedStart;
  for (let line = lineBreaks(before); line > 0; line -= 1) {
    start = text.lastIndexOf('\n', start - 1);
  }
  // Its first line, the one with `[`, is as written.
  start -= before.split('\n', 1).join('').length;
  const end = endOf(text, start, raw);
  return end === undefined ? undefined : { start, end, ...replacement };
}

/** How many places starting like a link without citations are tried, at most. */
const SHOWN_LINK_TRIES = 32;

/**
 * Where a link without citations stands, from `from` on, `undefined` if it cannot be told for
 * sure: the first place, past the edits before it, where the whole link stands as written.
 */
function shownLinkEdit(
  text: string,
  from: number,
  { raw, shown }: Extract<Reading, { kind: 'shown link' }>,
): Edit | undefined {
  const firstLine = raw.split('\n', 1).join('');
  let start = text.indexOf(firstLine, from);
  for (let tries = 0; start !== -1 && tries < SHOWN_LINK_TRIES; tries += 1) {
    const end = endOf(text, start, raw);
    if (end !== undefined) return { start, end, text: shownAsText(shown), cites: [] };
    start = text.indexOf(firstLine, start + 1);
  }
  return undefined;
}

/** The ASCII punctuation, which Markdown lets a backslash escape. */
const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/g;

/**
 * What a link shows, as plain text: all its ASCII punctuation escaped, so that at the start of a
 * line it never turns into a list, a heading or a quote (`[1.](…)` stays `1.`).
 */
function shownAsText(shown: string): string {
  return shown.replace(ASCII_PUNCTUATION, '\\$&');
}

function onlyOf(value: string, allowed: string): boolean {
  for (const char of value) if (!allowed.includes(char)) return false;
  return true;
}

/**
 * Where a definition starting on the line at `lineStart` stands, `undefined` if it cannot be
 * told for sure. Each line must end with the definition's, after the containers' marks only. A
 * line it fills whole goes with its line break.
 */
function definitionEdit(text: string, lineStart: number, raw: string): Edit | undefined {
  let length = raw.length;
  while (raw.charAt(length - 1) === '\n') length -= 1;
  let start = lineStart;
  let end = lineStart;
  for (const [index, rawLine] of raw.slice(0, length).split('\n').entries()) {
    const next = text.indexOf('\n', end);
    const lineEnd = next === -1 ? text.length : next;
    // The lexer may rewrite the spaces at both ends of a line.
    const line = text.slice(end, lineEnd).trimEnd();
    const content = rawLine.trim();
    const marks = line.slice(0, line.length - content.length);
    if (!line.endsWith(content) || !onlyOf(marks, index === 0 ? BLOCK_MARKS : CONTAINER_MARKS)) {
      return undefined;
    }
    if (index === 0 && !onlyOf(marks, ' \t')) start += marks.length;
    end = lineEnd + 1;
  }
  return {
    start,
    end: start === lineStart ? Math.min(end, text.length) : end - 1,
    text: '',
    cites: [],
  };
}

/**
 * The text rewritten with its citations renumbered, `undefined` if it cannot be read safely: a
 * link or a definition whose place is lost, a text holding all 6 400 private use characters.
 */
function rewrite<S extends ReplySource>(
  text: string,
  sources: readonly S[],
): Rewritten<S> | undefined {
  const marker = freeMarker(text);
  if (marker === undefined) return undefined;
  const marked = markCitations(text, marker);
  const readings = [...readBlocks(markdown.lexer(marked.text), 0, marked)];

  const byNumber = new Map(sources.map((source) => [source.number, source]));
  const renumbered = new Map<number, number>();
  const cited: S[] = [];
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
  const rewriteCitation = (citation: CitationMark): Omit<Edit, 'start' | 'end'> => {
    const parts = citation.numbers.map((number) => ({ number, renumber: cite(number) }));
    const cites = parts.flatMap(({ renumber }) => (renumber === undefined ? [] : [renumber]));
    if (cites.length === 0) return { text: `\\${text.slice(citation.start, citation.end)}`, cites };
    const shown = parts.map(({ number, renumber }) =>
      renumber === undefined ? `\\[${String(number)}]` : `[${String(renumber)}]`,
    );
    return { text: shown.join(''), cites };
  };

  // Definitions and links without citations come in the order of their lines: where each line
  // starts is found once.
  let knownLine = 0;
  let knownStart = 0;
  const startOfLine = (line: number): number => {
    for (; knownLine < line; knownLine += 1) knownStart = marked.text.indexOf('\n', knownStart) + 1;
    return knownStart;
  };

  const edits: Edit[] = [];
  // The readings come in the order of the text: a link without citations stands past the edits
  // before it.
  let edited = 0;
  for (const reading of readings) {
    let edit: Edit | undefined;
    if (reading.kind === 'citation') {
      const { markedStart, markedEnd } = reading.citation;
      edit = { start: markedStart, end: markedEnd, ...rewriteCitation(reading.citation) };
    } else if (reading.kind === 'alt') {
      const { markedStart, markedEnd } = reading.citation;
      edit = { start: markedStart, end: markedEnd, text: '', cites: [] };
    } else if (reading.kind === 'link') {
      const parts = reading.citations.map(rewriteCitation);
      const cites = parts.flatMap((part) => part.cites);
      // None has a source: the link was no citation, `[2023](https://…)` shows a year.
      const replacement =
        cites.length > 0
          ? { text: parts.map((part) => part.text).join(''), cites }
          : { text: shownAsText(reading.shown), cites };
      edit = linkEdit(marked.text, reading, replacement);
    } else if (reading.kind === 'shown link') {
      const from = Math.max(edited, startOfLine(reading.line));
      edit = shownLinkEdit(marked.text, from, reading);
    } else {
      edit = definitionEdit(marked.text, startOfLine(reading.line), reading.raw);
    }
    if (edit === undefined) return undefined;
    edits.push(edit);
    edited = Math.max(edited, edit.end);
  }

  let rewritten = '';
  let cursor = 0;
  const written: number[] = [];
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    // The image of a link already replaced goes with it.
    if (edit.start < cursor) continue;
    rewritten += marked.text.slice(cursor, edit.start) + edit.text;
    written.push(...edit.cites);
    cursor = edit.end;
  }
  rewritten += marked.text.slice(cursor);
  return { text: unmarked(rewritten, marked), sources: cited, written };
}

/**
 * What the app's renderer shows of a text token, as react-native-marked reads it: its raw text,
 * the character references decoded (`&lsqb;1&rsqb;` shows as `[1]`), unless the lexer marked it
 * escaped.
 */
function shownTextOf(token: Tokens.Text): string {
  return token.escaped === true
    ? token.raw
    : decode(token.raw, { level: 'html5', scope: 'strict' });
}

/**
 * What a link or an image shows: emphasis, code and escapes flattened, entities decoded, raw
 * HTML as written (the app's renderer shows it as text).
 */
function shownText(tokens: Token[]): string {
  return tokens
    .map((generic) => {
      const token = generic as MarkedToken;
      const children = childrenOf(token);
      if (children.length > 0) return shownText(children);
      if (token.type === 'text') return shownTextOf(token);
      return 'text' in token ? token.text : '';
    })
    .join('');
}

/** In what a link or an image shows, a bracket before a digit: what a citation looks like. */
const BRACKETED_DIGIT = /\[\s*\p{N}/u;

/** Combining marks and format characters: they change nothing to what a number looks like. */
const MARKS = /[\p{M}\p{Cf}]/gu;

/** Text as the owner reads it: compatibility forms folded (full width…), marks left out. */
function plainText(text: string): string {
  return text.normalize('NFKC').replace(MARKS, '');
}

/**
 * Whether the text a link shows looks like a citation: no letter but a digit (`1`, `(1)`,
 * `2 102 650`, a keycap), or a bracket before a digit (`voir [1]`). Raw HTML counts, as the app
 * shows it. Such a link never keeps its address: `renumberCitations` turns it into its text, and
 * the app shows it as text.
 */
export function looksLikeCitation(linkText: string): boolean {
  const plain = plainText(linkText);
  return BRACKETED_DIGIT.test(plain) || (/\p{N}/u.test(plain) && !/\p{L}/u.test(plain));
}

/**
 * Whether the renderer shows the rewritten text as it should: no reference definition, so no
 * reference link; no link that reads as a citation, its address chosen by the model, nor any
 * image; and, in the text it shows, exactly the citations written, in order. The app decodes the
 * character references of a text token: `&lsqb;1&rsqb;` shows as `[1]`, so what it shows is read.
 */
function rendersSafely(text: string, written: readonly number[]): boolean {
  const tokens = markdown.lexer(text);
  const found: number[] = [];
  const safe = (list: Token[]): boolean =>
    list.every((generic) => {
      const token = generic as MarkedToken;
      // An autolink or a bare address shows its address.
      if (token.type === 'link' && !token.raw.startsWith('[')) return true;
      if (token.type === 'link') {
        return !looksLikeCitation(shownText(token.tokens)) && safe(token.tokens);
      }
      // The app shows the text of an image in brackets: a lone number is no citation there.
      if (token.type === 'image') {
        return !BRACKETED_DIGIT.test(plainText(shownText(token.tokens)));
      }
      if (token.type === 'text' && token.tokens === undefined) {
        for (const { numbers } of findCitations(shownTextOf(token))) found.push(...numbers);
        return true;
      }
      return UNREAD.has(token.type) || safe(childrenOf(token));
    });
  return (
    Object.keys(tokens.links).length === 0 && safe(tokens) && String(found) === String(written)
  );
}

/** A bracket written as an HTML entity, which the renderer decodes. */
const BRACKET_ENTITY = /&(?:#0*9[13]|#[xX]0*5[bBdD]|[lr]brack|[lr]sqb);/g;

/**
 * Every bracket escaped, one already escaped aside, and brackets written as entities turned
 * into escaped brackets first: nothing can be a link, a definition or a citation.
 */
function inert(text: string): string {
  let result = '';
  let backslashes = 0;
  const decoded = text.replace(BRACKET_ENTITY, (entity) =>
    /^&(?:#0*91|#[xX]0*5[bB]|lbrack|lsqb);$/.test(entity) ? '[' : ']',
  );
  for (const char of decoded) {
    if ((char === '[' || char === ']') && backslashes % 2 === 0) result += '\\';
    backslashes = char === '\\' ? backslashes + 1 : 0;
    result += char;
  }
  return result;
}

/**
 * Keeps the sources the text cites, web pages and conversations alike, renumbered 1, 2, 3… in the
 * order the text first cites them, and rewrites the text with those numbers. The server applies it
 * when a reply stops, the app while it streams; applying it again changes nothing.
 *
 * The text is read as the app's Markdown renderer reads it (marked), so that the server and the
 * app find the same citations:
 * - a citation is `[n]` or a group `[n, m]` (rewritten `[n][m]`, `findCitations`) in rendered
 *   text, bold, a list, a quote, a heading or a table included;
 * - code, raw HTML, autolinks, bare addresses and the address of a link are left as written,
 *   and cite nothing; so is an escaped `\[n]`; a citation in the text of an image is dropped;
 * - a link whose text holds citations is replaced by them: its address, chosen by the model,
 *   never reaches a citation (`[1](https://…)`, `[1][x]`, `[[1]](https://…)`);
 * - every reference definition (`[x]: https://…`) is dropped, so no citation can turn into a
 *   link to an address the model wrote;
 * - a number without a source is neutralized, escaped as `\[n]`: it stays text, and can never
 *   point to a real source once the others are renumbered (a group without any source is
 *   escaped whole: `\[2020, 2024]`).
 *
 * Line ends come back as `\n`. The result is read again as the renderer would: if anything in it
 * could still mislead (a link that reads as a citation, a definition, a citation it did not
 * write), or if the text cannot be read at all (nested too deeply), every bracket of the text is
 * escaped instead, and it cites nothing.
 */
export function renumberCitations<S extends ReplySource>(
  text: string,
  sources: readonly S[],
): CitedText<S> {
  const normalized = text.replace(LINE_END, '\n');
  try {
    const rewritten = rewrite(normalized, sources);
    if (rewritten !== undefined && rendersSafely(rewritten.text, rewritten.written)) {
      return { text: rewritten.text, sources: rewritten.sources };
    }
  } catch {
    // Nested too deeply for the lexer, whose stack overflows: nothing in it can be trusted.
  }
  return { text: inert(normalized), sources: [] };
}
