import { describe, expect, it } from 'vitest';
import { briefingTitle } from './briefing';
import { createDb } from './client';

/** 2026-12-18T07:30:00.000Z, a Friday. */
const NOW = Date.UTC(2026, 11, 18, 7, 30);

function db() {
  return createDb(':memory:', {
    migrationsFolder: new URL('../../drizzle', import.meta.url).pathname,
    now: () => NOW,
  });
}

describe('briefingTitle', () => {
  it('names the day in French, its weekday and its month in full, without the year', () => {
    expect(briefingTitle('2026-12-18')).toBe('Briefing du vendredi 18 décembre');
    expect(briefingTitle('2026-12-21')).toBe('Briefing du lundi 21 décembre');
    expect(briefingTitle('2027-08-15')).toBe('Briefing du dimanche 15 août');
  });

  it('says « 1er » for the first day of a month', () => {
    expect(briefingTitle('2027-01-01')).toBe('Briefing du vendredi 1er janvier');
  });
});

describe('briefing store', () => {
  it('creates the conversation of a day once, titled, then finds it again', () => {
    const base = db();
    const id = base.briefing.dayConversation('2026-12-18');

    expect(base.conversations.get(id)?.title).toBe('Briefing du vendredi 18 décembre');
    expect(base.briefing.dayConversation('2026-12-18')).toBe(id);
    expect(base.conversations.list()).toHaveLength(1);
    expect(base.briefing.conversationDay(id)).toBe('2026-12-18');
  });

  it('gives each day its own conversation', () => {
    const base = db();
    const today = base.briefing.dayConversation('2026-12-18');
    const tomorrow = base.briefing.dayConversation('2026-12-19');

    expect(tomorrow).not.toBe(today);
    expect(base.briefing.conversationDay(tomorrow)).toBe('2026-12-19');
  });

  it('knows no day for any other conversation', () => {
    const base = db();
    expect(base.briefing.conversationDay(base.conversations.create().id)).toBeUndefined();
  });

  it('forgets the link when the owner deletes the conversation, and creates another one', () => {
    const base = db();
    const id = base.briefing.dayConversation('2026-12-18');
    base.conversations.remove(id);

    expect(base.briefing.conversationDay(id)).toBeUndefined();
    const again = base.briefing.dayConversation('2026-12-18');
    expect(again).not.toBe(id);
    expect(base.conversations.get(again)?.title).toBe('Briefing du vendredi 18 décembre');
  });
});
