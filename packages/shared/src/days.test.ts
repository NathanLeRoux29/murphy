import { describe, expect, it } from 'vitest';
import { addDays, calendarDaySchema, daysBetween, programWeekDays } from './days';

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
  it('gives the first and the last day of a week of a program', () => {
    expect(programWeekDays('2026-12-14', 1)).toEqual({ first: '2026-12-14', last: '2026-12-20' });
    expect(programWeekDays('2026-12-14', 3)).toEqual({ first: '2026-12-28', last: '2027-01-03' });
  });
});
