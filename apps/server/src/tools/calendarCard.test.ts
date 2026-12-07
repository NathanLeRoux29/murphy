import { describe, expect, it } from 'vitest';

import {
  dayAfter,
  dayBefore,
  frenchDay,
  frenchTime,
  instantOfStamp,
  overlapsLine,
  periodOf,
  resultLink,
  writableCalendarsOf,
  recurrenceText,
  type CalendarSnapshot,
} from './calendarCard.js';
import { withUntil, ruleForNewSeries, untilValue } from './calendarWrite.js';

/** A snapshot with two writable calendars and one read-only, as the tools hold it. */
const SNAPSHOT: CalendarSnapshot = {
  timeZone: 'Europe/Paris',
  calendars: [
    {
      ref: 'cal-aaaa1111',
      id: 'perso@exemple.test',
      name: 'Perso',
      color: '#039BE5',
      primary: true,
      writable: true,
      timeZone: 'Europe/Paris',
    },
    {
      ref: 'cal-bbbb2222',
      id: 'famille@group.calendar.exemple.test',
      name: 'Agenda partagé',
      color: null,
      primary: false,
      writable: true,
      timeZone: 'Europe/Paris',
    },
    {
      ref: 'cal-cccc3333',
      id: 'autre@group.calendar.exemple.test',
      name: 'Agenda partagé',
      color: null,
      primary: false,
      writable: false,
      timeZone: 'Europe/Paris',
    },
  ],
};

