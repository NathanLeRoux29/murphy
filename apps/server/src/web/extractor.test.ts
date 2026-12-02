import { describe, expect, it } from 'vitest';

import { extractRaw, MAX_ELEMENTS } from './extractor.js';
import { cleanText } from './pageText.js';

const PARAGRAPH = 'Une phrase assez longue pour que Readability la garde dans l’article. ';
const LONG = PARAGRAPH.repeat(8).trim();

/** A page whose article Readability finds: two long paragraphs among a menu and a footer. */
function articlePage(extra = ''): string {
  return `<!doctype html><html><head><title>Le titre</title>
<style>p { color: red }</style><script>var hidden = "script text";</script></head>
<body><nav><a href="/">Accueil</a><a href="/menu">Menu</a></nav>
<article><h1>Le titre</h1><p>${PARAGRAPH.repeat(6)}</p><p>Deuxième <b>paragraphe</b>. ${PARAGRAPH.repeat(6)}</p>${extra}</article>
<footer>Mentions légales</footer></body></html>`;
}

/** The text of the article, as the reader gives it after cleaning. */
function textOf(html: string): string | undefined {
  const raw = extractRaw(html);
  return raw === null ? undefined : cleanText(raw.text).text;
}

describe('extractRaw', () => {
  it('keeps the text of the article, one paragraph per block, without markup', () => {
    expect(extractRaw(articlePage())?.title).toBe('Le titre');
    const text = textOf(articlePage()) ?? '';
    expect(text).toContain(`${PARAGRAPH.repeat(6).trim()}\n\nDeuxième paragraphe.`);
    expect(text).not.toMatch(/[<>]/);
    for (const left of ['Accueil', 'Mentions légales', 'script text', 'color: red']) {
      expect(text).not.toContain(left);
    }
  });

  it('breaks lines at <br> and list items', () => {
    const text = textOf(articlePage('<p>ligne un<br>ligne deux</p><ul><li>a</li><li>b</li></ul>'));
    expect(text).toContain('ligne un\nligne deux');
    expect(text).toMatch(/a\n+b/);
  });

  it('separates the cells of a table, one row per line', () => {
    const table =
      '<table><tr><th>Ville</th><th>Population</th></tr>' +
      '<tr><td>Brest</td><td>140 000</td></tr></table>';
    const text = textOf(articlePage(table));
    expect(text).toContain('Ville | Population\n');
    expect(text).toContain('Brest | 140 000');
  });

  it('keeps text that looks like markup as text', () => {
    expect(textOf(articlePage('<p>a &lt;b&gt; c</p>'))).toContain('a <b> c');
  });

  it.each([
    ['without <html> nor <body>', `<!doctype html><title>Le titre</title><p>${LONG}</p>`],
    ['without <body>', `<html><head><title>Le titre</title></head><p>${LONG}</p></html>`],
    ['made of a paragraph only', `<title>Le titre</title><p>${LONG}</p>`],
  ])('reads a page %s, as a browser would', (_case, html) => {
    expect(extractRaw(html)?.title).toBe('Le titre');
    expect(textOf(html)).toBe(LONG);
  });

  it(`gives up on a page of more than ${String(MAX_ELEMENTS)} elements`, () => {
    expect(MAX_ELEMENTS).toBe(20_000);
    const atLimit = `<p>${LONG}</p>${'<i>x</i>'.repeat(MAX_ELEMENTS - 10)}`;
    expect(extractRaw(atLimit)).not.toBeNull();
    expect(extractRaw(`<p>${LONG}</p>${'<i>x</i>'.repeat(MAX_ELEMENTS)}`)).toBeNull();
  });

  it('never runs a script nor an event handler of the page', () => {
    const before = Object.keys(globalThis).length;
    extractRaw(
      articlePage(
        '<script>globalThis.pageReaderRan = true</script><img src="x" onerror="globalThis.pageReaderRan = true">',
      ),
    );
    expect(Object.hasOwn(globalThis, 'pageReaderRan')).toBe(false);
    expect(Object.keys(globalThis)).toHaveLength(before);
  });

  it.each([
    ['an empty page', ''],
    [
      'a page without text',
      '<html><head><title>Vide</title></head><body><img src="x"></body></html>',
    ],
  ])('finds nothing in %s', (_case, html) => {
    expect(extractRaw(html)).toBeNull();
  });
});
