import { describe, expect, it } from 'vitest';
import {
  cleanLine,
  cleanLineSchema,
  isVisibleText,
  shortenedLine,
  withoutHiddenCharacters,
} from './text';

/** Kept: the joiners of Persian, Indic scripts and emoji, and the emoji variation selector. */
const KEPT = new Set([0x200c, 0x200d, 0xfe0f]);

/**
 * What a reader cannot see, as Unicode defines it: other characters (controls, formats, private
 * use, surrogates, unassigned), line and paragraph separators, default ignorable characters, and
 * the blank Braille pattern that fonts draw empty.
 */
const UNSEEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u;

describe('isVisibleText', () => {
  it('keeps letters, accents, spaces, punctuation and emoji', () => {
    for (const text of [
      'Habite à Annecy',
      'Œuvre « été » — 12\u00A0h',
      '\u{1F468}\u200D\u{1F469}\u200D\u{1F467} ❤\uFE0F \u{1F44D}\u{1F3FD}',
      'می\u200Cخواهم',
      'क्\u200Dष',
    ]) {
      expect(isVisibleText(text)).toBe(true);
    }
  });

  it('refuses every character a reader cannot see, all of Unicode checked', () => {
    const mismatches: string[] = [];
    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
      // A surrogate code point gives a lone surrogate.
      const text = String.fromCodePoint(codePoint);
      const expected = KEPT.has(codePoint) || !UNSEEN.test(text);
      if (isVisibleText(text) !== expected) mismatches.push(codePoint.toString(16));
    }
    expect(mismatches).toEqual([]);
  });
});

describe('withoutHiddenCharacters', () => {
  it('removes what a reader cannot see, the joiners and VS16 kept', () => {
    expect(
      withoutHiddenCharacters(
        '\u202Ea\u202C b\u200Bc\u00AD d\uFE0E e\u034F f\u{E0041}g\u0007h\u2028i',
      ),
    ).toBe('a bc d e fghi');
    const kept = '\u{1F468}\u200D\u{1F469} \u2764\uFE0F \u0645\u06CC\u200C\u062E';
    expect(withoutHiddenCharacters(kept)).toBe(kept);
  });

  it('turns the blank fillers into spaces: they stand between words', () => {
    expect(withoutHiddenCharacters('a\u2800b\u3164c\uFFA0d\u115Fe\u1160f')).toBe('a b c d e f');
  });

  it('leaves only visible text, all of Unicode checked', () => {
    // By batches of 2 000 characters, each between letters as in « aXb », which keep each
    // surrogate alone; a batch refused is checked again character by character.
    const cleanedOf = (codePoints: readonly number[]): string =>
      withoutHiddenCharacters(
        `a${codePoints.map((codePoint) => String.fromCodePoint(codePoint)).join('b')}b`,
      );
    const left: string[] = [];
    for (let start = 0; start <= 0x10ffff; start += 2000) {
      const end = Math.min(start + 2000, 0x110000);
      const batch = Array.from({ length: end - start }, (_, index) => start + index);
      if (isVisibleText(cleanedOf(batch))) continue;
      for (const codePoint of batch) {
        if (!isVisibleText(cleanedOf([codePoint]))) left.push(codePoint.toString(16));
      }
    }
    expect(left).toEqual([]);
  });
});

describe('cleanLine', () => {
  it('makes one line of visible text: separators to spaces, hidden characters out, NFC', () => {
    expect(cleanLine('  genou\u200B\ndroit\u2800 Cafe\u0301  ')).toBe('genou droit Caf\u00E9');
  });
});

describe('cleanLineSchema', () => {
  it('cleans, then wants 1 to max code points', () => {
    expect(cleanLineSchema(20).parse('  genou\u200B\ndroit  ')).toBe('genou droit');
    expect(cleanLineSchema(5).safeParse('abcde').success).toBe(true);
    expect(cleanLineSchema(5).safeParse('abcdef').success).toBe(false);
    expect(cleanLineSchema(2).safeParse('\u{1F3C3}\u{1F3C3}').success).toBe(true);
  });

  it('refuses a text empty once cleaned', () => {
    expect(cleanLineSchema(5).safeParse(' \u200B\n ').success).toBe(false);
  });
});

describe('shortenedLine', () => {
  it('gives back a line that fits, as it is', () => {
    expect(shortenedLine('Faire mariner', 13)).toBe('Faire mariner');
  });

  it('cuts a longer line by code points, an ellipsis ending it, no blank before', () => {
    expect(shortenedLine('Faire mariner le poulet', 14)).toBe('Faire mariner…');
    expect(shortenedLine('ééééé', 3)).toBe('éé…');
    expect(Array.from(shortenedLine('😀'.repeat(10), 5))).toHaveLength(5);
  });
});
