import { describe, expect, it } from 'vitest';
import { nextOccurrence } from './occurrences';

/** `Date.UTC` of a Paris (or other zone) wall time, for the expected values, written by hand. */
const utc = (year: number, month: number, day: number, hour = 0, minute = 0): number =>
  Date.UTC(year, month - 1, day, hour, minute);

/** The local wall time (`2026-03-29 03:30`) of an instant in `zone`, read with Intl alone. */
function localWall(instant: number, zone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instant));
  const part = (type: string): string =>
    parts.find((candidate) => candidate.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}

/** `nextOccurrence` with `now` before `dueAt`: the plain « next occurrence after this one ». */
function after(
  dueAt: number,
  repeat: Parameters<typeof nextOccurrence>[0]['repeat'],
  zone = 'Europe/Paris',
): number {
  return nextOccurrence({ dueAt, now: 0, repeat, timeZone: zone });
}

describe('nextOccurrence, daily', () => {
  it('rings at the same local time the next day, in winter', () => {
    // 2026-12-14 08:00 in Paris (UTC+1) is 07:00 UTC; the next day, the same 08:00 local.
    expect(after(utc(2026, 12, 14, 7, 0), { kind: 'daily' })).toBe(utc(2026, 12, 15, 7, 0));
  });

  it('keeps the local time across the spring change of clock, the missing hour carried after the gap', () => {
    // In 2026 Paris moves forward on Sunday, March 29th, from 02:00 to 03:00: a series at 02:30
    // has no 02:30 that day, and reads 03:30, as Google reads its own.
    expect(after(utc(2026, 3, 28, 1, 30), { kind: 'daily' })).toBe(utc(2026, 3, 29, 1, 30));
    expect(localWall(utc(2026, 3, 29, 1, 30), 'Europe/Paris')).toBe('2026-03-29 03:30');
  });

  it('keeps the local time across the fall change of clock, and takes the first of the two hours', () => {
    // In 2026 Paris moves back on Sunday, October 25th, from 03:00 to 02:00: the 02:30 of that
    // day exists twice, and the series takes the first one, still on summer time (UTC+2).
    expect(after(utc(2026, 10, 24, 0, 30), { kind: 'daily' })).toBe(utc(2026, 10, 25, 0, 30));
    expect(localWall(utc(2026, 10, 25, 0, 30), 'Europe/Paris')).toBe('2026-10-25 02:30');
    // The day after, the series is back on winter time (UTC+1): 02:30 local is 01:30 UTC.
    expect(after(utc(2026, 10, 25, 0, 30), { kind: 'daily' })).not.toBe(
      after(utc(2026, 10, 25, 0, 30) + 60_000, { kind: 'daily' }),
    );
    expect(after(utc(2026, 10, 25, 1, 30), { kind: 'daily' })).toBe(utc(2026, 10, 26, 1, 30));
  });

  it('catches up to the next future occurrence, never the missed ones', () => {
    // A daily reminder of 08:00 (07:00 UTC), seen three days later at 09:00 local: the next ring
    // is the day after, at 08:00, not a burst of three.
    const now = utc(2026, 12, 17, 8, 0);
    expect(
      nextOccurrence({
        dueAt: utc(2026, 12, 14, 7, 0),
        now,
        repeat: { kind: 'daily' },
        timeZone: 'Europe/Paris',
      }),
    ).toBe(utc(2026, 12, 18, 7, 0));
  });

  it('keeps its local time in any time zone of the machine, half-hour offsets included', () => {
    // A daily reminder of 02:30 local in each zone, with the instant it stands at written by
    // hand: the next ring is the next day, still 02:30 local, checked with Intl alone.
    const cases: readonly (readonly [string, number, number])[] = [
      ['UTC', utc(2026, 6, 10, 2, 30), utc(2026, 6, 11, 2, 30)],
      // Pacific/Kiritimati is UTC+14: its 02:30 of June 10th is June 9th, 12:30 UTC.
      ['Pacific/Kiritimati', utc(2026, 6, 9, 12, 30), utc(2026, 6, 10, 12, 30)],
      // Pacific/Niue is UTC−11.
      ['Pacific/Niue', utc(2026, 6, 10, 13, 30), utc(2026, 6, 11, 13, 30)],
      // Asia/Kolkata is UTC+5:30.
      ['Asia/Kolkata', utc(2026, 6, 9, 21, 0), utc(2026, 6, 10, 21, 0)],
    ];
    for (const [zone, dueAt, expected] of cases) {
      expect(after(dueAt, { kind: 'daily' }, zone)).toBe(expected);
      expect(localWall(expected, zone)).toBe('2026-06-11 02:30');
    }
  });
});

