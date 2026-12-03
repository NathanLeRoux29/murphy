import { MAX_SOURCES } from '@murphy/shared';
import { describe, expect, it } from 'vitest';

import {
  MAX_CONVERSATION_SEARCHES_PER_REPLY,
  MAX_PAGE_READS_PER_REPLY,
  MAX_SEARCHES_PER_REPLY,
  ReplySources,
  sourceKey,
} from './sources.js';

/** A message of an earlier conversation, as `search_conversations` finds it. */
function message(index: number, title: string | null = `Discussion ${String(index)}`) {
  const id = String(index).padStart(12, '0');
  return {
    conversationId: `00000000-0000-4000-8000-${id}`,
    messageId: `11111111-1111-4111-8111-${id}`,
    title,
    date: '2026-11-12T09:30:00.000Z',
  };
}

function page(path: string) {
  return { url: `https://exemple.test/${path}`, title: `Titre ${path}`, site: 'exemple.test' };
}

describe('sourceKey', () => {
  it('compares addresses in the form the URL parser gives them, anchor ignored', () => {
    expect(sourceKey('HTTPS://Exemple.TEST/page#haut')).toBe('https://exemple.test/page');
    expect(sourceKey('https://exemple.test/page#')).toBe('https://exemple.test/page');
    expect(sourceKey('https://exemple.test:443/page')).toBe('https://exemple.test/page');
  });

  it('keeps everything else: path case, query, port', () => {
    expect(sourceKey('https://exemple.test/Page?q=1')).toBe('https://exemple.test/Page?q=1');
    expect(sourceKey('https://exemple.test:8443/')).toBe('https://exemple.test:8443/');
  });

  it('gives null for something that is not an address', () => {
    expect(sourceKey('pas une adresse')).toBeNull();
  });
});

