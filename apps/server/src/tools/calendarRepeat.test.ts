import { describe, expect, it } from 'vitest';

import type { CalendarRepeat } from '@murphy/shared';

import { firstOccurrences, repeatProblem, repeatRule, repeatText } from './calendarRepeat.js';

const PARIS = 'Europe/Paris';

/** The sport of the mockup: Monday 14 December 2026, 18 h – 21 h 30. */
const SPORT = { start: '2026-12-14T18:00', end: '2026-12-14T21:30', allDay: false };

describe('repeatRule, the rule the server writes', () => {
  it.each<[string, CalendarRepeat, { start: string; allDay: boolean }, string]>([
    ['a daily one', { frequency: 'daily' }, SPORT, 'RRULE:FREQ=DAILY'],
    ['every three days', { frequency: 'daily', interval: 3 }, SPORT, 'RRULE:FREQ=DAILY;INTERVAL=3'],
    [
      'a weekly one on the day of the start, when no day is given',
      { frequency: 'weekly' },
      SPORT,
      'RRULE:FREQ=WEEKLY;BYDAY=MO',
    ],
    [
      'a weekly one on its days, from Monday on, whatever their order',
      { frequency: 'weekly', weekdays: [4, 1] },
      SPORT,
      'RRULE:FREQ=WEEKLY;BYDAY=MO,TH',
    ],
    [
      'every two weeks, the week starting on Monday said out loud',
      { frequency: 'weekly', weekdays: [1, 0], interval: 2 },
      SPORT,
      'RRULE:FREQ=WEEKLY;INTERVAL=2;WKST=MO;BYDAY=MO,SU',
    ],
    [
      'a monthly one, on the date of the start',
      { frequency: 'monthly' },
      SPORT,
      'RRULE:FREQ=MONTHLY;BYMONTHDAY=14',
    ],
    ['a yearly one', { frequency: 'yearly', interval: 2 }, SPORT, 'RRULE:FREQ=YEARLY;INTERVAL=2'],
    [
      'an end after ten times',
      { frequency: 'daily', count: 10 },
      SPORT,
      'RRULE:FREQ=DAILY;COUNT=10',
    ],
    [
      'an end at a summer day, the end of that day in Paris, in UTC',
      { frequency: 'daily', until: '2027-06-30' },
      SPORT,
      'RRULE:FREQ=DAILY;UNTIL=20270630T215959Z',
    ],
    [
      'an end at a winter day, the end of that day in Paris, in UTC',
      { frequency: 'daily', until: '2027-01-15' },
      SPORT,
      'RRULE:FREQ=DAILY;UNTIL=20270115T225959Z',
    ],
    [
      'an end at a day for an all-day event, the day alone',
      { frequency: 'weekly', until: '2027-06-30' },
      { start: '2026-12-14', allDay: true },
      'RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20270630',
    ],
  ])('writes %s', (_name, repeat, event, rule) => {
    expect(repeatRule(repeat, event.start, event.allDay, PARIS)).toBe(rule);
  });

  it('reads the end of the day in the zone of the calendar, not in the server’s', () => {
    expect(
      repeatRule(
        { frequency: 'daily', until: '2027-01-15' },
        SPORT.start,
        false,
        'America/New_York',
      ),
    ).toBe('RRULE:FREQ=DAILY;UNTIL=20270116T045959Z');
  });
});

