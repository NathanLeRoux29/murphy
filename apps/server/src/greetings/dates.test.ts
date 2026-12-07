import { describe, expect, it } from 'vitest';
import { formatFrenchDate, greetingDateProblem, previousDay, seasonOf, utcDate } from './dates';

describe('utcDate and previousDay', () => {
  it('reads the UTC date of a timestamp', () => {
    expect(utcDate(Date.UTC(2026, 11, 7, 23, 30))).toBe('2026-12-07');
  });

  it('reads the day before, across a month and a year', () => {
    expect(previousDay('2026-12-01')).toBe('2026-11-30');
    expect(previousDay('2027-01-01')).toBe('2026-12-31');
    expect(previousDay('2026-03-01')).toBe('2026-02-28');
  });
});

describe('formatFrenchDate', () => {
  it('names the weekday, the day, the month and the year', () => {
    expect(formatFrenchDate('2026-12-07')).toBe('lundi 7 décembre 2026');
    expect(formatFrenchDate('2026-12-08')).toBe('mardi 8 décembre 2026');
    expect(formatFrenchDate('2026-12-13')).toBe('dimanche 13 décembre 2026');
    expect(formatFrenchDate('2027-01-01')).toBe('vendredi 1 janvier 2027');
    expect(formatFrenchDate('2026-07-14')).toBe('mardi 14 juillet 2026');
  });
});

describe('seasonOf', () => {
  it('turns with the calendar months', () => {
    expect(seasonOf('2026-12-01')).toBe('hiver');
    expect(seasonOf('2026-12-31')).toBe('hiver');
    expect(seasonOf('2027-02-28')).toBe('hiver');
    expect(seasonOf('2027-03-01')).toBe('printemps');
    expect(seasonOf('2027-05-31')).toBe('printemps');
    expect(seasonOf('2027-06-01')).toBe('été');
    expect(seasonOf('2027-08-31')).toBe('été');
    expect(seasonOf('2027-09-01')).toBe('automne');
    expect(seasonOf('2026-11-30')).toBe('automne');
  });
});

describe('greetingDateProblem', () => {
  const TODAY = '2026-12-07';

  it('takes a real AAAA-MM-JJ day, at one day from today at most', () => {
    for (const date of [TODAY, '2026-12-06', '2026-12-08']) {
      expect(greetingDateProblem(date, TODAY)).toBeUndefined();
    }
  });

  it('refuses a value that is not a real AAAA-MM-JJ day', () => {
    for (const date of ['garbage', '12/07/2026', '2026-13-01', '2026-12-7', '', 42, undefined]) {
      expect(greetingDateProblem(date, TODAY)).toBe('format');
    }
  });

  it('takes the 29th of February in a leap year, refuses it otherwise', () => {
    expect(greetingDateProblem('2028-02-29', '2028-02-28')).toBeUndefined();
    expect(greetingDateProblem('2026-02-29', '2026-02-28')).toBe('format');
  });

  it('refuses a day further than one day from today', () => {
    expect(greetingDateProblem('2026-12-09', TODAY)).toBe('too_far');
    expect(greetingDateProblem('2026-12-05', TODAY)).toBe('too_far');
    expect(greetingDateProblem('2020-01-01', TODAY)).toBe('too_far');
  });
});