describe('ReplySources', () => {
  it('numbers the sources 1, 2, 3… in the order they come', () => {
    const sources = new ReplySources();
    expect(sources.addSearchResult(page('a'))).toBe(1);
    expect(sources.addPage(page('b'))).toBe(2);
    expect(sources.addSearchResult(page('c'))).toBe(3);
    expect(sources.list()).toEqual([
      { number: 1, ...page('a') },
      { number: 2, ...page('b') },
      { number: 3, ...page('c') },
    ]);
  });

  it('gives an address already seen its number again, and keeps the first entry', () => {
    const sources = new ReplySources();
    sources.addSearchResult(page('a'));
    sources.addSearchResult(page('b'));
    const again = { ...page('a'), url: 'https://EXEMPLE.test/a#suite', title: 'Autre titre' };
    expect(sources.addSearchResult(again)).toBe(1);
    expect(sources.addPage(again)).toBe(1);
    expect(sources.list()).toEqual([
      { number: 1, ...page('a') },
      { number: 2, ...page('b') },
    ]);
    expect(sources.addPage({ ...page('a'), url: 'https://exemple.test/a#autre' })).toBe(1);
  });

  it('keeps at most MAX_SOURCES sources: past that, a new address gets no number', () => {
    const sources = new ReplySources();
    for (let index = 1; index <= MAX_SOURCES; index += 1) {
      expect(sources.addSearchResult(page(String(index)))).toBe(index);
    }
    expect(sources.addSearchResult(page('de-trop'))).toBeUndefined();
    expect(sources.addPage(page('de-trop'))).toBeUndefined();
    // An address already numbered keeps its number all the same.
    expect(sources.addPage(page('1'))).toBe(1);
    expect(sources.list()).toHaveLength(MAX_SOURCES);
    expect(MAX_SOURCES).toBe(30);
  });

  it('refuses an entry whose address is not one', () => {
    const sources = new ReplySources();
    expect(sources.addSearchResult({ ...page('a'), url: 'pas une adresse' })).toBeUndefined();
    expect(sources.addPage({ ...page('a'), url: 'pas une adresse' })).toBeUndefined();
    expect(sources.list()).toEqual([]);
  });

  it('numbers only what the app can show: a source the shared schema refuses gets no number', () => {
    const sources = new ReplySources();
    expect(sources.addPage({ ...page('a'), url: 'ftp://exemple.test/a' })).toBeUndefined();
    expect(sources.addPage({ ...page('b'), title: 'a'.repeat(201) })).toBeUndefined();
    expect(sources.addSearchResult({ ...page('c'), site: '' })).toBeUndefined();
    expect(sources.size).toBe(0);
    // The search result is remembered all the same, as one past MAX_SOURCES would be.
    expect(sources.isSearchResult('https://exemple.test/c')).toBe(true);
    expect(sources.addPage({ ...page('d'), title: '  Titre d  ' })).toBe(1);
    expect(sources.list()).toEqual([{ number: 1, ...page('d'), title: 'Titre d' }]);
  });

  it('remembers the addresses of search results only, for read_page to open', () => {
    const sources = new ReplySources();
    sources.addSearchResult(page('resultat'));
    sources.addPage(page('lue'));
    expect(sources.isSearchResult('https://Exemple.test/resultat#haut')).toBe(true);
    expect(sources.isSearchResult('https://exemple.test/lue')).toBe(false);
    expect(sources.isSearchResult('https://exemple.test/inconnue')).toBe(false);
    expect(sources.isSearchResult('pas une adresse')).toBe(false);
  });

  it('remembers a search result even once the sources are full', () => {
    const sources = new ReplySources();
    for (let index = 1; index <= MAX_SOURCES; index += 1) sources.addPage(page(String(index)));
    expect(sources.addSearchResult(page('de-trop'))).toBeUndefined();
    expect(sources.isSearchResult('https://exemple.test/de-trop')).toBe(true);
  });

  it('counts its sources: the size changes exactly when a source is added', () => {
    const sources = new ReplySources();
    expect(sources.size).toBe(0);
    sources.addSearchResult(page('a'));
    sources.addPage(page('b'));
    expect(sources.size).toBe(2);
    sources.addSearchResult(page('a'));
    sources.addSearchResult({ ...page('c'), url: 'pas une adresse' });
    expect(sources.size).toBe(2);
  });

  it('remembers the pages read in full, whatever the anchor', () => {
    const sources = new ReplySources();
    expect(sources.hasReadPage('https://exemple.test/a')).toBe(false);
    sources.markPageRead('https://Exemple.test/a#haut');
    expect(sources.hasReadPage('https://exemple.test/a')).toBe(true);
    expect(sources.hasReadPage('https://exemple.test/b')).toBe(false);
    sources.markPageRead('pas une adresse');
    expect(sources.hasReadPage('pas une adresse')).toBe(false);
    // Remembering a page read neither numbers it nor spends a read.
    expect(sources.size).toBe(0);
    for (let read = 0; read < MAX_PAGE_READS_PER_REPLY; read += 1) {
      expect(sources.takePageRead()).toBe(true);
    }
  });

  it('remembers the pages read then discarded, apart from those read in full', () => {
    const sources = new ReplySources();
    expect(sources.hasDiscardedPage('https://exemple.test/a')).toBe(false);
    sources.markPageDiscarded('https://Exemple.test/a#haut');
    expect(sources.hasDiscardedPage('https://exemple.test/a')).toBe(true);
    expect(sources.hasReadPage('https://exemple.test/a')).toBe(false);
    expect(sources.hasDiscardedPage('https://exemple.test/b')).toBe(false);
    sources.markPageDiscarded('pas une adresse');
    expect(sources.hasDiscardedPage('pas une adresse')).toBe(false);
    expect(sources.size).toBe(0);
  });

  it('remembers the pages being read until their read ends, whatever the anchor', () => {
    const sources = new ReplySources();
    expect(sources.isReadingPage('https://exemple.test/a')).toBe(false);
    expect(sources.startPageRead('https://Exemple.test/a#haut')).toBe(true);
    expect(sources.isReadingPage('https://exemple.test/a')).toBe(true);
    expect(sources.isReadingPage('https://exemple.test/b')).toBe(false);
    sources.endPageRead('https://exemple.test/a');
    expect(sources.isReadingPage('https://exemple.test/a')).toBe(false);
    expect(sources.startPageRead('pas une adresse')).toBe(false);
    expect(sources.isReadingPage('pas une adresse')).toBe(false);
  });

  it('keeps a place among the sources for a page being read without a number', () => {
    const sources = new ReplySources();
    for (let index = 1; index < MAX_SOURCES; index += 1) sources.addPage(page(String(index)));
    expect(sources.startPageRead('https://exemple.test/lue')).toBe(true);
    // The last place is kept: no other new page gets it, and no other read may keep it.
    expect(sources.addSearchResult(page('autre'))).toBeUndefined();
    expect(sources.startPageRead('https://exemple.test/autre')).toBe(false);
    // A page already numbered needs no place.
    expect(sources.startPageRead('https://exemple.test/1')).toBe(true);
    expect(sources.addPage(page('lue'))).toBe(MAX_SOURCES);
    sources.endPageRead('https://exemple.test/lue');
    expect(sources.size).toBe(MAX_SOURCES);
  });

  it('frees the place of a read that ends without a source', () => {
    const sources = new ReplySources();
    for (let index = 1; index < MAX_SOURCES; index += 1) sources.addPage(page(String(index)));
    sources.startPageRead('https://exemple.test/ratee');
    sources.endPageRead('https://exemple.test/ratee');
    expect(sources.addPage(page('suivante'))).toBe(MAX_SOURCES);
  });

  it('gives the number of an address already numbered, whatever the anchor', () => {
    const sources = new ReplySources();
    sources.addSearchResult(page('a'));
    sources.addPage(page('b'));
    expect(sources.numberOf('https://Exemple.test/b#haut')).toBe(2);
    expect(sources.numberOf('https://exemple.test/a')).toBe(1);
    expect(sources.numberOf('https://exemple.test/c')).toBeUndefined();
    expect(sources.numberOf('pas une adresse')).toBeUndefined();
  });

  it('gives copies: changing the list changes nothing in the collector', () => {
    const sources = new ReplySources();
    sources.addSearchResult(page('a'));
    const [first] = sources.list();
    if (first !== undefined) first.title = 'modifié';
    expect(sources.list()).toEqual([{ number: 1, ...page('a') }]);
  });

  it('allows MAX_SEARCHES_PER_REPLY searches, then refuses', () => {
    const sources = new ReplySources();
    expect(MAX_SEARCHES_PER_REPLY).toBe(3);
    for (let index = 0; index < MAX_SEARCHES_PER_REPLY; index += 1) {
      expect(sources.takeSearch()).toBe(true);
    }
    expect(sources.takeSearch()).toBe(false);
    expect(sources.takeSearch()).toBe(false);
  });

  it('allows MAX_PAGE_READS_PER_REPLY page reads, then refuses, apart from the searches', () => {
    const sources = new ReplySources();
    expect(MAX_PAGE_READS_PER_REPLY).toBe(6);
    for (let index = 0; index < MAX_PAGE_READS_PER_REPLY; index += 1) {
      expect(sources.takePageRead()).toBe(true);
    }
    expect(sources.takePageRead()).toBe(false);
    expect(sources.takeSearch()).toBe(true);
  });

  it('starts each reply afresh: a new collector has its numbers and its budget whole', () => {
    const first = new ReplySources();
    first.addSearchResult(page('a'));
    while (first.takeSearch());
    const second = new ReplySources();
    expect(second.addSearchResult(page('b'))).toBe(1);
    expect(second.takeSearch()).toBe(true);
  });
});

