import { describe, expect, it } from 'vitest';
import {
  addDays,
  calendarDaySchema,
  daysBetween,
  MAX_PROGRAM_WEEK_DAYS,
  postponedDay,
  programLastDay,
  programReviewDay,
  programWeekDays,
  programWeekOf,
} from './days';

describe('calendarDaySchema', () => {
  it('accepts a day of the calendar, from 1970 to 2100, a leap 29th of February included', () => {
    for (const day of ['2026-12-13', '2028-02-29', '1970-01-01', '2100-12-31']) {
      expect(calendarDaySchema.safeParse(day).success).toBe(true);
    }
  });

  it('refuses a day the calendar does not hold', () => {
    for (const day of ['2026-02-29', '2026-02-30', '2026-04-31', '2026-13-01', '2026-00-10']) {
      expect(calendarDaySchema.safeParse(day).success).toBe(false);
    }
  });

  it('refuses another shape, a day before 1970 and one after 2100', () => {
    for (const day of [
      '2026-1-01',
      '13/12/2026',
      '2026-12-13T10:00',
      '',
      '1969-12-31',
      '2101-01-01',
    ]) {
      expect(calendarDaySchema.safeParse(day).success).toBe(false);
    }
  });
});

describe('addDays', () => {
  it('moves a day forward or back, across months, years and a leap day', () => {
    expect(addDays('2026-12-28', 7)).toBe('2027-01-04');
    expect(addDays('2028-02-26', 3)).toBe('2028-02-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-12-13', 0)).toBe('2026-12-13');
  });
});

describe('daysBetween', () => {
  it('counts the days from one day to another', () => {
    expect(daysBetween('2026-12-21', '2026-12-27')).toBe(6);
    expect(daysBetween('2026-12-27', '2026-12-21')).toBe(-6);
    expect(daysBetween('2026-10-24', '2026-10-26')).toBe(2);
  });
});

describe('programWeekDays', () => {
  // A program starting on each day of the week of the 14th to the 20th of December 2026 (a Monday
  // to a Sunday): its first week ends on the Sunday, or on the Sunday after from a Friday on.
  it.each([
    ['2026-12-14', 'lundi', '2026-12-20', 7],
    ['2026-12-15', 'mardi', '2026-12-20', 6],
    ['2026-12-16', 'mercredi', '2026-12-20', 5],
    ['2026-12-17', 'jeudi', '2026-12-20', 4],
    ['2026-12-18', 'vendredi', '2026-12-27', 10],
    ['2026-12-19', 'samedi', '2026-12-27', 9],
    ['2026-12-20', 'dimanche', '2026-12-27', 8],
  ])(
    'a start on %s (%s): week 1 to %s, %i days, then Monday to Sunday',
    (start, _, last, length) => {
      expect(programWeekDays(start, 1)).toEqual({ first: start, last });
      expect(daysBetween(start, last) + 1).toBe(length);
      expect(programWeekDays(start, 2)).toEqual({
        first: addDays(last, 1),
        last: addDays(last, 7),
      });
      expect(programWeekDays(start, 4)).toEqual({
        first: addDays(last, 15),
        last: addDays(last, 21),
      });
      // One week: the program ends with its first.
      expect(programLastDay(start, 1)).toBe(last);
      expect(programLastDay(start, 6)).toBe(addDays(last, 35));
    },
  );

  it('gives the real program of the 19th of December 2026, of 6 weeks', () => {
    expect(programWeekDays('2026-12-19', 1)).toEqual({ first: '2026-12-19', last: '2026-12-27' });
    expect(programWeekDays('2026-12-19', 2)).toEqual({ first: '2026-12-28', last: '2027-01-03' });
    expect(programWeekDays('2026-12-19', 6)).toEqual({ first: '2027-01-25', last: '2027-01-31' });
    expect(programLastDay('2026-12-19', 6)).toBe('2027-01-31');
  });

  it('never gives a week longer than MAX_PROGRAM_WEEK_DAYS', () => {
    expect(MAX_PROGRAM_WEEK_DAYS).toBe(10);
    for (let offset = 0; offset < 7; offset++) {
      const start = addDays('2026-12-14', offset);
      for (const week of [1, 2, 3]) {
        const { first, last } = programWeekDays(start, week);
        expect(daysBetween(first, last) + 1).toBeLessThanOrEqual(MAX_PROGRAM_WEEK_DAYS);
      }
    }
  });
});