describe('repeatText, the line of the card', () => {
  it.each<[CalendarRepeat, string]>([
    [{ frequency: 'weekly' }, 'Chaque semaine, le lundi · sans fin'],
    [
      { frequency: 'weekly', weekdays: [1, 4], interval: 2, until: '2027-06-30' },
      'Toutes les 2 semaines, le lundi et le jeudi · jusqu’au 30 juin 2027',
    ],
    [{ frequency: 'daily' }, 'Chaque jour · sans fin'],
    [{ frequency: 'daily', interval: 3, count: 10 }, 'Tous les 3 jours · 10 fois'],
    [{ frequency: 'monthly', count: 1 }, 'Chaque mois, le 14 · 1 fois'],
    [{ frequency: 'yearly', until: '2030-07-01' }, 'Chaque année · jusqu’au 1er juillet 2030'],
  ])('says %j as « %s »', (repeat, text) => {
    expect(repeatText(repeat, SPORT.start)).toBe(text);
  });

  it.each<[string, CalendarRepeat, string, string]>([
    [
      'a monthly one on the 29th',
      { frequency: 'monthly' },
      '2027-01-29T09:00',
      'Chaque mois, le 29 (les mois qui en ont un) · sans fin',
    ],
    [
      'a monthly one on the 31st',
      { frequency: 'monthly', count: 3 },
      '2027-01-31T09:00',
      'Chaque mois, le 31 (les mois qui en ont un) · 3 fois',
    ],
    [
      'a monthly one on the 28th',
      { frequency: 'monthly' },
      '2027-01-28T09:00',
      'Chaque mois, le 28 · sans fin',
    ],
    [
      'a yearly one on the 29th of February',
      { frequency: 'yearly' },
      '2028-02-29',
      'Chaque année (années bissextiles) · sans fin',
    ],
    [
      'a yearly one on the 28th of February',
      { frequency: 'yearly' },
      '2027-02-28',
      'Chaque année · sans fin',
    ],
  ])('says the occurrences it skips: %s', (_name, repeat, start, text) => {
    expect(repeatText(repeat, start)).toBe(text);
  });
});

describe('repeatProblem, the settings that do not go together', () => {
  it.each<[string, CalendarRepeat, typeof SPORT, string]>([
    ['days on a daily repetition', { frequency: 'daily', weekdays: [1] }, SPORT, 'weekdays'],
    ['days on a monthly repetition', { frequency: 'monthly', weekdays: [1] }, SPORT, 'weekdays'],
    [
      'an end at a day and after a number at once',
      { frequency: 'daily', until: '2027-01-01', count: 3 },
      SPORT,
      'untilAndCount',
    ],
    [
      'an end before the start',
      { frequency: 'daily', until: '2026-12-13' },
      SPORT,
      'untilBeforeStart',
    ],
    [
      'a start on none of the days asked',
      { frequency: 'weekly', weekdays: [2, 4] },
      SPORT,
      'startDay',
    ],
    [
      'a timed event longer than a day, every day',
      { frequency: 'daily' },
      { start: '2026-12-14T18:00', end: '2026-12-15T19:00', allDay: false },
      'longerThanGap',
    ],
    [
      'an all-day event of three days, on Monday and Tuesday',
      { frequency: 'weekly', weekdays: [1, 2] },
      { start: '2026-12-14', end: '2026-12-16', allDay: true },
      'longerThanGap',
    ],
    [
      'a ten-day event every week',
      { frequency: 'weekly' },
      { start: '2026-12-14', end: '2026-12-23', allDay: true },
      'longerThanGap',
    ],
    [
      'a thirty-day event every month',
      { frequency: 'monthly' },
      { start: '2026-12-01', end: '2026-12-30', allDay: true },
      'longerThanGap',
    ],
  ])('refuses %s', (_name, repeat, event, problem) => {
    expect(repeatProblem(repeat, event.start, event.end, event.allDay)).toBe(problem);
  });

  it.each<[string, CalendarRepeat, typeof SPORT]>([
    ['the sport every Monday', { frequency: 'weekly' }, SPORT],
    ['an end on the very day of the start', { frequency: 'daily', until: '2026-12-14' }, SPORT],
    [
      'a soirée that crosses midnight, every day',
      { frequency: 'daily' },
      { start: '2026-12-14T21:00', end: '2026-12-15T02:00', allDay: false },
    ],
    [
      'an all-day event of two days, every two days',
      { frequency: 'daily', interval: 2 },
      { start: '2026-12-14', end: '2026-12-15', allDay: true },
    ],
    [
      'a week of holidays every year',
      { frequency: 'yearly' },
      { start: '2026-12-14', end: '2026-12-20', allDay: true },
    ],
    [
      'a long week-end every week, from Sunday back to Monday',
      { frequency: 'weekly', weekdays: [0, 1] },
      { start: '2026-12-14', end: '2026-12-14', allDay: true },
    ],
  ])('accepts %s', (_name, repeat, event) => {
    expect(repeatProblem(repeat, event.start, event.end, event.allDay)).toBeUndefined();
  });
});

