import { describe, expect, it } from 'vitest';
import { isVisibleText } from './text';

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
