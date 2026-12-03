import { MAX_SOURCES, sourceSchema } from '@murphy/shared';
import type { JSONValue } from 'ai';
import { object, string } from 'zod';

import type { PageReader, PageResult } from '../web/pageReader.js';
import { readableSite, sameSite } from '../web/site.js';
import { shortened } from './labels.js';
import type { ToolDefinition, ToolLabels } from './registry.js';
import { MAX_RESULTS, type SearchResult, type SearchService } from './searxng.js';
import { MAX_PAGE_READS_PER_REPLY, MAX_SEARCHES_PER_REPLY } from './sources.js';
import { ANSWER_WITH_WHAT_WAS_FOUND, readPageOrFailure, UNTRUSTED } from './webOutput.js';

/** The longest query, in characters, once trimmed. */
const MAX_QUERY_LENGTH = 200;

/** How much of the query the bubbles show: their closing quote stays within the label's bounds. */
const LABEL_QUERY_LENGTH = 60;

/** How many of the best results each search reads in full, side by side. */
const PAGES_READ_PER_SEARCH = 2;

/** The tool's name, as the model calls it: the system instructions follow whether it is offered. */
export const WEB_SEARCH_TOOL_NAME = 'web_search';

/** What the tool runs on: injected, so that tests and the e2e server never reach the network. */
export interface WebSearchServices {
  search: SearchService;
  reader: PageReader;
}

/**
 * Every "other" character (control, format such as bidi overrides or zero-width, lone surrogate,
 * private use, unassigned), and the line and paragraph separators.
 */
const INVISIBLE = /[\p{C}\p{Zl}\p{Zp}]/u;

// One line of visible text: the query ends up in the bubble labels. A refinement, not a regex: a
// regex would reach the model's JSON Schema as a `pattern` some providers reject.
const parameters = object({
  query: string()
    .trim()
    .min(1)
    .max(MAX_QUERY_LENGTH)
    .refine((query) => !INVISIBLE.test(query)),
});

function queryOf(args: unknown): string {
  return parameters.parse(args).query;
}

/** The wordings of the bubbles, around the query as they show it: « crêpes ». */
function searchLabels(args: unknown): ToolLabels[] {
  const q = `« ${shortened(queryOf(args), LABEL_QUERY_LENGTH)} »`;
  return [
    {
      running: `feuillette le web pour ${q}`,
      done: `a feuilleté le web pour ${q}`,
      failed: `n'a pas pu feuilleter le web pour ${q}`,
    },
    {
      running: `fouille internet à la recherche de ${q}`,
      done: `a fouillé internet à la recherche de ${q}`,
      failed: `n'a pas pu fouiller internet à la recherche de ${q}`,
    },
    {
      running: `part à la chasse aux infos sur ${q}`,
      done: `est revenu de la chasse aux infos sur ${q}`,
      failed: `n'a pas pu partir à la chasse aux infos sur ${q}`,
    },
    {
      running: `furète sur le web pour ${q}`,
      done: `a fureté sur le web pour ${q}`,
      failed: `n'a pas pu fureter sur le web pour ${q}`,
    },
    {
      running: `mène l'enquête en ligne sur ${q}`,
      done: `a mené l'enquête en ligne sur ${q}`,
      failed: `n'a pas pu mener l'enquête en ligne sur ${q}`,
    },
  ];
}

// For the model, which may relay them: fixed, without any detail of the failure.
const UNAVAILABLE = 'Web search unavailable.';
const SEARCH_LIMIT =
  `Search limit reached: ${String(MAX_SEARCHES_PER_REPLY)} searches per reply. ` +
  ANSWER_WITH_WHAT_WAS_FOUND;
const NO_PAGE_READS_LEFT =
  `This reply has used up its ${String(MAX_PAGE_READS_PER_REPLY)} page reads: ` +
  'the sources not read only have their snippet.';

function sourcesFull(dropped: number): string {
  return `This reply has all its ${String(MAX_SOURCES)} sources. Results left out: ${String(dropped)}.`;
}

function notShowable(dropped: number): string {
  return (
    'Results left out because the app cannot show their title or address: ' + `${String(dropped)}.`
  );
}

/** A result kept for the model: numbered in the reply's sources. */
interface NumberedResult {
  number: number;
  site: string;
  result: SearchResult;
}

