import { findCitations, isWebSource, type ReplySource } from '@murphy/shared';

/**
 * A final « Sources » section the model wrote although the app already shows the cited sources
 * under the reply (#229): hidden when it only repeats them, kept as soon as it says anything else.
 */

/** A line of the text: what it holds, where it starts, and whether a block of code holds it. */
interface Line {
  text: string;
  start: number;
  inCode: boolean;
}

/** What may stand around a title: spaces, no-break ones included. */
const SPACES = '[ \\t\\u00a0\\u202f]*';

/** The start of a line that may open a title: up to 3 spaces, then an ATX heading's marks. */
const TITLE_START = /^ {0,3}(?:#{1,6}[ \t]+)?/;

/** The emphasis around a title: `**`, `__`, `*`, `_`, `***`. */
const EMPHASIS = /^[*_]{0,3}/;

/** The word of a title: « Sources », « Source », « Références », « Référence ». */
const TITLE_WORD = /^(?:sources?|r[ée]f[ée]rences?)/iu;

/** What follows the word of a title: its colon, its emphasis closed, a colon after it. */
const TITLE_END = new RegExp(`^${SPACES}(:?)${SPACES}[*_]{0,3}${SPACES}(:?)${SPACES}`);

/** The closing marks of an ATX heading. */
const CLOSING_HASHES = /^#*[ \t]*$/;

/** A thematic break: `---`, `***`, `___`, spaced or not. */
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

/** What a thematic break or a bullet looks like while it is being written. */
const RULE_IN_PROGRESS = /^ {0,3}[-*_][-*_ \t]*$/;

/** A fence opening or closing a block of code. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** The marks of a list item or a quote before an entry of the section. */
const ENTRY_MARKS = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?/;

/** A Markdown link or image, its address apart. */
const LINK = /(!?)\[([^\]]*)\]\([ \t]*<?([^)\s>]*)>?(?:[ \t]+(?:"[^"]*"|'[^']*'))?[ \t]*\)/g;

/** An address between angle brackets. */
const AUTOLINK = /<(https?:\/\/[^>\s]+)>/gi;

/** A bare address. */
const BARE_URL = /https?:\/\/[^\s<>()[\]]+/gi;

/** What may end a sentence after a bare address, not part of it. */
const TRAILING_PUNCTUATION = /[.,;:!?'"*_»]+$/;

/** A citation escaped by the renumbering: its number has no source. */
const ESCAPED_CITATION = /\\\[\s*\d/;

/** What parts two words. */
const NOT_WORD = /[^\p{L}\p{N}]+/u;

/** The words a line of sources uses around the names of the sources, folded. */
const LINKING_WORDS: ReadonlySet<string> = new Set([
  'a',
  'au',
  'aux',
  'article',
  'conversation',
  'conversations',
  'd',
  'dans',
  'de',
  'des',
  'discussion',
  'discussions',
  'du',
  'en',
  'et',
  'internet',
  'l',
  'la',
  'le',
  'les',
  'lien',
  'n',
  'no',
  'numero',
  'ou',
  'page',
  'par',
  'pour',
  'site',
  'source',
  'sources',
  'sur',
  'titre',
  'un',
  'une',
  'via',
  'voir',
  'web',
]);

/** Parts of a host name too common to name a site. */
const COMMON_LABELS: ReadonlySet<string> = new Set(['www', 'com', 'org', 'net', 'fr']);

/** The shortest word read as part of a site's name (« monde » in « lemonde »). */
const MIN_NAME_PART = 3;

/** Lower case, without accents. */
function fold(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

function wordsOf(text: string): string[] {
  return fold(text)
    .split(NOT_WORD)
    .filter((word) => word !== '');
}

/** An address as compared: no scheme, no `www.`, no fragment, no slash at the end. */
function comparable(url: string): string {
  return fold(url)
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/#.*$/, '')
    .replace(/\/+$/, '');
}

function hostOf(url: string): string {
  return /^https?:\/\/([^/?#:]+)/i.exec(url)?.[1] ?? '';
}

/** What the displayed sources let a line of sources say. */
interface Known {
  numbers: ReadonlySet<number>;
  urls: ReadonlySet<string>;
  /** The words of their titles, sites and addresses. */
  words: ReadonlySet<string>;
  /** The names of their sites (`lemonde`), which a line may cut into words (« Le Monde »). */
  names: readonly string[];
}

function knownOf(sources: readonly ReplySource[]): Known {
  const words = new Set<string>();
  const urls = new Set<string>();
  const names = new Set<string>();
  for (const source of sources) {
    for (const word of wordsOf(source.title ?? '')) words.add(word);
    if (!isWebSource(source)) continue;
    urls.add(comparable(source.url));
    for (const word of [...wordsOf(source.site), ...wordsOf(source.url)]) words.add(word);
    for (const label of wordsOf(`${source.site} ${hostOf(source.url)}`)) {
      if (label.length >= MIN_NAME_PART && !COMMON_LABELS.has(label)) names.add(label);
    }
  }
  return { numbers: new Set(sources.map(({ number }) => number)), urls, words, names: [...names] };
}

/**
 * Whether an entry of the section only repeats displayed sources: its citations, links and
 * addresses all name one, and its words are those of their titles, sites and addresses, or the
 * few words that link them. An empty entry, or a mere mark, repeats nothing new either.
 */
function repeatsSources(entry: string, known: Known): boolean {
  if (ESCAPED_CITATION.test(entry)) return false;
  // The addresses it links to; an image never repeats a source.
  const urls: string[] = [];
  let images = 0;
  const rest = entry
    .replace(ENTRY_MARKS, '')
    .replace(LINK, (_link, image: string, label: string, url: string) => {
      if (image !== '') images += 1;
      urls.push(url);
      return ` ${label} `;
    })
    .replace(AUTOLINK, (_link, url: string) => {
      urls.push(url);
      return ' ';
    })
    .replace(BARE_URL, (url) => {
      urls.push(url.replace(TRAILING_PUNCTUATION, ''));
      return ' ';
    });
  if (images > 0 || !urls.every((url) => known.urls.has(comparable(url)))) return false;
  let words = '';
  let shownUpTo = 0;
  for (const { start, end, numbers } of findCitations(rest)) {
    if (!numbers.every((number) => known.numbers.has(number))) return false;
    words += `${rest.slice(shownUpTo, start)} `;
    shownUpTo = end;
  }
  words += rest.slice(shownUpTo);
  return wordsOf(words).every(
    (word) =>
      LINKING_WORDS.has(word) ||
      known.words.has(word) ||
      (word.length >= MIN_NAME_PART && known.names.some((name) => name.includes(word))),
  );
}

/**
 * The title of a section of sources the line is, and what follows its colon on the same line
 * (`Sources : [1], [2]`); `undefined` for any other line.
 */
function titleOf(line: string): { rest: string } | undefined {
  let rest = line.replace(TITLE_START, '').replace(EMPHASIS, '');
  const word = TITLE_WORD.exec(rest);
  if (word === null) return undefined;
  rest = rest.slice(word[0].length);
  // Always matches: each of its parts may be empty.
  const [ended = '', before = '', after = ''] = TITLE_END.exec(rest) ?? [];
  const colon = before !== '' || after !== '';
  rest = rest.slice(ended.length);
  if (CLOSING_HASHES.test(rest)) return { rest: '' };
  // « Sources d'énergie » goes on: only a colon opens what follows.
  return colon ? { rest } : undefined;
}

/** Whether a line being written may still become the title of a section, or a break before it. */
function mayBecomeTitle(line: string): boolean {
  if (RULE_IN_PROGRESS.test(line) || titleOf(line) !== undefined) return true;
  const start = fold(line.replace(/^ {0,3}#{0,6}[ \t]*/, '').replace(EMPHASIS, ''));
  return ['sources', 'references'].some((title) => title.startsWith(start));
}

/** Whether a fence closes the block of code `opening` opened: same character, as long at least. */
function closes(mark: string | undefined, opening: string): boolean {
  return mark !== undefined && mark.startsWith(opening.charAt(0)) && mark.length >= opening.length;
}

function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  let fence: string | undefined;
  let start = 0;
  for (const line of text.split('\n')) {
    const mark = FENCE.exec(line)?.[1];
    const inCode = fence !== undefined || mark !== undefined;
    if (fence === undefined && mark !== undefined) {
      fence = mark;
    } else if (fence !== undefined && closes(mark, fence)) {
      fence = undefined;
    }
    lines.push({ text: line, start, inCode });
    start += line.length + 1;
  }
  return lines;
}

function isBlank(line: Line | undefined): boolean {
  return line === undefined || line.text.trim() === '';
}

/**
 * The text without what starts on line `index`, nor a thematic break standing apart just before
 * it; the text as it is when nothing would remain before, or nothing but spaces would go.
 */
function cutAt(text: string, lines: readonly Line[], index: number): string {
  let from = index;
  let before = index - 1;
  while (before >= 0 && isBlank(lines[before])) before -= 1;
  const rule = lines[before];
  if (rule !== undefined && !rule.inCode && RULE.test(rule.text) && isBlank(lines[before - 1])) {
    from = before;
  }
  const start = lines[from]?.start ?? text.length;
  const kept = text.slice(0, start);
  if (kept.trim() === '' || text.slice(start).trim() === '') return text;
  return kept.trimEnd();
}

/**
 * The text of a reply as the app shows it: without its final section of sources (« Sources : »,
 * « **Sources** », « ## Références »…) when it only repeats sources the app already shows under
 * the reply, and the thematic break that sets it apart. A section that says anything else (a link
 * to another page, a sentence, a number without a source) is kept, and the rest of the reply is
 * never touched.
 *
 * While the reply is still coming (`complete` false), its last line is not read yet: in a section
 * that repeats the sources so far it stays hidden, and a line that may still become the title of
 * one (`S`, `**Sour`, `---`) waits too. What shows thus never goes away again: at worst a section
 * shows once it says something new.
 */
export function withoutRepeatedSources(
  text: string,
  sources: readonly ReplySource[],
  complete: boolean,
): string {
  if (sources.length === 0) return text;
  const lines = linesOf(text);
  const read = complete ? lines.length : lines.length - 1;
  const known = knownOf(sources);
  for (let index = read - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (line === undefined || line.inCode) continue;
    const title = titleOf(line.text);
    if (title === undefined) continue;
    const entries = [title.rest, ...lines.slice(index + 1, read).map((entry) => entry.text)];
    const inCode = lines.slice(index + 1, read).some((entry) => entry.inCode);
    if (!inCode && entries.every((entry) => repeatsSources(entry, known))) {
      return cutAt(text, lines, index);
    }
    break;
  }
  const last = lines[lines.length - 1];
  if (!complete && last !== undefined && !last.inCode && mayBecomeTitle(last.text)) {
    return cutAt(text, lines, lines.length - 1);
  }
  return text;
}
