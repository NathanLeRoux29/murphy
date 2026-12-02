import { MAX_SOURCES, sourceSchema, type Source } from '@murphy/shared';

/** The most web searches one reply makes. */
export const MAX_SEARCHES_PER_REPLY = 3;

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
 * The pages one reply has seen, and what it may still do. One per reply, in the tools' context:
 * every tool of the reply numbers its pages here, so a page keeps its number whichever tool saw
 * it, and the budget is shared.
 */
export class ReplySources {
  /** Key → source, in the order of their numbers. */
  readonly #sources = new Map<string, Source>();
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
  #pageReads = 0;

  /**
   * A result of a web search: numbered, and remembered as an address `read_page` may open.
   * Returns its number: the one it already had, or `undefined` once `MAX_SOURCES` are numbered.
   */
  addSearchResult(source: Omit<Source, 'number'>): number | undefined {
    const key = sourceKey(source.url);
    if (key === null) return undefined;
    this.#searchResults.add(key);
    return this.#number(key, source);
  }

  /** A page read by another way than a search (`read_page`): numbered only. */
  addPage(source: Omit<Source, 'number'>): number | undefined {
    const key = sourceKey(source.url);
    return key === null ? undefined : this.#number(key, source);
  }

  /**
   * Numbers a source the shared schema accepts, as it parses it (`sourceSchema`): the list is
   * streamed to the app as is, so an entry it would refuse gets no number.
   */
  #number(key: string, source: Omit<Source, 'number'>): number | undefined {
    const known = this.#sources.get(key);
    if (known !== undefined) return known.number;
    // The places kept by the reads of other pages are not free.
    const keptForOthers = this.#placesKept.size - (this.#placesKept.has(key) ? 1 : 0);
    if (this.#sources.size + keptForOthers >= MAX_SOURCES) return undefined;
    const number = this.#sources.size + 1;
    const parsed = sourceSchema.safeParse({
      number,
      url: source.url,
      title: source.title,
      site: source.site,
    });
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
  list(): Source[] {
    return [...this.#sources.values()].map((source) => ({ ...source }));
  }

  /** Counts one search; `false`, without counting it, once the reply has made all its searches. */
  takeSearch(): boolean {
    if (this.#searches === MAX_SEARCHES_PER_REPLY) return false;
    this.#searches += 1;
    return true;
  }

  /** Counts one page read; `false`, without counting it, once the reply has read all its pages. */
  takePageRead(): boolean {
    if (this.#pageReads === MAX_PAGE_READS_PER_REPLY) return false;
    this.#pageReads += 1;
    return true;
  }
}