/** One source as the model gets it: what the page says sits in `untrustedContent`. */
function toSource(
  { number, site, result }: NumberedResult,
  page: { text: string; truncated: boolean } | undefined,
  readEarlier: boolean,
): JSONValue {
  const { title, url, snippet } = result;
  if (page !== undefined) {
    return {
      number,
      site,
      url,
      untrustedContent: { title, pageText: page.text },
      ...(page.truncated ? { truncated: true } : {}),
    };
  }
  return {
    number,
    site,
    url,
    untrustedContent: { title, snippet },
    ...(readEarlier ? { readEarlier: true } : {}),
  };
}

export function createWebSearchTool(services: WebSearchServices): ToolDefinition {
  return {
    name: WEB_SEARCH_TOOL_NAME,
    description:
      `Search the web. Gives up to ${String(MAX_RESULTS)} sources, each with a number to cite ` +
      `as [n], its site and its url. The text of the ${String(PAGES_READ_PER_SEARCH)} best ` +
      "pages is in pageText; the other sources only have the search engine's snippet, and " +
      'readEarlier marks a page whose text an earlier search of this reply already gave. ' +
      `${UNTRUSTED} One reply may search ${String(MAX_SEARCHES_PER_REPLY)} times and read ` +
      `${String(MAX_PAGE_READS_PER_REPLY)} pages at most.`,
    parameters,
    kind: 'read',
    labels: searchLabels,
    async execute(args, { signal, sources }) {
      // A refusal of the tool, not a breakdown: the bubble shows it as done.
      if (!sources.takeSearch()) return { ok: false, error: SEARCH_LIMIT };
      let results: SearchResult[];
      try {
        results = await services.search.search(queryOf(args), signal);
      } catch {
        // An abort lands here too: the registry has already ended the call as interrupted.
        return { ok: false, error: UNAVAILABLE, outage: true };
      }
      // A result left without a number could not be cited: the reply has all its sources, or
      // the shared schema refuses it (a title or an address the app cannot show).
      let unshowable = 0;
      const numbered = results.flatMap((result): NumberedResult[] => {
        const site = readableSite(result.url);
        const source = { url: result.url, title: result.title, site };
        const number = sources.addSearchResult(source);
        if (number !== undefined) return [{ number, site, result }];
        if (!sourceSchema.safeParse({ ...source, number: 1 }).success) unshowable += 1;
        return [];
      });
      const full = results.length - numbered.length - unshowable;
      // Pages whose text the reply already has: never read again, never paid for again.
      const readEarlier = new Set(
        numbered
          .filter(({ result }) => sources.hasReadPage(result.url))
          .map(({ number }) => number),
      );
      // The best results not read yet, each read counted in the reply's budget; a page read then
      // discarded earlier in the reply, or one another tool is reading, keeps its snippet. All
      // started before any is awaited: the pages are read side by side.
      const reads: { entry: NumberedResult; read: Promise<PageResult> }[] = [];
      let outOfReads = false;
      for (const entry of numbered.slice(0, PAGES_READ_PER_SEARCH)) {
        const { url } = entry.result;
        if (readEarlier.has(entry.number) || sources.hasDiscardedPage(url)) continue;
        if (sources.isReadingPage(url)) continue;
        if (!sources.takePageRead()) {
          outOfReads = true;
          break;
        }
        // Numbered, and not being read: the read always starts.
        sources.startPageRead(url);
        reads.push({ entry, read: readPageOrFailure(services.reader, url, signal) });
      }
      const pages = new Map<number, { text: string; truncated: boolean }>();
      for (const { entry, read } of reads) {
        const { url } = entry.result;
        const page = await read;
        if (page.ok) {
          // After redirects to another site, the text is not what the source's site promises.
          if (sameSite(url, page.page.site)) {
            sources.markPageRead(url);
            pages.set(entry.number, page.page);
          } else {
            sources.markPageDiscarded(url);
          }
        }
        sources.endPageRead(url);
      }
      const notes = [
        ...(outOfReads ? [NO_PAGE_READS_LEFT] : []),
        ...(full > 0 ? [sourcesFull(full)] : []),
        ...(unshowable > 0 ? [notShowable(unshowable)] : []),
      ];
      return {
        ok: true,
        value: {
          notice: UNTRUSTED,
          sources: numbered.map((entry) =>
            toSource(entry, pages.get(entry.number), readEarlier.has(entry.number)),
          ),
          ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
        },
      };
    },
  };
}
