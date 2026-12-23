import { describe, expect, it } from 'vitest';

import { shortened, withoutControls } from './text.js';

/** « é » written as « e » and a combining acute accent: one character on screen, two code points. */
const E_ACUTE = 'e\u0301';
/** The French flag: two regional indicators, one character on screen. */
const FLAG = '\u{1F1EB}\u{1F1F7}';

function codePoints(text: string): number {
  return Array.from(text).length;
}

describe('shortened', () => {
  it('keeps a text within the limit as is', () => {
    expect(shortened('crêpes', 60)).toBe('crêpes');
    expect(shortened('a'.repeat(60), 60)).toBe('a'.repeat(60));
    expect(shortened(E_ACUTE.repeat(30), 60)).toBe(E_ACUTE.repeat(30));
  });

  it('cuts a longer one to the limit with an ellipsis, counting code points, not UTF-16 units', () => {
    expect(shortened(`${'é'.repeat(59)}🥞${'x'.repeat(10)}`, 60)).toBe(`${'é'.repeat(59)}…`);
    expect(shortened('🥞'.repeat(61), 60)).toBe(`${'🥞'.repeat(59)}…`);
  });

  it('never leaves blanks before the ellipsis', () => {
    expect(shortened(`${'a'.repeat(57)}   b`, 60)).toBe(`${'a'.repeat(57)}…`);
  });

  it('never splits a letter from its combining accent', () => {
    const cut = shortened(E_ACUTE.repeat(40), 60);
    // 29 letters with their accent: a 30th would need code points 59 and 60, past the ellipsis.
    expect(cut).toBe(`${E_ACUTE.repeat(29)}…`);
    expect(codePoints(cut)).toBeLessThanOrEqual(60);
  });

  it('never splits a flag', () => {
    // The limit falls in the middle of the 30th flag: it is left out whole.
    const cut = shortened(FLAG.repeat(40), 60);
    expect(cut).toBe(`${FLAG.repeat(29)}…`);
    expect(codePoints(cut)).toBeLessThanOrEqual(60);
  });

  it('cuts by code points when the first character alone is longer than the limit', () => {
    // Rather than an ellipsis alone: something of the text stays readable.
    const cut = shortened(`a${'\u0301'.repeat(20)}b`, 10);
    expect(cut).toBe(`a${'\u0301'.repeat(8)}…`);
    expect(codePoints(cut)).toBe(10);
  });
});

describe('withoutControls', () => {
  it('removes the control and invisible format characters, keeping line breaks and tabs', () => {
    expect(withoutControls('a\u0007b\u202Ec\u200Bd\u{E0041}e\u2028f\u0085g\n\th')).toBe(
      'abcdefg\n\th',
    );
  });
});