describe('the card helpers', () => {
  describe('frenchDay', () => {
    it('says the day in French, from its date alone', () => {
      expect(frenchDay('2026-12-08')).toBe('mardi 8 décembre');
      expect(frenchDay('2026-01-01')).toBe('jeudi 1 janvier');
    });
  });

  describe('frenchTime', () => {
    it('says the time without minutes when they are 00', () => {
      expect(frenchTime('2026-12-08T14:00')).toBe('14 h');
      expect(frenchTime('2026-12-08T14:30')).toBe('14 h 30');
    });
  });

  describe('periodOf', () => {
    it('accepts a coherent timed and all-day period, and refuses the others', () => {
      const zone = 'Europe/Paris';
      expect(periodOf('2026-12-08T14:30', '2026-12-08T15:30', false, zone)).toMatchObject({
        startInstant: expect.any(Number) as unknown,
      });
      expect(periodOf('2026-12-08', '2026-12-10', true, zone)).toBeTruthy();
      expect(periodOf('2026-12-08T15:30', '2026-12-08T14:30', false, zone)).toBeUndefined();
      // An hour that does not exist, at the change to daylight saving time.
      expect(periodOf('2026-03-29T02:30', '2026-03-29T03:30', false, zone)).toBeUndefined();
      // The kinds must agree.
      expect(periodOf('2026-12-08', '2026-12-08T15:30', false, zone)).toBeUndefined();
    });
  });

  describe('instantOfStamp', () => {
    it('gives the instant of a wall time in the zone, undefined when it does not exist', () => {
      expect(instantOfStamp('2026-12-08T14:30', 'Europe/Paris')).toBe(
        Date.parse('2026-12-08T13:30:00Z'),
      );
      expect(instantOfStamp('2026-03-29T02:30', 'Europe/Paris')).toBeUndefined();
    });
  });

  describe('dayAfter, dayBefore', () => {
    it('walk the days over a month', () => {
      expect(dayAfter('2026-12-31')).toBe('2027-01-01');
      expect(dayBefore('2027-01-01')).toBe('2026-12-31');
    });
  });

  describe('resultLink', () => {
    it('takes an https address on Google Calendar only', () => {
      expect(resultLink('https://calendar.google.com/calendar/event?eid=x')).toBeTruthy();
      expect(resultLink('https://www.google.com/calendar/event?eid=x')).toBeTruthy();
      expect(resultLink('http://calendar.google.com/calendar/event?eid=x')).toBeUndefined();
      expect(resultLink('https://exemple.test/event')).toBeUndefined();
      expect(resultLink(undefined)).toBeUndefined();
      expect(resultLink('not an address')).toBeUndefined();
    });
  });

  describe('writableCalendarsOf', () => {
    it('lists the writable calendars, two of them named the same told apart by their reference', () => {
      expect(writableCalendarsOf(SNAPSHOT)).toEqual([
        { ref: 'cal-aaaa1111', name: 'Perso', primary: true, color: '#039BE5' },
        { ref: 'cal-bbbb2222', name: 'Agenda partagé', primary: false },
      ]);
    });
  });

  describe('overlapsLine', () => {
    it('cites the overlaps, the plural of the others included', () => {
      expect(
        overlapsLine({
          count: 1,
          items: [{ title: 'Dentiste', start: '2026-12-08T14:00', end: '2026-12-08T15:00' }],
        }),
      ).toBe('Chevauche : Dentiste (14 h–15 h).');
      expect(
        overlapsLine({
          count: 3,
          items: [
            { title: 'A', start: '2026-12-08T14:00', end: '2026-12-08T15:00' },
            { title: 'B', start: '2026-12-08T15:00', end: '2026-12-08T16:00' },
          ],
        }),
      ).toBe('Chevauche : A (14 h–15 h), B (15 h–16 h) et 1 autre.');
      expect(
        overlapsLine({
          count: 4,
          items: [{ title: 'A', start: '2026-12-08T14:00', end: '2026-12-08T15:00' }],
        }),
      ).toBe('Chevauche : A (14 h–15 h) et 3 autres.');
    });
  });

  describe('recurrenceText', () => {
    it('tells the simple rules in French', () => {
      expect(recurrenceText(['RRULE:FREQ=DAILY'])).toBe('Chaque jour');
      expect(recurrenceText(['RRULE:FREQ=WEEKLY'])).toBe('Chaque semaine');
      expect(recurrenceText(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,VF'])).toBe('Se répète');
      expect(recurrenceText(['RRULE:FREQ=MONTHLY'])).toBe('Chaque mois');
      expect(recurrenceText(['RRULE:FREQ=YEARLY'])).toBe('Chaque année');
    });

    it('tells the interval and the days of the week', () => {
      expect(recurrenceText(['RRULE:FREQ=DAILY;INTERVAL=3'])).toBe('Tous les 3 jours');
      expect(recurrenceText(['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU'])).toBe(
        'Toutes les 2 semaines, le mardi',
      );
      expect(recurrenceText(['RRULE:FREQ=WEEKLY;BYDAY=MO,FR'])).toBe(
        'Chaque semaine, le lundi et vendredi',
      );
      expect(recurrenceText(['RRULE:FREQ=MONTHLY;BYMONTHDAY=15'])).toBe('Chaque mois, le 15');
      expect(recurrenceText(['RRULE:FREQ=YEARLY;INTERVAL=2'])).toBe('Tous les 2 ans');
    });

    it('falls back on « Se répète » for the rules it does not say better', () => {
      expect(recurrenceText(['RRULE:FREQ=WEEKLY;BYDAY=1MO'])).toBe('Se répète');
      expect(recurrenceText(['RRULE:FREQ=DAILY;BYDAY=MO'])).toBe('Se répète');
      expect(recurrenceText(['RRULE:FREQ=MONTHLY;BYDAY=FR'])).toBe('Se répète');
      expect(recurrenceText(['RRULE:FREQ=YEARLY;BYMONTHDAY=29'])).toBe('Se répète');
      expect(recurrenceText(['RRULE:FREQ=WEEKLY', 'EXDATE:20270101T100000'])).toBe('Se répète');
      expect(recurrenceText(['RRULE:FREQ=WEEKLY;INTERVAL=0'])).toBe('Se répète');
      expect(recurrenceText(['RDATE:20270101T100000'])).toBe('Se répète');
      expect(recurrenceText(undefined)).toBeUndefined();
    });
  });

  describe('withUntil, the rules of a series cut', () => {
    it('replaces the RRULE line, wherever it stands, and keeps the other lines', () => {
      expect(
        withUntil(
          [
            'EXDATE;TZID=Europe/Paris:20261201T140000',
            'RRULE:FREQ=WEEKLY;BYDAY=TU',
            'RDATE;TZID=Europe/Paris:20270105T140000',
          ],
          '20261208T125959Z',
        ),
      ).toEqual([
        'EXDATE;TZID=Europe/Paris:20261201T140000',
        'RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261208T125959Z',
        'RDATE;TZID=Europe/Paris:20270105T140000',
      ]);
    });

    it('replaces an UNTIL or a COUNT that was already there', () => {
      expect(withUntil(['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'], '20261208T125959Z')).toEqual([
        'RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261208T125959Z',
      ]);
      expect(withUntil(['RRULE:FREQ=DAILY'], '20261208T125959Z')).toEqual([
        'RRULE:FREQ=DAILY;UNTIL=20261208T125959Z',
      ]);
    });
  });

  describe('ruleForNewSeries, the rules of the series the action starts', () => {
    it('drops the UNTIL of a cut, and turns a COUNT into what remains', () => {
      expect(ruleForNewSeries(['RRULE:FREQ=WEEKLY;BYDAY=TU'], undefined)).toEqual([
        'RRULE:FREQ=WEEKLY;BYDAY=TU',
      ]);
      expect(
        ruleForNewSeries(['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261208T125959Z'], undefined),
      ).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=TU']);
      expect(ruleForNewSeries(['RRULE:FREQ=DAILY;COUNT=10'], 4)).toEqual([
        'RRULE:FREQ=DAILY;COUNT=4',
      ]);
    });

    it('keeps the other lines, and never brings a COUNT back below one', () => {
      expect(ruleForNewSeries(['RDATE:20270105T140000', 'RRULE:FREQ=DAILY;COUNT=3'], 0)).toEqual([
        'RDATE:20270105T140000',
        'RRULE:FREQ=DAILY;COUNT=0',
      ]);
    });
  });

  describe('untilValue', () => {
    it('gives a UTC instant one second before, or the day before for an all-day series', () => {
      expect(untilValue(Date.parse('2026-12-08T13:00:00Z'), false)).toBe('20261208T125959Z');
      expect(untilValue(Date.parse('2026-12-08T12:00:00Z'), true)).toBe('20261207');
    });
  });
});
