import { describe, expect, it } from 'vitest';
import {
  ACCESS_TOKEN_MIN_LENGTH,
  ACCESS_TOKEN_PLACEHOLDER,
  accessTokenProblem,
} from './accessToken';

describe('accessTokenProblem', () => {
  it('exposes the server rules: 16 characters minimum and the example placeholder', () => {
    expect(ACCESS_TOKEN_MIN_LENGTH).toBe(16);
    expect(ACCESS_TOKEN_PLACEHOLDER).toBe('remplace-moi');
  });

  it.each([
    'a'.repeat(16),
    'A-b_c!d~e0123456789',
    // Every printable ASCII character, space excluded.
    Array.from({ length: 0x7e - 0x21 + 1 }, (_, i) => String.fromCharCode(0x21 + i)).join(''),
  ])('accepts a valid code (%j)', (token) => {
    expect(accessTokenProblem(token)).toBeNull();
  });

  it('reports an empty code as empty', () => {
    expect(accessTokenProblem('')).toBe('empty');
  });

  it.each([
    `${'a'.repeat(16)} b`,
    ` ${'a'.repeat(16)}`,
    `${'a'.repeat(16)}\tb`,
    `${'a'.repeat(16)}\nb`,
    `${'a'.repeat(15)}é`,
    `${'a'.repeat(15)}\u0000`,
    `${'a'.repeat(15)}\u007f`,
    'é',
  ])('reports a code that is not printable ASCII without space (%j)', (token) => {
    expect(accessTokenProblem(token)).toBe('invalid_characters');
  });

  it.each(['remplace-moi', 'remplace-moi-et-plus-long'])(
    'reports a code that starts with the example placeholder (%j)',
    (token) => {
      expect(accessTokenProblem(token)).toBe('placeholder');
    },
  );

  it('accepts the placeholder anywhere but at the start', () => {
    expect(accessTokenProblem('x-remplace-moi-plus-long')).toBeNull();
  });

  it('reports a 15-character code as too short and accepts a 16-character one', () => {
    expect(accessTokenProblem('a'.repeat(15))).toBe('too_short');
    expect(accessTokenProblem('a'.repeat(16))).toBeNull();
  });

  it('checks the characters before the placeholder, and the placeholder before the length', () => {
    expect(accessTokenProblem('remplace-moi é')).toBe('invalid_characters');
    expect(accessTokenProblem('a b')).toBe('invalid_characters');
    expect(accessTokenProblem('remplace-moi')).toBe('placeholder');
  });
});
