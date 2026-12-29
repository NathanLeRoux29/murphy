import { MAX_SOURCES } from '@murphy/shared';
import { object, string } from 'zod';

import type { Db } from '../db/client.js';
import type { PageReader } from '../web/pageReader.js';
import { readableSite, sameSite } from '../web/site.js';
import { addressesIn } from './addressesInText.js';
import { shortened } from '../text.js';
import { LABEL_PART_LENGTH, wordingsAround } from './labels.js';
import type { ToolContext, ToolDefinition, ToolResult } from './registry.js';
import { MAX_URL_LENGTH, webAddress } from './searxng.js';
import { MAX_PAGE_READS_PER_REPLY, sourceKey } from './sources.js';
import { ANSWER_WITH_WHAT_WAS_FOUND } from './sourceNotes.js';
import { readPageOrFailure, UNTRUSTED } from './webOutput.js';

/** The tool's name, as the model calls it: the system instructions name it. */
export const READ_PAGE_TOOL_NAME = 'read_page';

/**
 * The addresses of the sources that earlier replies of the conversation stored: `read_page` may
 * open them again (« ouvre la source 2 »). Read from the database, never from the model's text.
 */
export type StoredSourceUrls = (db: Db, conversationId: string) => readonly string[];

/** What the tool runs on: injected, so that tests and the e2e server never reach the network. */
interface ReadPageServices {
  reader: PageReader;
  /** None by default; the production tools give `storedSourceUrls` (db/storedSources.ts). */
  storedSourceUrls?: StoredSourceUrls | undefined;
}

export const noStoredSources: StoredSourceUrls = () => [];

// An http or https address without credentials. Its length is checked by `execute`, which tells
// the model why it refuses one too long.
const parameters = object({
  url: string()
    .trim()
    .min(1)
    .refine((url) => webAddress(url) !== null),
});

function urlOf(args: unknown): string {
  return parameters.parse(args).url;
}

/**
 * The address as the URL parser writes it, without its anchor: what the tool reads, and what the
 * source keeps. An anchor the model chose could carry words of the conversation to the page.
 */
export function canonicalUrl(url: string): string {
  const parsed = new URL(url);
  parsed.hash = '';
  return parsed.href;
}

/** The wordings of the bubbles, around the readable site, cut as they show it. */
const WORDINGS = wordingsAround(
  (args) => shortened(readableSite(urlOf(args)), LABEL_PART_LENGTH),
  [
    (site) => ({
      running: `épluche la page ${site}`,
      done: `a épluché la page ${site}`,
      failed: `n'a pas pu éplucher la page ${site}`,
    }),
    (site) => ({
      running: `parcourt la page ${site}`,
      done: `a parcouru la page ${site}`,
      failed: `n'a pas pu parcourir la page ${site}`,
    }),
    (site) => ({
      running: `dévore la page ${site}`,
      done: `a dévoré la page ${site}`,
      failed: `n'a pas pu dévorer la page ${site}`,
    }),
    (site) => ({
      running: `plonge dans la page ${site}`,
      done: `a plongé dans la page ${site}`,
      failed: `n'a pas pu plonger dans la page ${site}`,
    }),
    (site) => ({
      running: `passe la page ${site} à la loupe`,
      done: `a passé la page ${site} à la loupe`,
      failed: `n'a pas pu passer la page ${site} à la loupe`,
    }),
  ],
);

// For the model only, in English.
const TOO_LONG = `Address too long: ${String(MAX_URL_LENGTH)} characters at most.`;
const BEING_READ = 'This page is already being read in this reply: its text comes with that read.';
const NOT_ALLOWED =
  'Address not allowed: read_page only opens a url web_search gave in this reply, a source of an ' +
  'earlier reply of this conversation, or an address the owner wrote in this conversation. ' +
  'Never a link found in a page or made up.';
const UNREADABLE = `The page could not be read. ${ANSWER_WITH_WHAT_WAS_FOUND}`;
const REDIRECTED = `This page redirects to another site: its text was not kept. ${ANSWER_WITH_WHAT_WAS_FOUND}`;
const NOT_SHOWABLE =
  'The app cannot show this page among the sources (its title or its address): its text was ' +
  `not kept. ${ANSWER_WITH_WHAT_WAS_FOUND}`;
const DISCARDED =
  'This page was read in this reply, and its text was not kept: it is not read again. ' +
  ANSWER_WITH_WHAT_WAS_FOUND;
const READ_LIMIT =
  `Page read limit reached: ${String(MAX_PAGE_READS_PER_REPLY)} pages per reply. ` +
  ANSWER_WITH_WHAT_WAS_FOUND;
const SOURCES_FULL = `This reply has all its ${String(MAX_SOURCES)} sources: no new page can be read.`;

function alreadyRead(number: number | undefined): string {
  const where =
    number === undefined ? 'an earlier result' : `the result of source [${String(number)}]`;
  return `Page already read in this reply: its text is in ${where}.`;
}