describe('firstOccurrences, the slots the overlaps look at', () => {
  it('reads four occurrences of a weekly event on two days', () => {
    expect(
      firstOccurrences({ frequency: 'weekly', weekdays: [1, 4] }, SPORT, PARIS, 4).map(
        ({ start }) => start,
      ),
    ).toEqual(['2026-12-14T18:00', '2026-12-17T18:00', '2026-12-21T18:00', '2026-12-24T18:00']);
  });

  it('skips the weeks between, every two weeks, the weeks starting on Monday', () => {
    const thursday = { start: '2026-12-17T18:00', end: '2026-12-17T21:30', allDay: false };
    expect(
      firstOccurrences({ frequency: 'weekly', weekdays: [1, 4], interval: 2 }, thursday, PARIS, 4),
    ).toEqual([
      { start: '2026-12-17T18:00', end: '2026-12-17T21:30' },
      { start: '2026-12-28T18:00', end: '2026-12-28T21:30' },
      { start: '2026-12-31T18:00', end: '2026-12-31T21:30' },
      { start: '2027-01-11T18:00', end: '2027-01-11T21:30' },
    ]);
  });

  it('keeps the wall hour across the change of clock', () => {
    const march = { start: '2027-03-22T18:00', end: '2027-03-22T19:00', allDay: false };
    expect(firstOccurrences({ frequency: 'weekly' }, march, PARIS, 2)).toEqual([
      { start: '2027-03-22T18:00', end: '2027-03-22T19:00' },
      { start: '2027-03-29T18:00', end: '2027-03-29T19:00' },
    ]);
  });

  it('carries an hour the change of clock removes past the gap, its length kept', () => {
    const night = { start: '2027-03-27T02:30', end: '2027-03-27T03:00', allDay: false };
    expect(firstOccurrences({ frequency: 'daily' }, night, PARIS, 3)).toEqual([
      { start: '2027-03-27T02:30', end: '2027-03-27T03:00' },
      { start: '2027-03-28T03:30', end: '2027-03-28T04:00' },
      { start: '2027-03-29T02:30', end: '2027-03-29T03:00' },
    ]);
  });

  it('carries an end the change of clock removes past the gap, the start kept', () => {
    const night = { start: '2027-03-27T01:30', end: '2027-03-27T02:30', allDay: false };
    expect(firstOccurrences({ frequency: 'daily' }, night, PARIS, 2)).toEqual([
      { start: '2027-03-27T01:30', end: '2027-03-27T02:30' },
      { start: '2027-03-28T01:30', end: '2027-03-28T03:30' },
    ]);
  });

  it('skips the months without the date, as the rule does', () => {
    const last = { start: '2027-01-31T09:00', end: '2027-01-31T10:00', allDay: false };
    expect(
      firstOccurrences({ frequency: 'monthly' }, last, PARIS, 4).map(({ start }) => start),
    ).toEqual(['2027-01-31T09:00', '2027-03-31T09:00', '2027-05-31T09:00', '2027-07-31T09:00']);
  });

  it('skips the years without the 29th of February', () => {
    const leap = { start: '2028-02-29', end: '2028-02-29', allDay: true };
    expect(
      firstOccurrences({ frequency: 'yearly' }, leap, PARIS, 3).map(({ start }) => start),
    ).toEqual(['2028-02-29', '2032-02-29', '2036-02-29']);
  });

  it('keeps the days of an all-day event, every day', () => {
    const days = { start: '2026-12-14', end: '2026-12-15', allDay: true };
    expect(firstOccurrences({ frequency: 'daily', interval: 2 }, days, PARIS, 2)).toEqual([
      { start: '2026-12-14', end: '2026-12-15' },
      { start: '2026-12-16', end: '2026-12-17' },
    ]);
  });

  it('stops at the end of the repetition, after a number or at a day', () => {
    expect(firstOccurrences({ frequency: 'daily', count: 2 }, SPORT, PARIS, 4)).toHaveLength(2);
    expect(
      firstOccurrences({ frequency: 'weekly', until: '2026-12-28' }, SPORT, PARIS, 4).map(
        ({ start }) => start,
      ),
    ).toEqual(['2026-12-14T18:00', '2026-12-21T18:00', '2026-12-28T18:00']);
  });
});
