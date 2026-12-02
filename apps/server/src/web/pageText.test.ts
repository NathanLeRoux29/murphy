import { type ChildProcess, fork } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';

import {
  cleanText,
  cleanTitle,
  decodeBody,
  EXTRACTOR_MEMORY_MB,
  extractArticle,
  MAX_TEXT_LENGTH,
  MAX_TITLE_LENGTH,
  mediaType,
} from './pageText.js';

// The real `fork`, watched: the options of the extraction process are part of its contract.
vi.mock(import('node:child_process'), async (importOriginal) => {
  const original = await importOriginal();
  // A cast: `vi.fn` keeps only one of the overloads of `fork`.
  return { ...original, fork: vi.fn(original.fork) as unknown as typeof original.fork };
});

const latin1 = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const utf8 = (text: string) => new TextEncoder().encode(text);
const withBom = (bom: number[], bytes: Uint8Array) => Uint8Array.from([...bom, ...bytes]);
const utf16 = (text: string, littleEndian: boolean) => {
  const bytes = new Uint8Array(text.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < text.length; i += 1) view.setUint16(i * 2, text.charCodeAt(i), littleEndian);
  return bytes;
};

const SIGNAL = new AbortController().signal;
const PARAGRAPH = 'Une phrase assez longue pour que Readability la garde dans l’article. ';

/** A page whose article Readability finds: two long paragraphs among a menu and a footer. */
function articlePage(extra = ''): string {
  return `<!doctype html><html><head><title>Le titre</title></head>
<body><nav><a href="/">Accueil</a></nav><article><h1>Le titre</h1><p>${PARAGRAPH.repeat(6)}</p>
<p>Deuxième <b>paragraphe</b>. ${PARAGRAPH.repeat(6)}</p>${extra}</article></body></html>`;
}

/** A page Readability needs seconds to go through: an article deep in nested blocks. */
function nestedPage(depth: number): string {
  return `<html><body>${'<div>'.repeat(depth)}<p>${PARAGRAPH.repeat(8)}</p>${'</div>'.repeat(depth)}</body></html>`;
}

describe('mediaType', () => {
  it.each([
    ['text/html', 'text/html'],
    ['Text/HTML; Charset=UTF-8', 'text/html'],
    [' text/plain ;charset=utf-8', 'text/plain'],
    ['', ''],
  ])('reads %j as %j', (contentType, expected) => {
    expect(mediaType(contentType)).toBe(expected);
  });
});

