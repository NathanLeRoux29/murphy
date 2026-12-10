import { describe, expect, it } from 'vitest';

import { remindersModelResultSchema } from './remindersModelResult.js';

const REMINDER_ID = '00000000-0000-4000-8000-000000000001';

/** A reminder as the model reads it: its text under an untrusted key. */
function reminder(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: REMINDER_ID,
    untrustedText: 'Sortir les poubelles',
    dueAt: '2026-12-14T08:00:00.000Z',
    timeZone: 'Europe/Paris',
    repeat: { kind: 'weekly', weekdays: [1] },
    seriesTime: '08:00',
    ...overrides,
  };
}

describe('remindersModelResultSchema', () => {
  it('reads the result of a listing, empty or not', () => {
    const result = { action: 'listed', reminders: [reminder()] };
    expect(remindersModelResultSchema.parse(result)).toEqual(result);
    expect(remindersModelResultSchema.parse({ action: 'listed', reminders: [] })).toEqual({
      action: 'listed',
      reminders: [],
    });
    expect(remindersModelResultSchema.safeParse({ action: 'listed' }).success).toBe(false);
  });

  it('reads the result of a creation or a cancellation: the reminder touched', () => {
    for (const action of ['created', 'cancelled'] as const) {
      const result = { action, reminder: reminder() };
      expect(remindersModelResultSchema.parse(result)).toEqual(result);
      expect(remindersModelResultSchema.safeParse({ action }).success).toBe(false);
      expect(
        remindersModelResultSchema.safeParse({ action, reminders: [reminder()] }).success,
      ).toBe(false);
    }
  });

  it('refuses an unknown action, and a text with a line break or beyond its 120 characters', () => {
    expect(
      remindersModelResultSchema.safeParse({ action: 'renamed', reminder: reminder() }).success,
    ).toBe(false);
    expect(
      remindersModelResultSchema.safeParse({
        action: 'created',
        reminder: reminder({ untrustedText: 'deux\nlignes' }),
      }).success,
    ).toBe(false);
    expect(
      remindersModelResultSchema.safeParse({
        action: 'created',
        reminder: reminder({ untrustedText: 'x'.repeat(121) }),
      }).success,
    ).toBe(false);
  });

  it('round-trips through JSON, as the stream and the saved bubbles carry it', () => {
    const result = { action: 'created', reminder: reminder() };
    expect(remindersModelResultSchema.parse(JSON.parse(JSON.stringify(result)))).toEqual(result);
  });
});
