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

/** A heading: a section that holds one goes on with the reply. */
const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;

/** A thematic break: `---`, `***`, `___`, spaced or not. */
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

/** What a thematic break or a bullet looks like while it is being written. */
const RULE_IN_PROGRESS = /^ {0,3}[-*_][-*_ \t]*$/;

/** A fence opening or closing a block of code. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** The marks of a list item or a quote before an entry of the section. */
const ENTRY_MARKS = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?/;

/**
 * A Markdown link or image, its address apart. Its text holds no `[`, so that a line full of them
 * is read in linear time (a citation in a link is already rewritten by `renumberCitations`).
 */
const LINK =
  /(!?)\[([^[\]\n]{0,500})\]\([ \t]*<?([^)\s>]{0,2100})>?(?:[ \t]+(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'))?[ \t]*\)/g;

/** An address written out: the pill never shows one, the owner may have asked for it. */
const ADDRESS = /https?:\/\//i;

/** A citation escaped by the renumbering: its number has no source. */
const ESCAPED_CITATION = /\\\[\s*\d/;

/**
 * The longest entry read, in characters and in words: a title and a link to its page fit. A
 * longer one says something else, and its expressions stay cheap.
 */
const MAX_ENTRY_LENGTH = 3000;
const MAX_ENTRY_WORDS = 60;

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

/** The most words a site's name is cut into (« Météo-France », « Le Monde »). */
const MAX_NAME_WORDS = 4;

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
  let result = fold(url)
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/#.*$/, '');
  while (result.endsWith('/')) result = result.slice(0, -1);
  return result;
}

function hostOf(url: string): string {
  return /^https?:\/\/([^/?#:]+)/i.exec(url)?.[1] ?? '';
}

/** What the sources cited in the text shown let a line of sources say. */
interface Known {
  numbers: ReadonlySet<number>;
  urls: ReadonlySet<string>;
  /** The words of their titles, sites and addresses. */
  words: ReadonlySet<string>;
  /** The names of their sites (`lemonde`), which a line may cut into words (« Le Monde »). */
  names: ReadonlySet<string>;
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
    // The labels of the host name whole: `meteofrance`, not cut at its hyphens.
    for (const label of fold(`${source.site}.${hostOf(source.url)}`).split('.')) {
      if (!COMMON_LABELS.has(label)) names.add(label.replace(/[^\p{L}\p{N}]+/gu, ''));
    }
  }
  return { numbers: new Set(sources.map(({ number }) => number)), urls, words, names };
}

/**
 * An entry with its marks of list or quote off, `undefined` if it can never repeat sources
 * whatever the sources: too long, a heading, an image, an address written out, a citation
 * without a source. Read while the reply comes, before the sources it cites are all known.
 */
function entryShape(entry: string): string | undefined {
  if (entry.length > MAX_ENTRY_LENGTH || HEADING.test(entry)) return undefined;
  if (ESCAPED_CITATION.test(entry)) return undefined;
  const rest = entry.replace(ENTRY_MARKS, '');
  const links = [...rest.matchAll(LINK)];
  if (links.some(([, mark]) => mark !== '')) return undefined;
  // What the entry shows: the addresses of its links aside, none must stand written out.
  const shown = rest.replace(LINK, ' $2 ');
  if (ADDRESS.test(shown) || wordsOf(shown).length > MAX_ENTRY_WORDS) return undefined;
  return rest;
}

/** How the words of an entry stand against the sources. */
interface Reading {
  /** All are those of the sources, their names cut into words, or linking ones. */
  only: boolean;
  /** One of them at least names a site of the sources (`lemonde`, « Le Monde »). */
  site: boolean;
  /** All are linking ones (`N°`, « Source »): the entry says nothing. */
  linking: boolean;
}

function readWords(words: readonly string[], known: Known): Reading {
  let site = false;
  let linking = true;
  for (let at = 0; at < words.length;) {
    const word = words[at] ?? '';
    let next = at + 1;
    // A site's name, whole or cut into words: « lemonde », « Le Monde », « Météo France ».
    for (let end = Math.min(words.length, at + MAX_NAME_WORDS); end > at; end -= 1) {
      if (known.names.has(words.slice(at, end).join(''))) {
        next = end;
        site = true;
        break;
      }
    }
    if (next === at + 1 && !known.names.has(word)) {
      if (!LINKING_WORDS.has(word)) linking = false;
      if (!LINKING_WORDS.has(word) && !known.words.has(word)) {
        return { only: false, site, linking: false };
      }
    } else {
      linking = false;
    }
    at = next;
  }
  return { only: true, site, linking };
}

/**
 * Whether an entry of the section only repeats sources the text shown cites (`cited`): its
 * citations and links all name one of them, a line of a list one at most (`single`), and its words
 * are those of their titles, sites and addresses, or the few words that link them; an entry that
 * names none by number or link may name them by their words. An empty entry, or a mere mark,
 * repeats nothing new either.
 */
function repeatsSources(entry: string, cited: readonly ReplySource[], single: boolean): boolean {
  const rest = entryShape(entry);
  if (rest === undefined) return false;
  const named = new Set<ReplySource>();
  const urls: string[] = [];
  const shown = rest.replace(LINK, (_link, _mark, label: string, url: string) => {
    urls.push(comparable(url));
    return ` ${label} `;
  });
  for (const url of urls) {
    const source = cited.find((item) => isWebSource(item) && comparable(item.url) === url);
    if (source === undefined) return false;
    named.add(source);
  }
  let words = '';
  let shownUpTo = 0;
  for (const { start, end, numbers } of findCitations(shown)) {
    for (const number of numbers) {
      const source = cited.find((item) => item.number === number);
      if (source === undefined) return false;
      named.add(source);
    }
    words += `${shown.slice(shownUpTo, start)} `;
    shownUpTo = end;
  }
  words += shown.slice(shownUpTo);
  if (single && named.size > 1) return false;
  if (named.size > 0) return readWords(wordsOf(words), knownOf([...named])).only;
  // Named by its words only: the name of a site must be among them, the words of the titles and
  // the addresses come only in addition (« Poissons gras » is no source, even in an address).
  const reading = readWords(wordsOf(words), knownOf(cited));
  return reading.linking || (reading.only && reading.site);
}

/** An item of a list: a bullet, a number, a row of a table, or a line opened by a citation. */
const LIST_ITEM = /^ {0,3}(?:(?:[-*+]|\d{1,9}[.)])[ \t]|\||\[\d)/;

/** What an item of a list looks like while its first characters are being written. */
const LIST_ITEM_START = /^ {0,3}(?:[-*+]|\d{1,9}[.)]?|\[)$/;

/** Whether a line is an item of a list, or may still become one while it is being written. */
function isListItem(line: string, written: boolean): boolean {
  if (LIST_ITEM.test(line)) return true;
  return !written && LIST_ITEM_START.test(line);
}

/**
 * Whether the lines under a title are laid out as a list of sources: one entry per line, the title
 * itself one when a colon opens it (`Sources : [1]`). A blank line may only part a title alone
 * and an item of a list, or two items: a paragraph after it goes on with the reply. `writing` is the line being written, if any.
 */
function laidOutAsList(rest: string, body: readonly Line[], writing: string | undefined): boolean {
  let previous: string | undefined = rest.trim() === '' ? undefined : rest;
  let blank = false;
  const lines = [...body.map(({ text }) => ({ text, written: true }))];
  if (writing !== undefined) lines.push({ text: writing, written: false });
  for (const { text, written } of lines) {
    if (text.trim() === '') {
      blank = true;
      continue;
    }
    // Under a title alone, only an item of a list may come after a blank line; after an entry,
    // only an item after another.
    if (blank && previous === undefined && !isListItem(text, written)) return false;
    if (blank && previous !== undefined) {
      const items = previous !== rest && isListItem(previous, true) && isListItem(text, written);
      if (!items) return false;
    }
    previous = text;
    blank = false;
  }
  return true;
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

/**
 * Whether a line being written may still become the title of a section, or a break or a blank
 * line before it.
 */
function mayBecomeTitle(line: string): boolean {
  if (line.trim() === '' || RULE_IN_PROGRESS.test(line) || titleOf(line) !== undefined) {
    return true;
  }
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

/** Where what starts on line `index` goes from: a thematic break standing apart just before goes. */
function cutStart(lines: readonly Line[], index: number): number {
  let from = index;
  let before = index - 1;
  while (before >= 0 && isBlank(lines[before])) before -= 1;
  const rule = lines[before];
  if (rule !== undefined && !rule.inCode && RULE.test(rule.text) && isBlank(lines[before - 1])) {
    from = before;
  }
  return lines[from]?.start ?? 0;
}

/** The text up to `start`; the text as it is when nothing would remain, or only spaces would go. */
function cut(text: string, start: number): string {
  const kept = text.slice(0, start);
  if (kept.trim() === '' || text.slice(start).trim() === '') return text;
  return kept.trimEnd();
}

/** The numbers the text cites. */
function citedIn(text: string): Set<number> {
  return new Set(findCitations(text).flatMap(({ numbers }) => numbers));
}

/**
 * The text of a reply as the app shows it: without its final section of sources (« Sources : »,
 * « **Sources** », « ## Références »…) when it only repeats sources the app already shows under
 * the reply and the text above already cites, nor the thematic break that sets it apart. A section
 * that says anything else (a link to another page, an address, a source the text does not cite,
 * a line of a list citing several sources by number or link, an entry without any that names no
 * site, a heading, paragraphs instead of a list) is kept, and the rest of the reply is never
 * touched. A line naming several sites by their names only repeats them: it goes.
 *
 * While the reply is still coming (`complete` false), the sources it cites are not all known yet:
 * a final section stays hidden as long as nothing in it rules it out whatever the sources, and is
 * judged once the reply has ended. Its last line is not read yet, and a line that may still become
 * the title of one (`S`, `**Sour`, `---`) waits too. What shows thus never goes away again: at
 * worst a section shows once it says something new, or once the reply has ended.
 */
export function withoutRepeatedSources(
  text: string,
  sources: readonly ReplySource[],
  complete: boolean,
): string {
  if (complete && sources.length === 0) return text;
  const lines = linesOf(text);
  const read = complete ? lines.length : lines.length - 1;
  for (let index = read - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (line === undefined || line.inCode) continue;
    const title = titleOf(line.text);
    if (title === undefined) continue;
    const body = lines.slice(index + 1, read);
    const start = cutStart(lines, index);
    const writing = complete ? undefined : lines[lines.length - 1]?.text;
    // Nothing would remain above it: the line being written may still wait.
    if (text.slice(0, start).trim() === '' || body.some((entry) => entry.inCode)) break;
    if (!laidOutAsList(title.rest, body, writing)) break;
    const entries = [title.rest, ...body.map((entry) => entry.text)];
    if (!complete) {
      if (entries.every((entry) => entryShape(entry) !== undefined)) return cut(text, start);
      break;
    }
    const numbers = citedIn(text.slice(0, start));
    const cited = sources.filter(({ number }) => numbers.has(number));
    const [inline, ...items] = entries;
    if (
      repeatsSources(inline ?? '', cited, false) &&
      items.every((entry) => repeatsSources(entry, cited, true))
    ) {
      return cut(text, start);
    }
    break;
  }
  const last = lines[lines.length - 1];
  if (!complete && last !== undefined && !last.inCode && mayBecomeTitle(last.text)) {
    return cut(text, cutStart(lines, lines.length - 1));
  }
  return text;
}
