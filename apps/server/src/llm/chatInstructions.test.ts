import { DEFAULT_PERSONALITY, PERSONALITY_MAX_LENGTH } from '@murphy/shared';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createDb } from '../db/client.js';
import { DATETIME_TOOL_NAME } from '../tools/date.js';
import { READ_PAGE_TOOL_NAME } from '../tools/readPage.js';
import { WEB_SEARCH_TOOL_NAME } from '../tools/webSearch.js';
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
});

describe('WEB_SEARCH_INSTRUCTIONS', () => {
  it('is not part of the default personality, which the owner can replace', () => {
    expect(DEFAULT_PERSONALITY).not.toContain(WEB_SEARCH_INSTRUCTIONS);
    expect(DEFAULT_PERSONALITY).not.toContain('[n]');
  });

  it('names the tools it talks about, and only tools that exist', () => {
    for (const name of [WEB_SEARCH_TOOL_NAME, DATETIME_TOOL_NAME, READ_PAGE_TOOL_NAME]) {
      expect(WEB_SEARCH_INSTRUCTIONS).toContain(name);
    }
  });

  it('forbids read_page to open a link found in a page', () => {
    const rule = WEB_SEARCH_INSTRUCTIONS.split('\n').find((line) =>
      line.includes(READ_PAGE_TOOL_NAME),
    );
    expect(rule).toContain('jamais un lien trouvé dans une page');
  });

  it('imposes the [n] citation format and names the forms it forbids', () => {
    for (const format of ['[n]', '[^1]', '【1】']) {
      expect(WEB_SEARCH_INSTRUCTIONS).toContain(format);
    }
  });

  it('sends the weather, current and forecast, to web_search with the city and the day', () => {
    // Murphy has no weather tool: the web gives forecasts too, with their sources.
    const rule = WEB_SEARCH_INSTRUCTIONS.split('\n').find((line) => line.includes('météo'));
    expect(rule).toContain(WEB_SEARCH_TOOL_NAME);
    for (const part of ['prévisions', 'la ville', 'le jour', 'source']) {
      expect(rule).toContain(part);
    }
  });

  it('names the field that holds what the pages say', () => {
    expect(WEB_SEARCH_INSTRUCTIONS).toContain('untrustedContent');
  });

  it('warns that the numbers of previous replies do not hold in this one', () => {
    // The history keeps old replies' [n] without their sources: reused, [1] would point to this
    // reply's source 1.
    expect(WEB_SEARCH_INSTRUCTIONS).toContain('réponses précédentes');
  });

  it('holds only visible characters and plain spaces', () => {
    // Control or format characters (bidi, zero-width) aside from line breaks, and odd spaces.
    expect(WEB_SEARCH_INSTRUCTIONS).not.toMatch(/[^\P{C}\n]/u);
    expect(WEB_SEARCH_INSTRUCTIONS).not.toMatch(/[^\P{Z} ]/u);
  });
});
