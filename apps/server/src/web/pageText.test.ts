import { describe, expect, it } from 'vitest';

import {
  cleanText,
  cleanTitle,
  decodeBody,
  extractArticle,
  MAX_TEXT_LENGTH,
  MAX_TITLE_LENGTH,
} from './pageText.js';

const latin1 = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const utf8 = (text: string) => new TextEncoder().encode(text);

const PARAGRAPH = 'Une phrase assez longue pour que Readability la garde dans l’article. ';

/** A page whose article Readability finds: two long paragraphs among a menu and a footer. */
function articlePage(extra = ''): string {
  return `<!doctype html><html><head><title>Le titre</title>
<style>p { color: red }</style><script>var hidden = "script text";</script></head>
<body><nav><a href="/">Accueil</a><a href="/menu">Menu</a></nav>
<article><h1>Le titre</h1><p>${PARAGRAPH.repeat(6)}</p><p>Deuxième <b>paragraphe</b>. ${PARAGRAPH.repeat(6)}</p>${extra}</article>
<footer>Mentions légales</footer></body></html>`;
}

describe('decodeBody', () => {
  it('reads UTF-8 by default', () => {
    expect(decodeBody(utf8('café'), 'text/html')).toBe('café');
    expect(decodeBody(utf8('café'), 'text/plain')).toBe('café');
  });

  it.each([
    ['text/html; charset=windows-1252', 'café'],
    ['text/html; charset="ISO-8859-1"', 'café'],
    ['text/plain;charset=windows-1252', 'café'],
  ])('takes the charset of the header (%s)', (contentType, expected) => {
    expect(decodeBody(latin1('café'), contentType)).toBe(expected);
  });

  it('takes the charset of a meta tag', () => {
    const html = '<html><head><meta charset="windows-1252"><title>café</title>';
    expect(decodeBody(latin1(html), 'text/html')).toContain('<title>café</title>');
  });

  it('takes the charset of a meta http-equiv tag', () => {
    const html =
      '<html><head><meta http-equiv="Content-Type" content="text/html; charset=iso-8859-15">¤';
    expect(decodeBody(latin1(html), 'text/html')).toContain('€');
  });

  it('prefers the header to the meta tag', () => {
    const html = '<meta charset="windows-1252">café';
    expect(decodeBody(utf8(html), 'text/html; charset=utf-8')).toContain('café');
  });

  it('looks for the meta tag in the first 1024 bytes only', () => {
    const html = `<html><head>${' '.repeat(1024)}<meta charset="windows-1252">é`;
    expect(decodeBody(latin1(html), 'text/html')).toContain('�');
  });

  it('ignores a meta tag in plain text', () => {
    expect(decodeBody(utf8('<meta charset="windows-1252">café'), 'text/plain')).toContain('café');
  });

  it('falls back to UTF-8 for an unknown charset', () => {
    expect(decodeBody(utf8('café'), 'text/html; charset=martian')).toBe('café');
    expect(decodeBody(utf8('<meta charset="martian">café'), 'text/html')).toContain('café');
  });
});

describe('extractArticle', () => {
  it('keeps the text of the article, one paragraph per block, without markup', () => {
    const article = extractArticle(articlePage());
    expect(article?.title).toBe('Le titre');
    const text = article?.text ?? '';
    expect(text).toContain(`${PARAGRAPH.repeat(6).trim()}\n\nDeuxième paragraphe.`);
    expect(text).not.toMatch(/[<>]/);
    for (const left of ['Accueil', 'Mentions légales', 'script text', 'color: red']) {
      expect(text).not.toContain(left);
    }
  });

  it('breaks lines at <br> and list items', () => {
    const text = extractArticle(
      articlePage('<p>ligne un<br>ligne deux</p><ul><li>a</li><li>b</li></ul>'),
    )?.text;
    expect(text).toContain('ligne un\nligne deux');
    expect(text).toMatch(/a\n+b/);
  });

  it('keeps text that looks like markup as text', () => {
    expect(extractArticle(articlePage('<p>a &lt;b&gt; c</p>'))?.text).toContain('a <b> c');
  });

  it('never runs a script nor an event handler of the page', () => {
    const before = Object.keys(globalThis).length;
    extractArticle(
      articlePage(
        '<script>globalThis.pageReaderRan = true</script><img src="x" onerror="globalThis.pageReaderRan = true">',
      ),
    );
    expect(Object.hasOwn(globalThis, 'pageReaderRan')).toBe(false);
    expect(Object.keys(globalThis)).toHaveLength(before);
  });

  it('cleans the title', () => {
    const page = articlePage().replace(
      '<title>Le titre</title>',
      '<title>Le\u202e titre\u0007</title>',
    );
    expect(extractArticle(page)?.title).toBe('Le titre');
  });

  it.each([
    ['an empty page', ''],
    [
      'a page without text',
      '<html><head><title>Vide</title></head><body><img src="x"></body></html>',
    ],
  ])('finds nothing in %s', (_case, html) => {
    expect(extractArticle(html)).toBeNull();
  });
});

describe('cleanTitle', () => {
  it('bounds the title to MAX_TITLE_LENGTH characters', () => {
    expect(MAX_TITLE_LENGTH).toBe(200);
    expect(cleanTitle('a'.repeat(500))).toBe('a'.repeat(MAX_TITLE_LENGTH));
  });

  it('removes control, format and bidi characters, and line breaks', () => {
    expect(
      cleanTitle(' \u202eevil\u202c \u2066x\u2069\u200f \u0000a\u0007\nb\u2028c\u00ad\ufeff '),
    ).toBe('evil x a b c');
  });

  it('never cuts a character in two', () => {
    const title = cleanTitle(`${'a'.repeat(MAX_TITLE_LENGTH - 1)}😀`);
    expect(title).toBe('a'.repeat(MAX_TITLE_LENGTH - 1));
  });
});

describe('cleanText', () => {
  it('collapses spaces and blank lines, and trims lines', () => {
    expect(cleanText('  un \t\u00a0 deux  \n\n\n\n  trois\r\nquatre  ')).toBe(
      'un deux\n\ntrois\nquatre',
    );
  });

  it('removes control, format and bidi characters but keeps line breaks', () => {
    expect(cleanText('a\u202eb\u0000c\u200bd\u2029e')).toBe('abcd\ne');
  });

  it('cuts the text at MAX_TEXT_LENGTH characters', () => {
    expect(MAX_TEXT_LENGTH).toBe(8000);
    expect(cleanText('a'.repeat(MAX_TEXT_LENGTH + 10))).toBe('a'.repeat(MAX_TEXT_LENGTH));
    expect(cleanText('a'.repeat(MAX_TEXT_LENGTH))).toHaveLength(MAX_TEXT_LENGTH);
  });

  it('never cuts a character in two', () => {
    expect(cleanText(`${'a'.repeat(MAX_TEXT_LENGTH - 1)}😀`)).toBe('a'.repeat(MAX_TEXT_LENGTH - 1));
  });
});