describe('nextOccurrence, weekly', () => {
  // 2026-12-14 is a Monday.
  const monday = utc(2026, 12, 14, 7, 0);

  it('rings the next week, on the same weekday', () => {
    expect(after(monday, { kind: 'weekly', weekdays: [1] })).toBe(utc(2026, 12, 21, 7, 0));
  });

  it('takes the next of the days asked, in any order', () => {
    // Wednesday (3) comes before Sunday (0) in the week that follows this Monday.
    expect(after(monday, { kind: 'weekly', weekdays: [0, 3] })).toBe(utc(2026, 12, 16, 7, 0));
    expect(after(utc(2026, 12, 16, 7, 0), { kind: 'weekly', weekdays: [0, 3] })).toBe(
      utc(2026, 12, 20, 7, 0),
    );
    expect(after(utc(2026, 12, 20, 7, 0), { kind: 'weekly', weekdays: [0, 3] })).toBe(
      utc(2026, 12, 23, 7, 0),
    );
  });

  it('catches up past the missed days, to the next future occurrence', () => {
    // Mondays and Wednesdays, seen on the Wednesday at 20:00: the Wednesday 08:00 is gone, the
    // next ring is the Monday after.
    const now = utc(2026, 12, 16, 19, 0);
    expect(
      nextOccurrence({
        dueAt: monday,
        now,
        repeat: { kind: 'weekly', weekdays: [1, 3] },
        timeZone: 'Europe/Paris',
      }),
    ).toBe(utc(2026, 12, 21, 7, 0));
  });

  it('skips the days the change of clock moves, and keeps the local hour', () => {
    // Sundays at 02:30, over the fall change of Sunday, October 25th: the ring of that day takes
    // the first 02:30 (summer time), the next Sunday is back on winter time.
    const sunday = utc(2026, 10, 18, 0, 30);
    expect(after(sunday, { kind: 'weekly', weekdays: [0] })).toBe(utc(2026, 10, 25, 0, 30));
    expect(after(utc(2026, 10, 25, 0, 30), { kind: 'weekly', weekdays: [0] })).toBe(
      utc(2026, 11, 1, 1, 30),
    );
  });
});

describe('nextOccurrence, monthly', () => {
  it('rings the same day of the next month, at the same local time', () => {
    expect(after(utc(2026, 12, 1, 9, 0), { kind: 'monthly', monthDay: 1 }, 'UTC')).toBe(
      utc(2027, 1, 1, 9, 0),
    );
  });

  it('falls on the last day of the months that have no 29th, 30th or 31st', () => {
    let due = utc(2026, 12, 31, 9, 0);
    const step = (): number => {
      due = after(due, { kind: 'monthly', monthDay: 31 }, 'UTC');
      return due;
    };
    expect(step()).toBe(utc(2027, 1, 31, 9, 0));
    expect(step()).toBe(utc(2027, 2, 28, 9, 0));
    expect(step()).toBe(utc(2027, 3, 31, 9, 0));
  });

  it('keeps the 29th of February on the leap years, and the last day of the others', () => {
    expect(after(utc(2028, 1, 29, 9, 0), { kind: 'monthly', monthDay: 29 }, 'UTC')).toBe(
      utc(2028, 2, 29, 9, 0),
    );
    expect(after(utc(2027, 1, 29, 9, 0), { kind: 'monthly', monthDay: 29 }, 'UTC')).toBe(
      utc(2027, 2, 28, 9, 0),
    );
  });

  it('catches up to the next future occurrence, over several missed months', () => {
    // The 31st of every month, seen on March 15th after months of server down: one ring, on
    // March 31st, not the missed ones.
    expect(
      nextOccurrence({
        dueAt: utc(2025, 12, 31, 9, 0),
        now: utc(2026, 3, 15, 9, 0),
        repeat: { kind: 'monthly', monthDay: 31 },
        timeZone: 'UTC',
      }),
    ).toBe(utc(2026, 3, 31, 9, 0));
  });

  it('rings on the last day of February when the change of clock moves nothing, at the same local hour', () => {
    // The 29th at 02:30 in Paris, from January: February 28th, at 02:30 local, on winter time.
    expect(after(utc(2027, 1, 29, 1, 30), { kind: 'monthly', monthDay: 29 })).toBe(
      utc(2027, 2, 28, 1, 30),
    );
  });
});

describe('nextOccurrence, guarded', () => {
  it('refuses a reminder that does not repeat', () => {
    expect(() => after(utc(2026, 12, 14, 7, 0), { kind: 'none' })).toThrow();
  });

  it('catches up over years without looping for long', () => {
    const start = Date.now();
    const next = nextOccurrence({
      dueAt: utc(2000, 1, 1, 7, 0),
      now: utc(2026, 6, 15, 7, 0),
      repeat: { kind: 'daily' },
      timeZone: 'Europe/Paris',
    });
    expect(next).toBe(utc(2026, 6, 16, 6, 0));
    expect(Date.now() - start).toBeLessThan(1_000);
  });
});
