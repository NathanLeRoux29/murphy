import { Marked, type Token, type Tokens } from 'marked';
import { cleanLine } from './text';
import { MAX_SPEECH_CHARS } from './voice';

/**
 * About how many characters `speechChunks` puts in each piece: one or a few sentences, which the
 * server reads in about a second, while the app plays the piece before.
 */
export const SPEECH_CHUNK_TARGET = 200;

/** Read as the app's renderer reads it (react-native-marked, GitHub's Markdown). */
const markdown = new Marked({ gfm: true });

/** A citation of the sources, `[1]` or `[2, 3]`, with the spaces before it. */
const CITATION = /\s*\[\d{1,9}(?:[ \t]*,[ \t]*\d{1,9})*\]/g;

/**
 * The named entities a model may write, which marked leaves as written (it decodes the numeric
 * ones itself); the others stay as written.
 */
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};
const NAMED_ENTITY = /&([a-z]+);/gi;

function decodeEntities(text: string): string {
  return text.replace(
    NAMED_ENTITY,
    (written, name: string): string => NAMED_ENTITIES[name.toLowerCase()] ?? written,
  );
}

/** The words of inline tokens: links give their text, addresses, images and HTML nothing. */
function inlineText(tokens: readonly Token[]): string {
  return tokens.map(inlineTokenText).join('');
}

function inlineTokenText(token: Token): string {
  switch (token.type) {
    case 'text':
    case 'escape':
    case 'codespan':
      return (token as Tokens.Text).text;
    case 'link':
      // An autolink or a bare address shows its address: nothing to read.
      return token.raw.startsWith('[') ? inlineText((token as Tokens.Link).tokens) : '';
    case 'strong':
    case 'em':
    case 'del':
      return inlineText((token as Tokens.Strong).tokens);
    case 'br':
      return ' ';
    default:
      // Images, raw HTML, checkboxes: nothing to read.
      return '';
  }
}

/** The pieces of text a reader would see apart: paragraphs, headings, list items, in order. */
function blocksOf(tokens: readonly Token[], blocks: string[] = []): string[] {
  for (const token of tokens) {
    switch (token.type) {
      // A tight list item holds a `text` block, with its inline tokens as a paragraph.
      case 'paragraph':
      case 'heading':
      case 'text':
        blocks.push(inlineText((token as Tokens.Paragraph).tokens));
        break;
      case 'blockquote':
        blocksOf((token as Tokens.Blockquote).tokens, blocks);
        break;
      case 'list':
        for (const item of (token as Tokens.List).items) blocksOf(item.tokens, blocks);
        break;
      default:
        // Code, tables, raw HTML, rules, definitions: nothing to read.
        break;
    }
  }
  return blocks;
}