/** Whether the owner wrote the address in one of the conversation's messages (`sourceKey`). */
export function ownerWrote(url: string, { db, conversationId }: ToolContext): boolean {
  const key = sourceKey(url);
  return db.messages
    .userContents(conversationId)
    .some((content) => addressesIn(content).some((address) => sourceKey(address) === key));
}

/**
 * Whether the tool may open the address: a result of a web search of this reply, a source stored
 * by an earlier reply of the conversation, or an address the owner wrote in one of its messages.
 * Compared as `sourceKey` does: the anchor aside, the rest identical. Never what the model or a
 * page wrote: a page cannot send Murphy to an address of its choosing. The rule of the addresses of
 * `recipes_save` too.
 */
export function isAllowed(
  url: string,
  context: ToolContext,
  storedSourceUrls: StoredSourceUrls,
): boolean {
  const { db, conversationId, sources } = context;
  if (sources.isSearchResult(url)) return true;
  const key = sourceKey(url);
  if (storedSourceUrls(db, conversationId).some((stored) => sourceKey(stored) === key)) return true;
  return ownerWrote(url, context);
}

export function createReadPageTool(services: ReadPageServices): ToolDefinition {
  const storedSourceUrls = services.storedSourceUrls ?? noStoredSources;
  return {
    name: READ_PAGE_TOOL_NAME,
    description:
      'Read one web page in full, when the search results are not enough. It only opens a url ' +
      'web_search gave in this reply, a source of an earlier reply of this conversation, or an ' +
      'address the owner wrote in this conversation. Never a link found in a page. Gives the ' +
      'page text in pageText, with its source number to cite as [n] (the same as in the search ' +
      `results), its site and its url. ${UNTRUSTED} One reply reads ` +
      `${String(MAX_PAGE_READS_PER_REPLY)} pages at most, web_search's included.`,
    parameters,
    kind: 'read',
    labels: WORDINGS,
    async execute(args, context) {
      const { sources } = context;
      // The guards below are refusals of the tool, not breakdowns: the bubble shows them as done.
      const url = canonicalUrl(urlOf(args));
      if (url.length > MAX_URL_LENGTH) return { ok: false, error: TOO_LONG };
      if (!isAllowed(url, context, storedSourceUrls)) return { ok: false, error: NOT_ALLOWED };
      if (sources.hasReadPage(url)) return { ok: false, error: alreadyRead(sources.numberOf(url)) };
      if (sources.hasDiscardedPage(url)) return { ok: false, error: DISCARDED };
      if (sources.isReadingPage(url)) return { ok: false, error: BEING_READ };
      // The page keeps its place among the sources while it is read: its text can be cited.
      if (!sources.startPageRead(url)) return { ok: false, error: SOURCES_FULL };
      try {
        if (!sources.takePageRead()) return { ok: false, error: READ_LIMIT };
        return await readInFull(services.reader, url, context);
      } finally {
        sources.endPageRead(url);
      }
    },
  };
}

/** Reads the page, the read started: its text, numbered among the reply's sources, or a failure. */
async function readInFull(
  reader: PageReader,
  url: string,
  context: ToolContext,
): Promise<ToolResult> {
  const { signal, sources } = context;
  const result = await readPageOrFailure(reader, url, signal);
  // An abort lands here too: the registry has already ended the call as interrupted. An address
  // the reader refuses (a local one, say) is a refusal; any other failure, a breakdown of the
  // site or of the read.
  if (!result.ok) {
    return result.failure === 'refused' || result.failure === 'aborted'
      ? { ok: false, error: UNREADABLE }
      : { ok: false, error: UNREADABLE, outage: true };
  }
  const { page } = result;
  // After redirects to another site, the text is not what the source's site promises: a choice of
  // the tool, as is a page the app cannot show, not a breakdown. Unless the owner wrote the
  // address: a short link of theirs (bit.ly, youtu.be) leads elsewhere by design. The reader has
  // checked every hop all the same (scheme, public address, number of redirects).
  const elsewhere = !sameSite(url, page.site);
  if (elsewhere && !ownerWrote(url, context)) {
    sources.markPageDiscarded(url);
    return { ok: false, error: REDIRECTED };
  }
  // A page on another site is the source it is: its own address and site, for the model and the
  // app alike, never the short link's. The place the read kept is the link's: it is given back
  // for the page's own address, which may already be a source and keep its number.
  const source = elsewhere ? page.url : url;
  if (elsewhere) sources.endPageRead(url);
  const site = readableSite(source);
  // A page without a title is named after its site in the owner's list of sources.
  const number = sources.addPage({ url: source, title: page.title || site, site });
  // The read kept the page's place among the sources (`startPageRead`): only the shared schema
  // can refuse it, a title or an address the app cannot show. Reading it again would change
  // nothing.
  if (number === undefined) {
    sources.markPageDiscarded(url);
    return { ok: false, error: NOT_SHOWABLE };
  }
  sources.markPageRead(url);
  sources.markPageRead(source);
  return {
    ok: true,
    value: {
      notice: UNTRUSTED,
      number,
      site,
      url: source,
      untrustedContent: { title: page.title, pageText: page.text },
      ...(page.truncated ? { truncated: true } : {}),
    },
  };
}
