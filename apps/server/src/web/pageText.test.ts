import { isVisibleText } from '@murphy/shared';
import { describe, expect, it } from 'vitest';

import {
  cleanText,
  cleanTitle,
  decodeBody,
  MAX_TEXT_LENGTH,
  MAX_TITLE_LENGTH,
  mediaType,
} from './pageText.js';

const latin1 = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const utf8 = (text: string) => new TextEncoder().encode(text);
const withBom = (bom: number[], bytes: Uint8Array) => Uint8Array.from([...bom, ...bytes]);
const utf16 = (text: string, littleEndian: boolean) => {
  const bytes = new Uint8Array(text.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < text.length; i += 1) view.setUint16(i * 2, text.charCodeAt(i), littleEndian);
  return bytes;
};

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

/**
 * How many characters a batch of the check of all of Unicode holds: 60 characters of two UTF-16
 * units at most, with their spaces and « Page … fictive », stay under `MAX_TITLE_LENGTH`.
 */
const TITLE_BATCH = 60;

/** Every code point of Unicode, surrogates included, by batches of `size`. */
function* unicodeBatches(size: number): Generator<number[]> {
  for (let start = 0; start <= 0x10ffff; start += size) {
    const end = Math.min(start + size, 0x110000);
    yield Array.from({ length: end - start }, (_, index) => start + index);
  }
}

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

  it('removes every character the sources refuse, blank fillers becoming spaces', () => {
    expect(
      cleanTitle('Coeur\uFE0E \u2800\u2800Paris\u3164x \u034Fy \u180Bz\uFE00 \u2764\uFE0F'),
    ).toBe('Coeur Paris x y z \u2764\uFE0F');
  });

  it('gives a title the sources accept, whatever the page holds', () => {
    // All of Unicode, by batches: each character between spaces, as in « Page X fictive », a
    // batch short enough never to be cut, so that every character reaches the check. The
    // spaces keep each surrogate alone. A batch refused is checked again character by character.
    const titleOf = (codePoints: readonly number[]): string =>
      cleanTitle(
        `Page ${codePoints.map((codePoint) => String.fromCodePoint(codePoint)).join(' ')} fictive`,
      );
    const refused: string[] = [];
    let cut = 0;
    for (const batch of unicodeBatches(TITLE_BATCH)) {
      const title = titleOf(batch);
      if (!title.endsWith(' fictive')) cut += 1;
      if (isVisibleText(title)) continue;
      for (const codePoint of batch) {
        if (!isVisibleText(titleOf([codePoint]))) refused.push(codePoint.toString(16));
      }
    }
    expect(cut).toBe(0);
    expect(refused).toEqual([]);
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