describe('programWeekOf', () => {
  it('gives week 1 before the start and the last week after the end', () => {
    expect(programWeekOf('2026-12-19', 6, '2026-12-01')).toBe(1);
    expect(programWeekOf('2026-12-19', 6, '2027-02-01')).toBe(6);
    expect(programWeekOf('2026-12-19', 6, '2027-06-01')).toBe(6);
  });

  it('gives the week of each bound', () => {
    expect(programWeekOf('2026-12-19', 6, '2026-12-19')).toBe(1);
    expect(programWeekOf('2026-12-19', 6, '2026-12-27')).toBe(1);
    expect(programWeekOf('2026-12-19', 6, '2026-12-28')).toBe(2);
    expect(programWeekOf('2026-12-19', 6, '2027-01-03')).toBe(2);
    expect(programWeekOf('2026-12-19', 6, '2027-01-04')).toBe(3);
    expect(programWeekOf('2026-12-19', 6, '2027-01-31')).toBe(6);
    expect(programWeekOf('2026-12-17', 6, '2026-12-20')).toBe(1);
    expect(programWeekOf('2026-12-17', 6, '2026-12-21')).toBe(2);
    expect(programWeekOf('2026-12-14', 1, '2026-12-20')).toBe(1);
    expect(programWeekOf('2026-12-14', 1, '2026-12-21')).toBe(1);
  });

  it('agrees with programWeekDays on every day of the program, whatever its start', () => {
    for (let offset = 0; offset < 7; offset++) {
      const start = addDays('2026-12-14', offset);
      for (let week = 1; week <= 4; week++) {
        const { first, last } = programWeekDays(start, week);
        for (let day = first; day <= last; day = addDays(day, 1)) {
          expect(programWeekOf(start, 4, day)).toBe(week);
        }
      }
    }
  });
});

describe('postponedDay', () => {
  it('goes to the same day of the week, in the week after', () => {
    // A long week 1, from a Saturday: the Saturday 19th goes to the Saturday 2nd (+14), the
    // Saturday 26th to the same Saturday 2nd (+7), the Monday 21st to the Monday 28th (+7).
    expect(postponedDay('2026-12-19', 1, '2026-12-19')).toBe('2027-01-02');
    expect(postponedDay('2026-12-19', 1, '2026-12-20')).toBe('2027-01-03');
    expect(postponedDay('2026-12-19', 1, '2026-12-26')).toBe('2027-01-02');
    expect(postponedDay('2026-12-19', 1, '2026-12-21')).toBe('2026-12-28');
    // A week 1 of a Monday, and a week 3.
    expect(postponedDay('2026-12-14', 1, '2026-12-17')).toBe('2026-12-24');
    expect(postponedDay('2026-12-19', 3, '2027-01-10')).toBe('2027-01-17');
    // A short week 1, from a Thursday.
    expect(postponedDay('2026-12-17', 1, '2026-12-17')).toBe('2026-12-24');
  });
});

describe('programReviewDay', () => {
  it('is the last day of the week with the review on Sunday', () => {
    expect(programReviewDay('2026-12-19', 1, 0)).toBe('2026-12-27');
    expect(programReviewDay('2026-12-19', 2, 0)).toBe('2027-01-03');
    expect(programReviewDay('2026-12-17', 1, 0)).toBe('2026-12-20');
  });

  it('is the last Wednesday of the week with the review on Wednesday', () => {
    // The long week 1 from a Saturday holds one Wednesday, the 23rd.
    expect(programReviewDay('2026-12-19', 1, 3)).toBe('2026-12-23');
    expect(programReviewDay('2026-12-19', 2, 3)).toBe('2026-12-30');
    // A long week 1 from a Friday holds two Saturdays: the last one.
    expect(programReviewDay('2026-12-18', 1, 6)).toBe('2026-12-26');
  });

  it('is null for a short week 1 the review day falls before', () => {
    // From a Thursday, with the review on Tuesday: week 1 is Thursday to Sunday.
    expect(programReviewDay('2026-12-17', 1, 2)).toBeNull();
    expect(programReviewDay('2026-12-17', 2, 2)).toBe('2026-12-22');
  });
});
