import { describe, expect, it } from 'vitest';
import {
  MAX_ACTIVE_REMINDERS,
  MAX_PAST_REMINDER_IDS,
  pastRemindersQuerySchema,
  MAX_REMINDER_TEXT_LENGTH,
  MAX_RUNNING_TIMERS,
  MAX_TIMER_DURATION_MS,
  MIN_TIMER_DURATION_MS,
  createReminderRequestSchema,
  createTimerRequestSchema,
  reminderDoneRequestSchema,
  reminderListResponseSchema,
  reminderSchema,
  reminderToolResultSchema,
  snoozeReminderRequestSchema,
  timerListResponseSchema,
  timerToolResultSchema,
  timerSchema,
  updateReminderRequestSchema,
} from './reminders';

const ID = '00000000-0000-4000-8000-000000000001';

/** A reminder the schemas must accept, as the server answers with one. */
function reminder(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: ID,
    text: 'Sortir les poubelles',
    dueAt: '2026-12-14T08:00:00.000Z',
    timeZone: 'Europe/Paris',
    repeat: { kind: 'none' },
    status: 'active',
    doneAt: null,
    seriesTime: '08:00',
    ...overrides,
  };
}

describe('reminderSchema', () => {
  it('accepts a complete reminder', () => {
    expect(reminderSchema.parse(reminder())).toEqual(reminder());
  });

  it('accepts every kind of repetition', () => {
    for (const repeat of [
      { kind: 'none' },
      { kind: 'daily' },
      { kind: 'weekly', weekdays: [1, 3] },
      { kind: 'monthly', monthDay: 31 },
    ]) {
      expect(reminderSchema.parse(reminder({ repeat })).repeat).toEqual(repeat);
    }
  });

  it('refuses an unknown weekday, an empty week and a day of month out of range', () => {
    expect(
      reminderSchema.safeParse(reminder({ repeat: { kind: 'weekly', weekdays: [7] } })).success,
    ).toBe(false);
    expect(
      reminderSchema.safeParse(reminder({ repeat: { kind: 'weekly', weekdays: [] } })).success,
    ).toBe(false);
    expect(
      reminderSchema.safeParse(reminder({ repeat: { kind: 'monthly', monthDay: 0 } })).success,
    ).toBe(false);
    expect(
      reminderSchema.safeParse(reminder({ repeat: { kind: 'monthly', monthDay: 32 } })).success,
    ).toBe(false);
  });

  it('refuses a text with a line break or a hidden character, like the memory', () => {
    expect(reminderSchema.safeParse(reminder({ text: 'deux\nlignes' })).success).toBe(false);
    expect(reminderSchema.safeParse(reminder({ text: 'invisi\u200bble' })).success).toBe(false);
  });

  it('refuses a text beyond 120 code points', () => {
    expect(reminderSchema.safeParse(reminder({ text: 'a'.repeat(121) })).success).toBe(false);
    expect(
      reminderSchema.safeParse(reminder({ text: 'a'.repeat(MAX_REMINDER_TEXT_LENGTH) })).success,
    ).toBe(true);
  });

  it('refuses an unknown status', () => {
    expect(reminderSchema.safeParse(reminder({ status: 'running' })).success).toBe(false);
  });

  it('refuses an offset datetime: UTC with a Z suffix only', () => {
    expect(reminderSchema.safeParse(reminder({ dueAt: '2026-12-14T08:00:00+01:00' })).success).toBe(
      false,
    );
  });

  it('refuses a series time that is not an hour of the day, and reads one that is', () => {
    expect(reminderSchema.safeParse(reminder({ seriesTime: '8:00' })).success).toBe(false);
    expect(reminderSchema.safeParse(reminder({ seriesTime: '24:00' })).success).toBe(false);
    expect(reminderSchema.safeParse(reminder({ seriesTime: '08:00Z' })).success).toBe(false);
    expect(reminderSchema.parse(reminder({ seriesTime: '00:00' })).seriesTime).toBe('00:00');
    expect(reminderSchema.parse(reminder({ seriesTime: '23:59' })).seriesTime).toBe('23:59');
  });
});