describe('decodeBody', () => {
  it('reads UTF-8 when nothing says otherwise', () => {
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

  it.each([
    ['UTF-8', [0xef, 0xbb, 0xbf], utf8('<meta charset="windows-1252">café')],
    ['UTF-16LE', [0xff, 0xfe], utf16('<meta charset="windows-1252">café', true)],
    ['UTF-16BE', [0xfe, 0xff], utf16('<meta charset="windows-1252">café', false)],
  ])('follows a %s byte order mark before the header and the meta tag', (_case, bom, bytes) => {
    const text = decodeBody(withBom(bom, bytes), 'text/html; charset=windows-1252');
    expect(text).toBe('<meta charset="windows-1252">café');
  });

  it('reads a meta tag that says UTF-16 as UTF-8, as browsers do', () => {
    const html = '<html><head><meta charset="utf-16"><title>café</title>';
    expect(decodeBody(utf8(html), 'text/html')).toContain('<title>café</title>');
  });

  it('reads a page without a declaration as Windows-1252 when it is not valid UTF-8', () => {
    expect(decodeBody(latin1('<p>café</p>'), 'text/html')).toBe('<p>café</p>');
    expect(decodeBody(latin1('café'), 'text/plain')).toBe('café');
  });

  it('looks for the meta tag in the first 1024 bytes only', () => {
    const html = `<html><head>${' '.repeat(1024)}<meta charset="iso-8859-15">¤`;
    // Past the window, the meta tag is ignored: the bytes are guessed, Windows-1252 here.
    expect(decodeBody(latin1(html), 'text/html')).toContain('¤');
    expect(decodeBody(utf8(html), 'text/html')).toContain('¤');
  });

  it('ignores a meta tag in plain text', () => {
    expect(decodeBody(utf8('<meta charset="windows-1252">café'), 'text/plain')).toContain('café');
  });

  it('guesses the charset when the declared one is unknown', () => {
    expect(decodeBody(utf8('café'), 'text/html; charset=martian')).toBe('café');
    expect(decodeBody(latin1('café'), 'text/html; charset=martian')).toBe('café');
    expect(decodeBody(utf8('<meta charset="martian">café'), 'text/html')).toContain('café');
  });
});

describe('extractArticle', () => {
  it('gives the cleaned title and text of the article', async () => {
    const page = articlePage().replace(
      '<title>Le titre</title>',
      '<title>Le\u202e titre\u0007</title>',
    );
    const article = await extractArticle(page, SIGNAL);
    expect(article?.title).toBe('Le titre');
    expect(article?.text).toContain(`${PARAGRAPH.repeat(6).trim()}\n\nDeuxième paragraphe.`);
    expect(article?.truncated).toBe(false);
  });

  it('says when the text was cut', async () => {
    const article = await extractArticle(
      articlePage(`<p>${'mot '.repeat(MAX_TEXT_LENGTH)}</p>`),
      SIGNAL,
    );
    expect(article?.text).toHaveLength(MAX_TEXT_LENGTH);
    expect(article?.truncated).toBe(true);
  });

  it('finds nothing in a page without text', async () => {
    expect(await extractArticle('<html><body><img src="x"></body></html>', SIGNAL)).toBeNull();
  });

  it('runs in a process of its own, with bounded memory and none of the server environment', async () => {
    expect(EXTRACTOR_MEMORY_MB).toBe(256);
    vi.mocked(fork).mockClear();
    await extractArticle(articlePage(), SIGNAL);
    const options = vi.mocked(fork).mock.calls[0]?.[2];
    // The server's secrets (access code, model key) never reach the code that reads pages.
    expect(options?.env).toEqual({});
    expect(options?.execArgv).toEqual([`--max-old-space-size=${String(EXTRACTOR_MEMORY_MB)}`]);
  });

  it('keeps the server running while a page takes long to go through', async () => {
    const controller = new AbortController();
    const pending = extractArticle(nestedPage(2000), controller.signal);
    // The server stays free: its timers fire while the extraction process works.
    let ticks = 0;
    const interval = setInterval(() => {
      ticks += 1;
    }, 5);
    try {
      await vi.waitFor(
        () => {
          expect(ticks).toBeGreaterThanOrEqual(20);
        },
        { timeout: 2000 },
      );
    } finally {
      clearInterval(interval);
    }
    controller.abort(new Error('stop'));
    await expect(pending).rejects.toThrow('stop');
  });

  it('kills the extraction as soon as the page is abandoned', async () => {
    vi.mocked(fork).mockClear();
    const controller = new AbortController();
    const pending = extractArticle(nestedPage(10_000), controller.signal);
    const started = Date.now();
    setTimeout(() => {
      controller.abort(new Error('stop'));
    }, 50);
    await expect(pending).rejects.toThrow('stop');
    expect(Date.now() - started).toBeLessThan(2000);
    const child = vi.mocked(fork).mock.results[0]?.value as ChildProcess;
    await vi.waitFor(() => {
      expect(child.signalCode).toBe('SIGKILL');
    });
  });

  it('does not start once the page is abandoned', async () => {
    await expect(
      extractArticle(articlePage(), AbortSignal.abort(new Error('gone'))),
    ).rejects.toThrow('gone');
  });

  it('finds nothing, and the server lives on, when the extraction runs out of memory', async () => {
    // Far more than the extraction may hold, all of it parsed before the element limit applies.
    // In a worker thread, V8 sometimes aborts the whole process on this page: hence a process.
    const huge = `<p>${'<b>x</b>'.repeat(2_000_000)}</p>`;
    expect(await extractArticle(huge, SIGNAL)).toBeNull();
  }, 30_000);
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

  it('keeps the zero-width joiner and non-joiner, which some scripts and emoji need', () => {
    expect(cleanTitle('👩\u200d💻 می\u200cخواهم')).toBe('👩\u200d💻 می\u200cخواهم');
  });

  it('never cuts a character in two', () => {
    const title = cleanTitle(`${'a'.repeat(MAX_TITLE_LENGTH - 1)}😀`);
    expect(title).toBe('a'.repeat(MAX_TITLE_LENGTH - 1));
  });
});

describe('cleanText', () => {
  it('collapses spaces and blank lines, and trims lines', () => {
    expect(cleanText('  un \t\u00a0 deux  \n\n\n\n  trois\r\nquatre  ')).toEqual({
      text: 'un deux\n\ntrois\nquatre',
      truncated: false,
    });
  });

  it('removes control, format and bidi characters but keeps line breaks', () => {
    expect(cleanText('a\u202eb\u0000c\u200bd\u2029e').text).toBe('abcd\ne');
  });

  it('keeps the zero-width joiner and non-joiner', () => {
    expect(cleanText('👩\u200d💻 می\u200cخواهم').text).toBe('👩\u200d💻 می\u200cخواهم');
  });

  it('cuts the text at MAX_TEXT_LENGTH characters, and says so', () => {
    expect(MAX_TEXT_LENGTH).toBe(8000);
    expect(cleanText('a'.repeat(MAX_TEXT_LENGTH + 10))).toEqual({
      text: 'a'.repeat(MAX_TEXT_LENGTH),
      truncated: true,
    });
    expect(cleanText('a'.repeat(MAX_TEXT_LENGTH))).toEqual({
      text: 'a'.repeat(MAX_TEXT_LENGTH),
      truncated: false,
    });
  });

  it('leaves no space at the end of a cut text', () => {
    expect(cleanText(`${'a'.repeat(MAX_TEXT_LENGTH - 1)} b`)).toEqual({
      text: 'a'.repeat(MAX_TEXT_LENGTH - 1),
      truncated: true,
    });
  });

  it('never cuts a character in two', () => {
    expect(cleanText(`${'a'.repeat(MAX_TEXT_LENGTH - 1)}😀`).text).toBe(
      'a'.repeat(MAX_TEXT_LENGTH - 1),
    );
  });
});
