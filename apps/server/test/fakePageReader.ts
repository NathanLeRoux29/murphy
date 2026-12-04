import type { Page, PageReader, PageResult } from '../src/web/pageReader.js';

/** The page the fake reads at `url`: made up, its text naming the address it came from. */
export function fakePage(url: string): Page {
  return {
    title: 'Page fictive',
    site: new URL(url).hostname,
    url,
    text: `Texte fictif de la page ${url}.`,
    truncated: false,
  };
}

export interface FakePageReader {
  reader: PageReader;
  /** The addresses asked for, in order. */
  urls: string[];
  /** From now on, every answer waits for `release`: lets a test see reads run side by side. */
  hold(): void;
  /** Sends the answers held, and stops holding. */
  release(): void;
}

/**
 * A page reader without network, for every server the tests and the end-to-end flows start: no
 * page is ever fetched from them. It answers `answer(url)`, `fakePage` by default. Like the real
 * reader, it never rejects: an aborted signal makes it fail as `aborted`. Plain code, without
 * vitest: the e2e server runs outside.
 */
export function fakePageReader(
  answer: (url: string) => PageResult = (url) => ({ ok: true, page: fakePage(url) }),
): FakePageReader {
  const urls: string[] = [];
  let held: (() => void)[] | undefined;
  return {
    urls,
    hold: () => {
      held ??= [];
    },
    release: () => {
      const waiting = held ?? [];
      held = undefined;
      for (const send of waiting) send();
    },
    reader: {
      readPage: (url, signal) => {
        urls.push(url);
        return new Promise((resolve) => {
          const abort = (): void => {
            resolve({ ok: false, failure: 'aborted' });
          };
          if (signal.aborted) {
            abort();
            return;
          }
          signal.addEventListener('abort', abort, { once: true });
          const send = (): void => {
            signal.removeEventListener('abort', abort);
            resolve(answer(url));
          };
          // Never synchronously, as a real read: on the next turn of the loop, or once released.
          if (held === undefined) setImmediate(send);
          else held.push(send);
        });
      },
    },
  };
}