describe('timerSchema', () => {
  it('accepts a timer without a label', () => {
    expect(
      timerSchema.parse({
        id: ID,
        label: null,
        endsAt: '2026-12-14T08:00:00.000Z',
        status: 'running',
      }),
    ).toEqual({ id: ID, label: null, endsAt: '2026-12-14T08:00:00.000Z', status: 'running' });
  });

  it('refuses an unknown status', () => {
    expect(
      timerSchema.safeParse({
        id: ID,
        label: null,
        endsAt: '2026-12-14T08:00:00.000Z',
        status: 'active',
      }).success,
    ).toBe(false);
  });
});

describe('createReminderRequestSchema', () => {
  it('fills the repetition with none and the time zone with the server default when absent', () => {
    expect(
      createReminderRequestSchema.parse({
        text: 'Appeler le garage',
        dueAt: '2026-12-14T08:00:00.000Z',
      }),
    ).toEqual({
      text: 'Appeler le garage',
      dueAt: '2026-12-14T08:00:00.000Z',
      timeZone: undefined,
      repeat: { kind: 'none' },
    });
  });

  it('refuses an empty or over-long text', () => {
    expect(
      createReminderRequestSchema.safeParse({ text: '   ', dueAt: '2026-12-14T08:00:00.000Z' })
        .success,
    ).toBe(false);
    expect(
      createReminderRequestSchema.safeParse({
        text: 'a'.repeat(MAX_REMINDER_TEXT_LENGTH + 1),
        dueAt: '2026-12-14T08:00:00.000Z',
      }).success,
    ).toBe(false);
  });
});

