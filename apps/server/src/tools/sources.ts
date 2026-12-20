import {
  conversationSourceSchema,
  MAX_SOURCES,
  sourceSchema,
  type ConversationSource,
  type ReplySource,
  type Source,
} from '@murphy/shared';

import { ReplyMails } from './replyMails.js';

/** The most web searches one reply makes. */
export const MAX_SEARCHES_PER_REPLY = 3;

/** The most searches in the earlier conversations one reply makes, apart from those of the web. */
export const MAX_CONVERSATION_SEARCHES_PER_REPLY = 3;

/** The most pages one reply reads, those `web_search` reads and those `read_page` reads alike. */
export const MAX_PAGE_READS_PER_REPLY = 6;

/**
 * How two addresses are compared: the form the URL parser gives (host lowercased, default port
 * dropped…), the anchor ignored, the rest as is. `null` for something that is not an address.
 */
export function sourceKey(url: string): string | null {
  const parsed = URL.parse(url);
  if (parsed === null) return null;
  parsed.hash = '';
  return parsed.href;
}

/**
 * The key of a message of an earlier conversation among the sources: a space, which no address
 * the URL parser writes holds, keeps it apart from every page.
 */
function conversationKey(messageId: string): string {
  return `conversation ${messageId}`;
}

/**
 * The title of a conversation as a source shows it, trimmed: `null` when the app could not show it
 * (a hidden character, too long, blank), rather than a source the app would refuse.
 */
export function showableTitle(title: string | null): string | null {
  if (title === null) return null;
  const parsed = conversationSourceSchema.shape.title.safeParse(title);
  return parsed.success ? parsed.data : null;
}

/**
 * The pages and the messages of earlier conversations one reply has seen, and what it may still
 * do. One per reply, in the tools' context: every tool of the reply numbers its sources here, in
 * one series, so a source keeps its number whichever tool saw it, and the budget is shared.
 */
export class ReplySources {
  /** The mails the reply was given, and their attachments (`gmail_show` shows only those). */
  readonly mails = new ReplyMails();
  /** Key → source, in the order of their numbers. */
  readonly #sources = new Map<string, ReplySource>();
  /** Keys of the search results: the addresses `read_page` may open. Not bounded by the sources. */
  readonly #searchResults = new Set<string>();
  /** Keys of the pages read in full: their text is already in the reply. */
  readonly #pagesRead = new Set<string>();
  /** Keys of the pages read, then discarded (redirected, or not showable): not worth a new read. */
  readonly #pagesDiscarded = new Set<string>();
  /** Keys of the pages being read: a second read of one would pay for the same text twice. */
  readonly #pagesReading = new Set<string>();
  /**
   * Keys of the pages being read without a number yet: each keeps a place among the sources, so
   * that its text, once read, can be cited.
   */
  readonly #placesKept = new Set<string>();
  #searches = 0;
  #conversationSearches = 0;
  #pageReads = 0;

  /**
   * A result of a web search: numbered, and remembered as an address `read_page` may open.
   * Returns its number: the one it already had, or `undefined` once `MAX_SOURCES` are numbered.
   */
  addSearchResult(source: Omit<Source, 'number'>): number | undefined {
    const key = sourceKey(source.url);
    if (key === null) return undefined;
    this.#searchResults.add(key);
    return this.#numberPage(key, source);
  }

  /** A page read by another way than a search (`read_page`): numbered only. */
  addPage(source: Omit<Source, 'number'>): number | undefined {
    const key = sourceKey(source.url);
    return key === null ? undefined : this.#numberPage(key, source);
  }