/** A sentence's last mark, and the closing quotes or brackets after it. */
const ENDS_A_SENTENCE = /[.!?…:;,][\s»"”’)\]]*$/u;

/** One block as one line: entities decoded, citations dropped, no space before a full stop. */
function blockLine(block: string): string {
  return cleanLine(decodeEntities(block).replace(CITATION, '')).replace(/\s+([.,…])/gu, '$1');
}

/**
 * The words that end with a full stop without ending the sentence: titles, `etc.`, `cf.`… (an
 * initial, one capital letter, is one too; a word in lower case after the full stop, too).
 */
const ABBREVIATIONS = new Set([
  'm',
  'mm',
  'mme',
  'mmes',
  'mlle',
  'mlles',
  'mr',
  'mrs',
  'ms',
  'dr',
  'pr',
  'me',
  'st',
  'ste',
  'etc',
  'cf',
  'ex',
  'p',
  'pp',
  'n',
  'no',
  'vol',
  'chap',
  'fig',
  'réf',
  'ref',
  'art',
  'av',
  'apr',
  'env',
  'tél',
  'tel',
  'bd',
  'jr',
  'sr',
  'j.-c',
]);

/** A mark that may end a sentence, the closing quotes or brackets after it, then spaces. */
const SENTENCE_END = /[.!?…]+(?:\s?[»"”’)\]])*\s+/gu;

/** Whether the text before a full stop ends with an abbreviation or an initial. */
function endsWithAbbreviation(before: string): boolean {
  const word = before.slice(before.search(/[^\s("«“‘[]*$/u));
  return /^\p{Lu}$/u.test(word) || ABBREVIATIONS.has(word.toLowerCase());
}

/** The sentences of one line. */
function sentencesOf(line: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  for (const match of line.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length;
    const next = line.slice(end);
    // The line never ends with a space (`cleanLine`): something always follows.
    if (/^\p{Ll}/u.test(next)) continue;
    const mark = match[0].trimEnd();
    if (/^\.(?!\.)/u.test(mark) && endsWithAbbreviation(line.slice(start, match.index))) continue;
    sentences.push(line.slice(start, end).trimEnd());
    start = end;
  }
  // Never empty: a cut is always followed by the rest of the line.
  sentences.push(line.slice(start));
  return sentences;
}

/**
 * The sentences of a reply, as they are read aloud: the Markdown left out (marks, code, tables,
 * images, HTML, addresses and citations; a link gives its text), a heading or a list item ended as
 * a sentence, and the text cut after `.`, `?`, `!` and `…`, never after an abbreviation (`M.`,
 * `etc.`), an initial, nor before a word in lower case. A number never holds a cut: `3.5` has no
 * space after its point, and `10 h 30` no full stop.
 */
export function speechSentences(text: string): string[] {
  const sentences: string[] = [];
  for (const block of blocksOf(markdown.lexer(text))) {
    const line = blockLine(block);
    if (line === '') continue;
    const ended = ENDS_A_SENTENCE.test(line) ? line : `${line}.`;
    sentences.push(...sentencesOf(ended));
  }
  return sentences;
}

/** Stands for a space no cut may take: control characters never reach here (`cleanLine`). */
const GLUE = '\u0000';

/** The spaces of `10 h 30`, `10 h` and of a number in groups (`12 500`). */
function glued(piece: string): string {
  return piece
    .replace(/(\d) h (?=\d)/gu, `$1${GLUE}h${GLUE}`)
    .replace(/(\d) (?=h\b)/gu, `$1${GLUE}`)
    .replace(/(\d) (?=\d{3}(?!\d))/gu, `$1${GLUE}`);
}

/** The pieces, joined by spaces as long as they hold within `target` characters. */
function packed(pieces: readonly string[], target: number, separator = ' '): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces) {
    if (current === '') current = piece;
    else if (current.length + separator.length + piece.length <= target) {
      current = `${current}${separator}${piece}`;
    } else {
      chunks.push(current);
      current = piece;
    }
  }
  if (current !== '') chunks.push(current);
  return chunks;
}

/** A word longer than `target`, cut every `target` characters, never inside a surrogate pair. */
function sliced(word: string, target: number): string[] {
  const slices: string[] = [];
  let rest = word;
  while (rest.length > target) {
    let cut = /[\ud800-\udbff]/u.test(rest.charAt(target - 1)) ? target - 1 : target;
    // A target of 1 on an emoji: the pair whole, a little past the target, rather than no cut.
    if (cut === 0) cut = 2;
    slices.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  slices.push(rest);
  return slices;
}

/** A piece too long cut between its words (`10 h 30` and `12 500` kept whole). */
function byWords(piece: string, target: number): string[] {
  const words = glued(piece)
    .split(' ')
    .flatMap((word) => (word.length > target ? sliced(word, target) : [word]));
  return packed(words, target).map((chunk) => chunk.replaceAll(GLUE, ' '));
}

/** A sentence too long cut after its commas, semicolons and colons first, then between words. */
function bySentenceParts(sentence: string, target: number): string[] {
  const parts = sentence
    .split(/(?<=[,;:])\s+/u)
    .flatMap((part) => (part.length > target ? byWords(part, target) : [part]));
  return packed(parts, target);
}

/**
 * Sentences already cut (`speechSentences`) in pieces to read aloud, in order: whole sentences
 * grouped up to about `target` characters (200), a longer sentence cut after its commas, then
 * between its words. A piece never passes `MAX_SPEECH_CHARS`, what `POST /voice/speech` takes.
 * The hands-free mode gives the sentences of a reply as they come (#521).
 */
export function sentenceChunks(
  sentences: readonly string[],
  options: { target?: number } = {},
): string[] {
  const target = Math.max(1, Math.min(options.target ?? SPEECH_CHUNK_TARGET, MAX_SPEECH_CHARS));
  const pieces = sentences.flatMap((sentence) =>
    sentence.length > target ? bySentenceParts(sentence, target) : [sentence],
  );
  return packed(pieces, target);
}

/** The text of a reply in pieces to read aloud, in order: `sentenceChunks` of its sentences. */
export function speechChunks(text: string, options: { target?: number } = {}): string[] {
  return sentenceChunks(speechSentences(text), options);
}