describe('updateReminderRequestSchema', () => {
  it('accepts a change of one field alone', () => {
    expect(updateReminderRequestSchema.parse({ text: 'Nouveau texte' })).toEqual({
      text: 'Nouveau texte',
    });
    expect(
      updateReminderRequestSchema.parse({ repeat: { kind: 'weekly', weekdays: [6] } }),
    ).toEqual({ repeat: { kind: 'weekly', weekdays: [6] } });
  });

  it('refuses an empty change', () => {
    expect(updateReminderRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('snoozeReminderRequestSchema', () => {
  it('accepts ten minutes or one hour, with the occurrence put off, in UTC', () => {
    expect(
      snoozeReminderRequestSchema.parse({
        minutes: 10,
        dueAt: '2026-12-14T08:00:00.000Z',
      }),
    ).toEqual({ minutes: 10, dueAt: '2026-12-14T08:00:00.000Z' });
    expect(
      snoozeReminderRequestSchema.parse({
        minutes: 60,
        dueAt: '2026-12-14T08:00:00.000Z',
      }),
    ).toEqual({ minutes: 60, dueAt: '2026-12-14T08:00:00.000Z' });
    expect(
      snoozeReminderRequestSchema.safeParse({ minutes: 5, dueAt: '2026-12-14T08:00:00.000Z' })
        .success,
    ).toBe(false);
    expect(
      snoozeReminderRequestSchema.safeParse({ minutes: 1440, dueAt: '2026-12-14T08:00:00.000Z' })
        .success,
    ).toBe(false);
  });

  it('refuses a body without the occurrence said, an offset one or an invalid one', () => {
    expect(snoozeReminderRequestSchema.safeParse({ minutes: 10 }).success).toBe(false);
    expect(
      snoozeReminderRequestSchema.safeParse({ minutes: 10, dueAt: '2026-12-14T08:00:00+01:00' })
        .success,
    ).toBe(false);
    expect(
      snoozeReminderRequestSchema.safeParse({ minutes: 10, dueAt: 'pas une date' }).success,
    ).toBe(false);
  });
});

describe('reminderDoneRequestSchema', () => {
  it('accepts the instant of the occurrence acknowledged, in UTC', () => {
    expect(reminderDoneRequestSchema.parse({ dueAt: '2026-12-14T08:00:00.000Z' })).toEqual({
      dueAt: '2026-12-14T08:00:00.000Z',
    });
  });

  it('refuses an absent, offset or invalid date', () => {
    expect(reminderDoneRequestSchema.safeParse({}).success).toBe(false);
    expect(
      reminderDoneRequestSchema.safeParse({ dueAt: '2026-12-14T08:00:00+01:00' }).success,
    ).toBe(false);
    expect(reminderDoneRequestSchema.safeParse({ dueAt: 'pas une date' }).success).toBe(false);
    expect(reminderDoneRequestSchema.safeParse({ dueAt: 123 }).success).toBe(false);
  });
});

describe('createTimerRequestSchema', () => {
  it('accepts a duration of one second to twenty-four hours, label optional', () => {
    expect(createTimerRequestSchema.parse({ durationMs: MIN_TIMER_DURATION_MS })).toEqual({
      durationMs: MIN_TIMER_DURATION_MS,
    });
    expect(
      createTimerRequestSchema.parse({ label: 'Pâtes', durationMs: MAX_TIMER_DURATION_MS }),
    ).toEqual({ label: 'Pâtes', durationMs: MAX_TIMER_DURATION_MS });
  });

  it('refuses a duration out of bounds and a label over-long or hidden', () => {
    expect(
      createTimerRequestSchema.safeParse({ durationMs: MIN_TIMER_DURATION_MS - 1 }).success,
    ).toBe(false);
    expect(
      createTimerRequestSchema.safeParse({ durationMs: MAX_TIMER_DURATION_MS + 1 }).success,
    ).toBe(false);
    expect(createTimerRequestSchema.safeParse({ durationMs: 1.5 }).success).toBe(false);
    expect(
      createTimerRequestSchema.safeParse({ label: 'a\u200bb', durationMs: 60_000 }).success,
    ).toBe(false);
  });
});

describe('lists', () => {
  it('keeps the reminders it can read, and leaves a damaged one out', () => {
    const list = reminderListResponseSchema.parse({
      reminders: [reminder(), { id: 'damaged' }, reminder({ text: 'Second' })],
    });
    expect(list.reminders).toHaveLength(2);
    expect(list.reminders[0]?.text).toBe('Sortir les poubelles');
    expect(list.reminders[1]?.text).toBe('Second');
  });

  it('keeps the timers it can read, and leaves a damaged one out', () => {
    const list = timerListResponseSchema.parse({
      timers: [
        { id: ID, label: null, endsAt: '2026-12-14T08:00:00.000Z', status: 'running' },
        { nope: true },
      ],
    });
    expect(list.timers).toHaveLength(1);
  });

  it('refuses a list without its field, like every response schema', () => {
    expect(reminderListResponseSchema.safeParse({}).success).toBe(false);
    expect(timerListResponseSchema.safeParse({}).success).toBe(false);
  });
});

describe('reminderToolResultSchema', () => {
  /** A reminder card, as the reminders tool returns one (its text plain, for the app). */
  function card(
    action = 'created',
    overrides: Partial<Record<string, unknown>> = {},
  ): Record<string, unknown> {
    return {
      action,
      reminder: {
        id: ID,
        text: 'Sortir les poubelles',
        dueAt: '2026-12-14T08:00:00.000Z',
        timeZone: 'Europe/Paris',
        repeat: { kind: 'weekly', weekdays: [1] },
        seriesTime: '08:00',
        ...overrides,
      },
    };
  }

  it('accepts the card of a created reminder', () => {
    expect(reminderToolResultSchema.parse(card())).toEqual(card());
  });

  it('accepts the card of a cancelled reminder', () => {
    expect(reminderToolResultSchema.parse(card('cancelled'))).toEqual(card('cancelled'));
  });

  it('refuses an unknown action', () => {
    expect(reminderToolResultSchema.safeParse(card('renamed')).success).toBe(false);
  });

  it('refuses a card whose text carries a hidden character or a line break', () => {
    expect(
      reminderToolResultSchema.safeParse(card('created', { text: 'invisi\u200Bble' })).success,
    ).toBe(false);
    expect(
      reminderToolResultSchema.safeParse(card('created', { text: 'deux\nlignes' })).success,
    ).toBe(false);
  });

  it('refuses a card whose instant carries an offset, or whose repetition is unknown', () => {
    expect(
      reminderToolResultSchema.safeParse(card('created', { dueAt: '2026-12-14T08:00:00+01:00' }))
        .success,
    ).toBe(false);
    expect(
      reminderToolResultSchema.safeParse(
        card('created', { repeat: { kind: 'weekly', weekdays: [9] } }),
      ).success,
    ).toBe(false);
  });
});

describe('timerToolResultSchema', () => {
  /** A timer card, as the timers tool returns one (its label plain, for the app). */
  function card(
    action = 'launched',
    overrides: Partial<Record<string, unknown>> = {},
  ): Record<string, unknown> {
    return {
      action,
      timer: {
        id: ID,
        label: 'Pâtes',
        endsAt: '2026-12-14T08:12:00.000Z',
        durationMs: 12 * 60 * 1_000,
        ...overrides,
      },
    };
  }

  it('accepts the card of a launched timer, with or without a label', () => {
    expect(timerToolResultSchema.parse(card())).toEqual(card());
    expect(timerToolResultSchema.parse(card('launched', { label: null }))).toEqual(
      card('launched', { label: null }),
    );
  });

  it('accepts the card of a stopped timer, without the duration it no longer shows', () => {
    const stopped = {
      action: 'cancelled',
      timer: { id: ID, label: 'Pâtes', endsAt: '2026-12-14T08:12:00.000Z' },
    };
    expect(timerToolResultSchema.parse(stopped)).toEqual(stopped);
  });

  it('refuses an unknown action and a duration out of bounds', () => {
    expect(timerToolResultSchema.safeParse(card('renamed')).success).toBe(false);
    expect(timerToolResultSchema.safeParse(card('launched', { durationMs: 999 })).success).toBe(
      false,
    );
  });
});

describe('bounds', () => {
  it('sets the documented caps', () => {
    expect(MAX_ACTIVE_REMINDERS).toBe(200);
    expect(MAX_RUNNING_TIMERS).toBe(20);
    expect(MIN_TIMER_DURATION_MS).toBe(1_000);
    expect(MAX_TIMER_DURATION_MS).toBe(24 * 60 * 60 * 1_000);
  });
});

describe('pastRemindersQuerySchema (#527)', () => {
  const A = '00000000-0000-4000-8000-00000000000a';
  const B = '00000000-0000-4000-8000-00000000000b';

  it('reads no ids as the most recent past reminders', () => {
    expect(pastRemindersQuerySchema.parse({})).toEqual({});
  });

  it('reads the ids of the cards, separated by commas', () => {
    expect(pastRemindersQuerySchema.parse({ ids: `${A},${B}` })).toEqual({ ids: [A, B] });
  });

  it(`refuses an id that is no UUID, or more than ${String(MAX_PAST_REMINDER_IDS)} ids`, () => {
    expect(pastRemindersQuerySchema.safeParse({ ids: `${A},nope` }).success).toBe(false);
    expect(pastRemindersQuerySchema.safeParse({ ids: '' }).success).toBe(false);
    const many = Array.from({ length: MAX_PAST_REMINDER_IDS + 1 }, () => A).join(',');
    expect(pastRemindersQuerySchema.safeParse({ ids: many }).success).toBe(false);
  });
});
