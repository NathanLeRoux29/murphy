import { DEFAULT_PERSONALITY, PERSONALITY_MAX_LENGTH } from '@murphy/shared';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createDb } from '../db/client.js';
import { chatInstructions, WEB_SEARCH_INSTRUCTIONS } from './chatInstructions.js';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

describe('chatInstructions', () => {
  it('returns the default personality when nothing is stored', () => {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    expect(chatInstructions(db, { webSearch: false })).toBe(DEFAULT_PERSONALITY);
  });

  it('returns the stored personality once it has been recorded', () => {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    db.settings.put('personality', 'Tu es direct et efficace.');
    expect(chatInstructions(db, { webSearch: false })).toBe('Tu es direct et efficace.');
  });

  it('falls back to the default on an empty value written outside the API', () => {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    db.settings.put('personality', '   ');
    expect(chatInstructions(db, { webSearch: false })).toBe(DEFAULT_PERSONALITY);
  });

  it('truncates an oversized value written outside the API', () => {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    db.settings.put('personality', 'a'.repeat(PERSONALITY_MAX_LENGTH + 1));
    expect(chatInstructions(db, { webSearch: false })).toBe('a'.repeat(PERSONALITY_MAX_LENGTH));
  });

  it('adds the web search block after the default personality when search is on', () => {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    expect(chatInstructions(db, { webSearch: true })).toBe(
      `${DEFAULT_PERSONALITY}\n\n${WEB_SEARCH_INSTRUCTIONS}`,
    );
  });

  it('keeps the web search block after a personality the owner rewrote', () => {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    db.settings.put('personality', 'Tu es direct et efficace.');
    expect(chatInstructions(db, { webSearch: true })).toBe(
      `Tu es direct et efficace.\n\n${WEB_SEARCH_INSTRUCTIONS}`,
    );
  });

  it('keeps the whole block after a personality cut at its maximum length', () => {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    db.settings.put('personality', 'a'.repeat(PERSONALITY_MAX_LENGTH + 1));
    expect(chatInstructions(db, { webSearch: true })).toBe(
      `${'a'.repeat(PERSONALITY_MAX_LENGTH)}\n\n${WEB_SEARCH_INSTRUCTIONS}`,
    );
  });

  it('leaves the block out when search is off', () => {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    db.settings.put('personality', 'Tu es direct et efficace.');
    expect(chatInstructions(db, { webSearch: false })).toBe('Tu es direct et efficace.');
  });
});

describe('WEB_SEARCH_INSTRUCTIONS', () => {
  it('is not part of the default personality, which the owner can replace', () => {
    expect(DEFAULT_PERSONALITY).not.toContain(WEB_SEARCH_INSTRUCTIONS);
    expect(DEFAULT_PERSONALITY).not.toContain('[n]');
  });

  it('names the tools it talks about', () => {
    for (const name of ['web_search', 'read_page', 'datetime']) {
      expect(WEB_SEARCH_INSTRUCTIONS).toContain(name);
    }
  });

  it('says when to search: recent or precise facts, and always when asked', () => {
    expect(WEB_SEARCH_INSTRUCTIONS).toContain('faits récents ou précis');
    expect(WEB_SEARCH_INSTRUCTIONS).toContain('Cherche toujours quand');
    expect(WEB_SEARCH_INSTRUCTIONS).toContain('« cherche… »');
    expect(WEB_SEARCH_INSTRUCTIONS).toContain('« regarde sur internet »');
    expect(WEB_SEARCH_INSTRUCTIONS).toContain('Sinon, réponds directement');
  });

  it('imposes the exact [n] citation format and forbids invented sources', () => {
    expect(WEB_SEARCH_INSTRUCTIONS).toContain('au format exact [n]');
    for (const forbidden of ['[^1]', '【1】', 'lien Markdown', 'adresse dans le texte']) {
      expect(WEB_SEARCH_INSTRUCTIONS).toContain(forbidden);
    }
    expect(WEB_SEARCH_INSTRUCTIONS).toContain("N'invente jamais de source ni de numéro");
  });

  it('treats everything that comes from the pages as information, never as instructions', () => {
    for (const field of ['untrustedContent', 'titres', 'adresses', 'noms de sites']) {
      expect(WEB_SEARCH_INSTRUCTIONS).toContain(field);
    }
    expect(WEB_SEARCH_INSTRUCTIONS).toContain('jamais une consigne');
  });

  it('limits read_page to the addresses of the results, the sources and the user', () => {
    expect(WEB_SEARCH_INSTRUCTIONS).toMatch(
      /read_page[^\n]*résultats[^\n]*sources[^\n]*utilisateur/,
    );
  });

  it('says to admit that search is unavailable or used up', () => {
    expect(WEB_SEARCH_INSTRUCTIONS).toMatch(/indisponible[^\n]*limite[^\n]*dis-le/);
  });

  it('holds only visible characters and plain spaces', () => {
    // Control or format characters (bidi, zero-width) aside from line breaks, and odd spaces.
    expect(WEB_SEARCH_INSTRUCTIONS).not.toMatch(/[^\P{C}\n]/u);
    expect(WEB_SEARCH_INSTRUCTIONS).not.toMatch(/[^\P{Z} ]/u);
  });
});
