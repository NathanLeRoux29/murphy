import { describe, expect, it } from 'vitest';
import { DEFAULT_PERSONALITY, PERSONALITY_MAX_LENGTH, personalitySchema } from './personality';

describe('personalitySchema', () => {
  it('accepts a normal text and trims its ends', () => {
    const result = personalitySchema.parse('  Tu es direct et efficace.  ');
    expect(result).toBe('Tu es direct et efficace.');
  });

  it('accepts a multi-line text with newlines inside', () => {
    const result = personalitySchema.parse('Tu es direct.\nTu réponds en français.');
    expect(result).toBe('Tu es direct.\nTu réponds en français.');
  });

  it('rejects an empty text after trimming', () => {
    expect(personalitySchema.safeParse('   ').success).toBe(false);
  });

  it('rejects a text longer than the limit', () => {
    expect(personalitySchema.safeParse('a'.repeat(PERSONALITY_MAX_LENGTH)).success).toBe(true);
    expect(personalitySchema.safeParse('a'.repeat(PERSONALITY_MAX_LENGTH + 1)).success).toBe(false);
  });

  it('counts limits in Unicode code points, not UTF-16 code units', () => {
    // A pictogram counts as 2 UTF-16 units but 1 code point: it must count as one character.
    expect(personalitySchema.safeParse('🙂'.repeat(PERSONALITY_MAX_LENGTH)).success).toBe(true);
    expect(personalitySchema.safeParse('🙂'.repeat(PERSONALITY_MAX_LENGTH + 1)).success).toBe(
      false,
    );
  });

  it('checks the length after trimming the ends', () => {
    const padded = `  ${'a'.repeat(PERSONALITY_MAX_LENGTH)}\n`;
    expect(personalitySchema.safeParse(padded).success).toBe(true);
  });

  it('rejects values that are not strings', () => {
    expect(personalitySchema.safeParse(42).success).toBe(false);
    expect(personalitySchema.safeParse(null).success).toBe(false);
  });
});

describe('PERSONALITY_MAX_LENGTH', () => {
  it('is fixed at 4000 characters, as decided in the design', () => {
    expect(PERSONALITY_MAX_LENGTH).toBe(4000);
  });
});

describe('DEFAULT_PERSONALITY', () => {
  it('is a non-empty text accepted by the schema', () => {
    expect(DEFAULT_PERSONALITY.length).toBeGreaterThan(0);
    expect(personalitySchema.safeParse(DEFAULT_PERSONALITY).success).toBe(true);
  });

  it('presents Murphy without personal data', () => {
    expect(DEFAULT_PERSONALITY).toContain('Murphy');
    expect(DEFAULT_PERSONALITY).not.toMatch(/https?:\/\//);
  });
});
