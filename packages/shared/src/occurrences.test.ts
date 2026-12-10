import { describe, expect, it } from 'vitest';
import { instantOfDayTime, minutesOfDay, nextOccurrence, onOccurrence } from './occurrences';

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

/** The local time of day of an instant in `zone`, in minutes since midnight, read with Intl alone. */
function minutesOfTheDay(instant: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instant));
  const part = (type: string): number =>
    Number(parts.find((candidate) => candidate.type === type)?.value ?? '');
  return part('hour') * 60 + part('minute');
}

/** `nextOccurrence` with `now` before `dueAt` and the series' hour read on `dueAt`: the plain
 * « next occurrence after this one », as a store reads them on a reminder never put off. */
function after(
  dueAt: number,
  repeat: Parameters<typeof nextOccurrence>[0]['repeat'],
  zone = 'Europe/Paris',
): number {
  return nextOccurrence({
    dueAt,
    now: 0,
    anchorMinutes: minutesOfTheDay(dueAt, zone),
    repeat,
    timeZone: zone,
  });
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
        anchorMinutes: 8 * 60,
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

  it('rings at the hour of the series, not the one a report moved the instant to', () => {
    // A daily 08:00 (07:00 UTC) whose next ring was put off to 08:10 by a report: the following
    // one is back at 08:00, the hour of the series, which the anchor keeps.
    expect(
      nextOccurrence({
        dueAt: utc(2026, 12, 14, 7, 10),
        now: 0,
        anchorMinutes: 8 * 60,
        repeat: { kind: 'daily' },
        timeZone: 'Europe/Paris',
      }),
    ).toBe(utc(2026, 12, 15, 7, 0));
  });

  it('comes back to the hour of the series the day after the missing hour', () => {
    // A daily 02:30 in Paris, over the spring change of Sunday, March 29th: the ring of that day
    // is carried to 03:30, and the one of the day after is back at 02:30, on summer time.
    const carried = after(utc(2026, 3, 28, 1, 30), { kind: 'daily' });
    expect(localWall(carried, 'Europe/Paris')).toBe('2026-03-29 03:30');
    // The carried instant no longer reads the series' hour: the anchor, 02:30, does.
    const back = nextOccurrence({
      dueAt: carried,
      now: 0,
      anchorMinutes: 2 * 60 + 30,
      repeat: { kind: 'daily' },
      timeZone: 'Europe/Paris',
    });
    expect(localWall(back, 'Europe/Paris')).toBe('2026-03-30 02:30');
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
        anchorMinutes: 8 * 60,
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
        anchorMinutes: 9 * 60,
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

  it('comes back to the hour of the series the month after the missing hour', () => {
    // The 29th at 02:30 in Paris: the ring of March 29th is carried to 03:30, and the one of
    // April 29th is back at 02:30, on summer time.
    const carried = after(utc(2026, 2, 28, 1, 30), { kind: 'monthly', monthDay: 29 });
    expect(localWall(carried, 'Europe/Paris')).toBe('2026-03-29 03:30');
    // The carried instant no longer reads the series' hour: the anchor, 02:30, does.
    const back = nextOccurrence({
      dueAt: carried,
      now: 0,
      anchorMinutes: 2 * 60 + 30,
      repeat: { kind: 'monthly', monthDay: 29 },
      timeZone: 'Europe/Paris',
    });
    expect(localWall(back, 'Europe/Paris')).toBe('2026-04-29 02:30');
  });
});

describe('nextOccurrence, in the zones far from UTC', () => {
  it('rings the same local time in Los Angeles, over both of its changes of clock', () => {
    const zone = 'America/Los_Angeles';
    // On March 14th, 2027, Los Angeles moves forward from 02:00 to 03:00 (10:00 UTC): the 03:30
    // of that day stands at 10:30 UTC, on summer time.
    expect(after(utc(2027, 3, 13, 11, 30), { kind: 'daily' }, zone)).toBe(utc(2027, 3, 14, 10, 30));
    // The 02:30 of that day is in the gap: it reads 03:30.
    expect(localWall(after(utc(2027, 3, 13, 10, 30), { kind: 'daily' }, zone), zone)).toBe(
      '2027-03-14 03:30',
    );
    // On November 1st, 2026, it moves back from 02:00 to 01:00 (09:00 UTC): the 02:30 of that
    // day stands once, at 10:30 UTC, on winter time.
    expect(after(utc(2026, 10, 31, 9, 30), { kind: 'daily' }, zone)).toBe(utc(2026, 11, 1, 10, 30));
    expect(localWall(utc(2026, 11, 1, 10, 30), zone)).toBe('2026-11-01 02:30');
    // The 01:30 of that day is the hour that exists twice: the first one, still on summer time
    // (08:30 UTC), is taken.
    expect(after(utc(2026, 10, 31, 8, 30), { kind: 'daily' }, zone)).toBe(utc(2026, 11, 1, 8, 30));
    expect(localWall(utc(2026, 11, 1, 8, 30), zone)).toBe('2026-11-01 01:30');
  });

  it('rings the same local time in Auckland, over the change of clock of the south', () => {
    const zone = 'Pacific/Auckland';
    // On September 27th, 2026, Auckland moves forward from 02:00 to 03:00 (14:00 UTC the day
    // before): the 01:30 of that day stands at 13:30 UTC the day before, on winter time.
    expect(after(utc(2026, 9, 25, 13, 30), { kind: 'daily' }, zone)).toBe(utc(2026, 9, 26, 13, 30));
    // The 02:30 of that day is in the gap: it reads 03:30.
    expect(localWall(after(utc(2026, 9, 25, 14, 30), { kind: 'daily' }, zone), zone)).toBe(
      '2026-09-27 03:30',
    );
    // On April 5th, 2026, it moves back from 03:00 to 02:00 (14:00 UTC): the 02:30 of that day
    // exists twice, and the first one, still on summer time, is taken.
    expect(after(utc(2026, 4, 3, 13, 30), { kind: 'daily' }, zone)).toBe(utc(2026, 4, 4, 13, 30));
    expect(localWall(utc(2026, 4, 4, 13, 30), zone)).toBe('2026-04-05 02:30');
  });

  it('rings the same local time in Sydney, over both of its changes of clock', () => {
    const zone = 'Australia/Sydney';
    // On October 4th, 2026, Sydney moves forward from 02:00 to 03:00 (16:00 UTC the day before):
    // the 02:30 of that day is in the gap, and reads 03:30.
    expect(localWall(after(utc(2026, 10, 2, 16, 30), { kind: 'daily' }, zone), zone)).toBe(
      '2026-10-04 03:30',
    );
    // On April 5th, 2026, it moves back from 03:00 to 02:00 (16:00 UTC): the 02:30 of that day
    // exists twice, and the first one, still on summer time, is taken.
    expect(after(utc(2026, 4, 3, 15, 30), { kind: 'daily' }, zone)).toBe(utc(2026, 4, 4, 15, 30));
    expect(localWall(utc(2026, 4, 4, 15, 30), zone)).toBe('2026-04-05 02:30');
  });
});

describe('nextOccurrence, guarded', () => {
  it('refuses a reminder that does not repeat', () => {
    expect(() => after(utc(2026, 12, 14, 7, 0), { kind: 'none' })).toThrow();
  });

  it('refuses an hour of the series that no day holds, and the ones outside the day', () => {
    const dueAt = utc(2026, 12, 14, 7, 0);
    for (const anchorMinutes of [24 * 60, -1, 0.5]) {
      expect(() =>
        nextOccurrence({
          dueAt,
          now: 0,
          anchorMinutes,
          repeat: { kind: 'daily' },
          timeZone: 'Europe/Paris',
        }),
      ).toThrow();
    }
  });

  it('catches up over years without looping for long', () => {
    const start = Date.now();
    const next = nextOccurrence({
      dueAt: utc(2000, 1, 1, 7, 0),
      now: utc(2026, 6, 15, 7, 0),
      anchorMinutes: 8 * 60,
      repeat: { kind: 'daily' },
      timeZone: 'Europe/Paris',
    });
    expect(next).toBe(utc(2026, 6, 16, 6, 0));
    expect(Date.now() - start).toBeLessThan(1_000);
  });
});

describe('minutesOfDay', () => {
  it('reads the local hour of the day, in the zone asked', () => {
    // 2026-12-07T17:30Z is 18:30 in Paris in winter, 07:30 the next day in Kiritimati (+14).
    expect(minutesOfDay(utc(2026, 12, 7, 17, 30), 'Europe/Paris')).toBe(18 * 60 + 30);
    expect(minutesOfDay(utc(2026, 12, 7, 17, 30), 'Pacific/Kiritimati')).toBe(7 * 60 + 30);
    // Summer time: 2026-06-15T13:00Z is 15:00 in Paris.
    expect(minutesOfDay(utc(2026, 6, 15, 13, 0), 'Europe/Paris')).toBe(15 * 60);
  });
});

describe('onOccurrence', () => {
  // 2026-12-07T17:30Z is Monday 18:30 in Paris.
  const monday = utc(2026, 12, 7, 17, 30);

  it('says yes any day for one that does not repeat, or repeats daily', () => {
    expect(onOccurrence(monday, { kind: 'none' }, 'Europe/Paris')).toBe(true);
    expect(onOccurrence(monday, { kind: 'daily' }, 'Europe/Paris')).toBe(true);
  });

  it('says yes on the days of the week asked, and only on them', () => {
    expect(onOccurrence(monday, { kind: 'weekly', weekdays: [1, 3] }, 'Europe/Paris')).toBe(true);
    expect(onOccurrence(monday, { kind: 'weekly', weekdays: [2] }, 'Europe/Paris')).toBe(false);
  });

  it('says yes on the day of the month, the last day when the month has no room for it', () => {
    // The 31st of February 2027 is the 28th; the 31st of January 2026 is the 31st.
    expect(
      onOccurrence(utc(2027, 2, 28, 22, 0), { kind: 'monthly', monthDay: 31 }, 'Europe/Paris'),
    ).toBe(true);
    expect(
      onOccurrence(utc(2027, 2, 27, 22, 0), { kind: 'monthly', monthDay: 31 }, 'Europe/Paris'),
    ).toBe(false);
    expect(
      onOccurrence(utc(2026, 1, 31, 22, 0), { kind: 'monthly', monthDay: 31 }, 'Europe/Paris'),
    ).toBe(true);
  });
});

describe('instantOfDayTime', () => {
  it('reads a winter wall time in Paris at its UTC offset of one hour', () => {
    expect(instantOfDayTime('2026-12-14', '08:00', 'Europe/Paris')).toBe(utc(2026, 12, 14, 7, 0));
    expect(instantOfDayTime('2026-12-14', '00:00', 'Europe/Paris')).toBe(utc(2026, 12, 13, 23, 0));
  });

  it('reads a summer wall time at its offset of two hours, and far zones at theirs', () => {
    expect(instantOfDayTime('2026-07-14', '08:00', 'Europe/Paris')).toBe(utc(2026, 7, 14, 6, 0));
    expect(instantOfDayTime('2026-12-14', '08:00', 'America/Los_Angeles')).toBe(
      utc(2026, 12, 14, 16, 0),
    );
  });

  it('carries an hour the change of clock removes past the gap', () => {
    // The night Paris moves forward, 2026-03-29 at 02:00 UTC+1 → 03:00 UTC+2: 02:30 reads 03:30.
    expect(instantOfDayTime('2026-03-29', '02:30', 'Europe/Paris')).toBe(utc(2026, 3, 29, 1, 30));
    expect(localWall(instantOfDayTime('2026-03-29', '02:30', 'Europe/Paris'), 'Europe/Paris')).toBe(
      '2026-03-29 03:30',
    );
  });

  it('takes the first of an hour the change of clock repeats', () => {
    // The night Paris moves back, 2026-10-25 at 03:00 UTC+2 → 02:00 UTC+1: 02:30 comes twice,
    // the first of the two still on summer time.
    expect(instantOfDayTime('2026-10-25', '02:30', 'Europe/Paris')).toBe(utc(2026, 10, 25, 0, 30));
  });

  it('refuses a day or a time that does not parse', () => {
    expect(() => instantOfDayTime('2026-13-40', '08:00', 'Europe/Paris')).toThrow();
    expect(() => instantOfDayTime('2026-12-14', '24:00', 'Europe/Paris')).toThrow();
    expect(() => instantOfDayTime('2026-12-14', '08:00', 'Not/AZone')).toThrow();
  });

  it('refuses a day no calendar holds, instead of letting it slip to another month', () => {
    // 2026-02-30 read as UTC would be the 2nd of March: refused, not moved.
    expect(() => instantOfDayTime('2026-02-30', '08:00', 'Europe/Paris')).toThrow();
    expect(() => instantOfDayTime('2026-04-31', '08:00', 'Europe/Paris')).toThrow();
  });
});
