import { DEFAULT_PERSONALITY, PERSONALITY_MAX_LENGTH } from '@murphy/shared';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createDb } from '../db/client.js';
import { chatInstructions } from './chatInstructions.js';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

describe('chatInstructions', () => {
  it('returns the default personality when nothing is stored', () => {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    expect(chatInstructions(db)).toBe(DEFAULT_PERSONALITY);
  });

  it('returns the stored personality once it has been recorded', () => {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    db.settings.put('personality', 'Tu es direct et efficace.');
    expect(chatInstructions(db)).toBe('Tu es direct et efficace.');
  });

  it('falls back to the default on an empty value written outside the API', () => {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    db.settings.put('personality', '   ');
    expect(chatInstructions(db)).toBe(DEFAULT_PERSONALITY);
  });

  it('truncates an oversized value written outside the API', () => {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    db.settings.put('personality', 'a'.repeat(PERSONALITY_MAX_LENGTH + 1));
    expect(chatInstructions(db)).toBe('a'.repeat(PERSONALITY_MAX_LENGTH));
  });
});