  /**
   * A message of an earlier conversation, found by `search_conversations`: numbered in the same
   * series as the pages. A title the app could not show (a hidden character, too long) becomes
   * none. Returns its number: the one it already had, or `undefined` once `MAX_SOURCES` are
   * numbered.
   */
  addConversation(source: Omit<ConversationSource, 'number' | 'kind'>): number | undefined {
    return this.#numbered(conversationKey(source.messageId), (number) =>
      conversationSourceSchema.safeParse({
        kind: 'conversation',
        number,
        conversationId: source.conversationId,
        messageId: source.messageId,
        title: showableTitle(source.title),
        date: source.date,
      }),
    );
  }

  /**
   * Numbers a page the shared schema accepts, as it parses it (`sourceSchema`): the list is
   * streamed to the app as is, so an entry it would refuse gets no number.
   */
  #numberPage(key: string, source: Omit<Source, 'number'>): number | undefined {
    return this.#numbered(key, (number) =>
      sourceSchema.safeParse({ number, url: source.url, title: source.title, site: source.site }),
    );
  }

  /** The number of the source under `key`: the one it has, or the next one if `parse` accepts it. */
  #numbered(
    key: string,
    parse: (number: number) => { success: true; data: ReplySource } | { success: false },
  ): number | undefined {
    const known = this.#sources.get(key);
    if (known !== undefined) return known.number;
    // The places kept by the reads of other pages are not free.
    const keptForOthers = this.#placesKept.size - (this.#placesKept.has(key) ? 1 : 0);
    if (this.#sources.size + keptForOthers >= MAX_SOURCES) return undefined;
    const number = this.#sources.size + 1;
    const parsed = parse(number);
    if (!parsed.success) return undefined;
    this.#sources.set(key, parsed.data);
    this.#placesKept.delete(key);
    return number;
  }

  /**
   * A read of the page in full starts: until `endPageRead`, the page is being read. A page without
   * a number keeps a place among the sources meanwhile. `false`, starting nothing, when the page
   * is already being read, or when no place is left for it.
   */
  startPageRead(url: string): boolean {
    const key = sourceKey(url);
    if (key === null || this.#pagesReading.has(key)) return false;
    if (!this.#sources.has(key)) {
      if (this.#sources.size + this.#placesKept.size >= MAX_SOURCES) return false;
      this.#placesKept.add(key);
    }
    this.#pagesReading.add(key);
    return true;
  }

  /** The read of the page ended, whatever its outcome: the place it kept, if unused, is free. */
  endPageRead(url: string): void {
    const key = sourceKey(url);
    if (key === null) return;
    this.#pagesReading.delete(key);
    this.#placesKept.delete(key);
  }

  /** Whether a tool of the reply is reading the page right now. */
  isReadingPage(url: string): boolean {
    const key = sourceKey(url);
    return key !== null && this.#pagesReading.has(key);
  }

  /** The number of the address, if the reply has already numbered it. */
  numberOf(url: string): number | undefined {
    const key = sourceKey(url);
    return key === null ? undefined : this.#sources.get(key)?.number;
  }

  /** How many sources the reply has: it changes exactly when one is added. */
  get size(): number {
    return this.#sources.size;
  }

  /** The page was read in full: its text is in the reply, no later tool reads it again. */
  markPageRead(url: string): void {
    const key = sourceKey(url);
    if (key !== null) this.#pagesRead.add(key);
  }

  /** Whether a tool of the reply has already read the page in full. */
  hasReadPage(url: string): boolean {
    const key = sourceKey(url);
    return key !== null && this.#pagesRead.has(key);
  }

  /**
   * The page was read, but its text was not kept (it ended up on another site, or the app could
   * not show it among the sources): never read again.
   */
  markPageDiscarded(url: string): void {
    const key = sourceKey(url);
    if (key !== null) this.#pagesDiscarded.add(key);
  }

  /** Whether a tool of the reply has already read the page, and discarded its text. */
  hasDiscardedPage(url: string): boolean {
    const key = sourceKey(url);
    return key !== null && this.#pagesDiscarded.has(key);
  }

  /** Whether a web search of this reply gave the address. */
  isSearchResult(url: string): boolean {
    const key = sourceKey(url);
    return key !== null && this.#searchResults.has(key);
  }

  /** Copies of the sources, by number. */
  list(): ReplySource[] {
    return [...this.#sources.values()].map((source) => ({ ...source }));
  }

  /** Counts one search; `false`, without counting it, once the reply has made all its searches. */
  takeSearch(): boolean {
    if (this.#searches === MAX_SEARCHES_PER_REPLY) return false;
    this.#searches += 1;
    return true;
  }

  /**
   * Counts one search in the earlier conversations; `false`, without counting it, once the reply
   * has made all of them.
   */
  takeConversationSearch(): boolean {
    if (this.#conversationSearches === MAX_CONVERSATION_SEARCHES_PER_REPLY) return false;
    this.#conversationSearches += 1;
    return true;
  }

  /** Counts one page read; `false`, without counting it, once the reply has read all its pages. */
  takePageRead(): boolean {
    if (this.#pageReads === MAX_PAGE_READS_PER_REPLY) return false;
    this.#pageReads += 1;
    return true;
  }
}