describe('ReplySources: messages of earlier conversations', () => {
  it('numbers them in the same series as the web pages', () => {
    const sources = new ReplySources();
    expect(sources.addSearchResult(page('a'))).toBe(1);
    expect(sources.addConversation(message(1))).toBe(2);
    expect(sources.addPage(page('b'))).toBe(3);
    expect(sources.list()).toEqual([
      { number: 1, ...page('a') },
      { kind: 'conversation', number: 2, ...message(1) },
      { number: 3, ...page('b') },
    ]);
    expect(sources.size).toBe(3);
  });

  it('gives a message already numbered its number again, and keeps the first entry', () => {
    const sources = new ReplySources();
    sources.addConversation(message(1));
    sources.addConversation(message(2));
    expect(sources.addConversation({ ...message(1), title: 'Renommée entre-temps' })).toBe(1);
    expect(sources.list()).toEqual([
      { kind: 'conversation', number: 1, ...message(1) },
      { kind: 'conversation', number: 2, ...message(2) },
    ]);
  });

  it('numbers two messages of the same conversation apart', () => {
    const sources = new ReplySources();
    const other = { ...message(1), messageId: '22222222-2222-4222-8222-000000000001' };
    expect(sources.addConversation(message(1))).toBe(1);
    expect(sources.addConversation(other)).toBe(2);
  });

  it('shares MAX_SOURCES with the web, and the places kept by the reads of pages', () => {
    const sources = new ReplySources();
    for (let index = 1; index < MAX_SOURCES; index += 1) sources.addPage(page(String(index)));
    expect(sources.startPageRead('https://exemple.test/lue')).toBe(true);
    expect(sources.addConversation(message(1))).toBeUndefined();
    sources.endPageRead('https://exemple.test/lue');
    expect(sources.addConversation(message(1))).toBe(MAX_SOURCES);
    expect(sources.addConversation(message(2))).toBeUndefined();
    expect(sources.addSearchResult(page('de-trop'))).toBeUndefined();
  });

  it('turns a title the app cannot show into none: a hidden character, too long, blank', () => {
    const sources = new ReplySources();
    expect(sources.addConversation(message(1, 'Recette\u202e secrète'))).toBe(1);
    expect(sources.addConversation(message(2, 'a'.repeat(201)))).toBe(2);
    expect(sources.addConversation(message(3, '   '))).toBe(3);
    expect(sources.addConversation(message(4, '  Far breton  '))).toBe(4);
    expect(sources.list().map((source) => source.title)).toEqual([null, null, null, 'Far breton']);
  });

  it('numbers only what the app can show: an identifier or a date the schema refuses', () => {
    const sources = new ReplySources();
    expect(sources.addConversation({ ...message(1), messageId: 'pas-un-uuid' })).toBeUndefined();
    expect(sources.addConversation({ ...message(1), date: 'hier' })).toBeUndefined();
    expect(sources.size).toBe(0);
  });

  it('never mixes them with the web pages: a page cannot take the number of a message', () => {
    const sources = new ReplySources();
    const { messageId } = message(1);
    sources.addConversation(message(1));
    expect(sources.numberOf(`conversation:${messageId}`)).toBeUndefined();
    expect(sources.numberOf(`conversation ${messageId}`)).toBeUndefined();
    expect(sources.isSearchResult(`conversation ${messageId}`)).toBe(false);
  });

  it('allows MAX_CONVERSATION_SEARCHES_PER_REPLY searches, apart from those of the web', () => {
    const sources = new ReplySources();
    expect(MAX_CONVERSATION_SEARCHES_PER_REPLY).toBe(3);
    for (let index = 0; index < MAX_CONVERSATION_SEARCHES_PER_REPLY; index += 1) {
      expect(sources.takeConversationSearch()).toBe(true);
    }
    expect(sources.takeConversationSearch()).toBe(false);
    expect(sources.takeSearch()).toBe(true);
  });
});
