import { describe, expect, it } from 'vitest';

import {
  dayAfter,
  dayBefore,
  frenchDay,
  frenchTime,
  instantOfStamp,
  overlapsLine,
  overlapsOf,
  overlapsOfSlots,
  periodOf,
  resultLink,
  writableCalendarsOf,
  recurrenceText,
  type CalendarSnapshot,
} from './calendarCard.js';
import { withUntil, ruleForNewSeries, untilValue } from './calendarWrite.js';
import type { EventInfo } from '../google/calendar.js';
import { GoogleError } from '../google/http.js';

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

    it('says the day of each overlap, for an event that repeats', () => {
      expect(
        overlapsLine(
          {
            count: 2,
            items: [
              { title: 'Réunion', start: '2026-12-14T18:30', end: '2026-12-14T19:00' },
              { title: 'Dentiste', start: '2026-12-21T18:00', end: '2026-12-21T19:00' },
            ],
          },
          true,
        ),
      ).toBe(
        'Chevauche : Réunion (lundi 14 décembre, 18 h 30–19 h), Dentiste (lundi 21 décembre, 18 h–19 h).',
      );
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
        'Chaque semaine, le lundi et le vendredi',
      );
      expect(recurrenceText(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR'])).toBe(
        'Chaque semaine, le lundi, le mercredi et le vendredi',
      );
      expect(recurrenceText(['RRULE:FREQ=MONTHLY;BYMONTHDAY=15'])).toBe('Chaque mois, le 15');
      expect(recurrenceText(['RRULE:FREQ=YEARLY;INTERVAL=2'])).toBe('Tous les 2 ans');
    });

    it('falls back on « Se répète » for the rules it does not say better', () => {
      expect(recurrenceText(['RRULE:FREQ=WEEKLY;BYDAY=1MO'])).toBe('Se répète');
      expect(recurrenceText(['RRULE:FREQ=DAILY;BYDAY=MO'])).toBe('Se répète');
      expect(recurrenceText(['RRULE:FREQ=MONTHLY;BYDAY=FR'])).toBe('Se répète');
      expect(recurrenceText(['RRULE:FREQ=YEARLY;BYMONTHDAY=29'])).toBe('Se répète');
      expect(recurrenceText(['RRULE:FREQ=WEEKLY;INTERVAL=0'])).toBe('Se répète');
      expect(recurrenceText(['RDATE:20270101T100000'])).toBe('Se répète');
      expect(recurrenceText(undefined)).toBeUndefined();
    });

    it('tells the rule behind its exceptions, the EXDATE and RDATE lines aside', () => {
      expect(recurrenceText(['RRULE:FREQ=WEEKLY', 'EXDATE:20270101T100000'])).toBe(
        'Chaque semaine',
      );
      expect(
        recurrenceText(['RRULE:FREQ=DAILY;COUNT=6', 'EXDATE;TZID=Europe/Paris:20270107T233000']),
      ).toBe('Chaque jour');
      expect(
        recurrenceText(['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=6', 'EXDATE;VALUE=DATE:20270126']),
      ).toBe('Chaque semaine, le mardi');
    });
  });

  describe('withUntil, the rules of a series cut', () => {
    // The cut stands at the occurrence of the fixed day, 14 h in Paris.
    const CUT = Date.parse('2026-12-08T13:00:00Z');
    const CUT_OPTIONS = { cutInstant: CUT, allDay: false, zone: 'Europe/Paris' };

    it('cuts just before the occurrence, the COUNT and the UNTIL gone, the EXDATE kept', () => {
      expect(
        withUntil(
          [
            'EXDATE;TZID=Europe/Paris:20261201T140000',
            'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10',
            'RDATE;TZID=Europe/Paris:20261202T140000',
          ],
          CUT_OPTIONS,
        ),
      ).toEqual([
        'EXDATE;TZID=Europe/Paris:20261201T140000',
        'RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261208T125959Z',
        'RDATE;TZID=Europe/Paris:20261202T140000',
      ]);
    });

    it('takes the RDATE entries from the cut on out of the old series', () => {
      expect(
        withUntil(
          ['RDATE:20261201T140000,20270105T140000', 'RRULE:FREQ=WEEKLY;BYDAY=TU'],
          CUT_OPTIONS,
        ),
      ).toEqual(['RDATE:20261201T140000', 'RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261208T125959Z']);
      // An entry that cannot be read stays, so that nothing is lost.
      expect(withUntil(['RDATE:unedate', 'RRULE:FREQ=DAILY'], CUT_OPTIONS)).toEqual([
        'RDATE:unedate',
        'RRULE:FREQ=DAILY;UNTIL=20261208T125959Z',
      ]);
    });

    it('cuts an all-day series to the day before the occurrence', () => {
      expect(
        withUntil(['RRULE:FREQ=DAILY'], {
          ...CUT_OPTIONS,
          allDay: true,
          cutInstant: Date.parse('2026-12-08T12:00:00Z'),
        }),
      ).toEqual(['RRULE:FREQ=DAILY;UNTIL=20261207']);
    });
  });

  describe('ruleForNewSeries, the rules of the series the action starts', () => {
    // The cut stands at the occurrence of the fixed day, 14 h in Paris.
    const CUT = Date.parse('2026-12-08T13:00:00Z');
    const CUT_OPTIONS = { cutInstant: CUT, zone: 'Europe/Paris', allDay: false };

    it('never carries a COUNT nor an UNTIL of its own making, and none at all when the series is endless', () => {
      expect(ruleForNewSeries(['RRULE:FREQ=WEEKLY;BYDAY=TU'], CUT_OPTIONS)).toEqual([
        'RRULE:FREQ=WEEKLY;BYDAY=TU',
      ]);
    });

    it('keeps the UNTIL a series that ended at a date already had', () => {
      expect(ruleForNewSeries(['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20260331'], CUT_OPTIONS)).toEqual([
        'RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20260331',
      ]);
    });

    it('bounds a series that had a COUNT by the end of the local day of the last original occurrence', () => {
      // The last occurrence stood on December 29 at 14 h in Paris: the new series may use the
      // whole day, so that moving the hour loses nothing.
      expect(
        ruleForNewSeries(['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'], {
          ...CUT_OPTIONS,
          lastOriginal: '2026-12-29T14:00',
        }),
      ).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261229T225959Z']);
      // An all-day series takes the day of the last original occurrence, alone.
      expect(
        ruleForNewSeries(['RRULE:FREQ=DAILY;COUNT=5'], {
          ...CUT_OPTIONS,
          allDay: true,
          lastOriginal: '2026-12-29',
        }),
      ).toEqual(['RRULE:FREQ=DAILY;UNTIL=20261229']);
      // No last original is known (the rule was frozen without one): the new series holds the
      // occurrence acted on, alone, rather than repeating without end.
      expect(ruleForNewSeries(['RRULE:FREQ=DAILY;COUNT=10'], CUT_OPTIONS)).toEqual([
        'RRULE:FREQ=DAILY;UNTIL=20261208T225959Z',
      ]);
      // The same, all-day and in a zone west of UTC: the day of the occurrence, not the one an
      // instant would give.
      expect(
        ruleForNewSeries(['RRULE:FREQ=DAILY;COUNT=10'], {
          cutInstant: Date.parse('2027-01-12T17:00:00Z'),
          zone: 'America/New_York',
          allDay: true,
        }),
      ).toEqual(['RRULE:FREQ=DAILY;UNTIL=20270112']);
    });

    it('bounds an all-day series by the day of the last original occurrence, whatever the zone', () => {
      expect(
        ruleForNewSeries(['RRULE:FREQ=DAILY;COUNT=5'], {
          cutInstant: Date.parse('2027-01-12T17:00:00Z'),
          zone: 'America/New_York',
          allDay: true,
          lastOriginal: '2027-01-15',
        }),
      ).toEqual(['RRULE:FREQ=DAILY;UNTIL=20270115']);
      // The same, for a timed series in a zone west of UTC: the end of the day is the one of
      // the zone.
      expect(
        ruleForNewSeries(['RRULE:FREQ=DAILY;COUNT=5'], {
          cutInstant: Date.parse('2027-01-12T17:00:00Z'),
          zone: 'America/New_York',
          allDay: false,
          lastOriginal: '2027-01-15T14:00',
        }),
      ).toEqual(['RRULE:FREQ=DAILY;UNTIL=20270116T045959Z']);
    });

    it('splits an all-day series by its days, an RDATE of the cut day going to the new one', () => {
      const options = {
        cutInstant: Date.parse('2027-01-12T17:00:00Z'),
        zone: 'America/New_York',
        allDay: true,
      };
      // The cut stands on January 12: the old series keeps the RDATE of the 5th, the new one
      // takes the ones of the 12th and the 13th, by day and not by instant.
      expect(
        withUntil(['RRULE:FREQ=DAILY', 'RDATE;VALUE=DATE:20270105,20270112,20270113'], options),
      ).toEqual(['RRULE:FREQ=DAILY;UNTIL=20270111', 'RDATE;VALUE=DATE:20270105']);
      expect(
        ruleForNewSeries(
          ['RRULE:FREQ=DAILY', 'RDATE;VALUE=DATE:20270105,20270112,20270113'],
          options,
        ),
      ).toEqual(['RRULE:FREQ=DAILY', 'RDATE;VALUE=DATE:20270112,20270113']);
      // The same for the EXDATE lines.
      expect(
        withUntil(['RRULE:FREQ=DAILY', 'EXDATE;VALUE=DATE:20270105,20270112,20270113'], options),
      ).toEqual([
        'RRULE:FREQ=DAILY;UNTIL=20270111',
        'EXDATE;VALUE=DATE:20270105,20270112,20270113',
      ]);
      expect(
        ruleForNewSeries(
          ['RRULE:FREQ=DAILY', 'EXDATE;VALUE=DATE:20270105,20270112,20270113'],
          options,
        ),
      ).toEqual(['RRULE:FREQ=DAILY', 'EXDATE;VALUE=DATE:20270112,20270113']);
    });

    it('keeps only the RDATE entries from the cut on, and re-anchors the EXDATE ones at the hour the new series gives them', () => {
      // The occurrences the new series brings stand at 16 h: an exclusion the rule carried at
      // 14 h excludes the slot of its day at that hour, told in UTC.
      expect(
        ruleForNewSeries(
          [
            'RRULE:FREQ=WEEKLY;BYDAY=TU',
            'EXDATE;TZID=Europe/Paris:20261201T140000,20261215T140000',
            'RDATE:20261201,20270105',
            'RDATE;TZID=Europe/Paris:20261202T140000,20270106T140000',
          ],
          { ...CUT_OPTIONS, slotTime: '16:00' },
        ),
      ).toEqual([
        'RRULE:FREQ=WEEKLY;BYDAY=TU',
        'EXDATE:20261215T150000Z',
        'RDATE:20270105',
        'RDATE;TZID=Europe/Paris:20270106T140000',
      ]);
      // An entry that cannot be read stays, so that nothing is lost.
      expect(
        ruleForNewSeries(['RDATE:unedate', 'EXDATE:unedate', 'RRULE:FREQ=DAILY'], CUT_OPTIONS),
      ).toEqual(['RDATE:unedate', 'EXDATE:unedate', 'RRULE:FREQ=DAILY']);
    });

    it('shifts the EXDATE entries and the bound of the last occurrence by the days the move counts', () => {
      // The series was carried a day later: an exclusion follows its day, and the last
      // occurrence the COUNT bounded stands a day later too.
      expect(
        ruleForNewSeries(
          ['RRULE:FREQ=DAILY;COUNT=10', 'EXDATE;TZID=Europe/Paris:20261215T140000'],
          { ...CUT_OPTIONS, slotTime: '16:00', dayShift: 1 },
        ),
      ).toEqual(['RRULE:FREQ=DAILY;UNTIL=20261208T225959Z', 'EXDATE:20261216T150000Z']);
      expect(
        ruleForNewSeries(['RRULE:FREQ=DAILY;COUNT=5'], {
          ...CUT_OPTIONS,
          lastOriginal: '2026-12-29T14:00',
          dayShift: 1,
        }),
      ).toEqual(['RRULE:FREQ=DAILY;UNTIL=20261230T225959Z']);
      // Carried a day earlier, the same the other way.
      expect(
        ruleForNewSeries(['RRULE:FREQ=DAILY;COUNT=5'], {
          ...CUT_OPTIONS,
          lastOriginal: '2026-12-29T14:00',
          dayShift: -1,
        }),
      ).toEqual(['RRULE:FREQ=DAILY;UNTIL=20261228T225959Z']);
    });

    it('carries the single day of a weekly rule by the days the move counts', () => {
      // The series was carried a day later: it now repeats on the Wednesday, the day its first
      // occurrence stands on.
      expect(
        ruleForNewSeries(['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=6'], {
          ...CUT_OPTIONS,
          lastOriginal: '2026-12-29T14:00',
          dayShift: 1,
        }),
      ).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261230T225959Z']);
      // Carried a day earlier, the same the other way.
      expect(
        ruleForNewSeries(['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=6'], {
          ...CUT_OPTIONS,
          lastOriginal: '2026-12-29T14:00',
          dayShift: -1,
        }),
      ).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261228T225959Z']);
      // A daily rule carries nothing: its occurrences follow the day of its start.
      expect(
        ruleForNewSeries(['RRULE:FREQ=DAILY;COUNT=6'], {
          ...CUT_OPTIONS,
          lastOriginal: '2026-12-29T14:00',
          dayShift: 1,
        }),
      ).toEqual(['RRULE:FREQ=DAILY;UNTIL=20261230T225959Z']);
    });

    it('merges the cancelled occurrences into the exclusions of the new series, each told once', () => {
      const options = {
        cutInstant: Date.parse('2027-01-12T17:00:00Z'),
        zone: 'America/New_York',
        allDay: true,
      };
      // The occurrence cancelled on the 13th is already an EXDATE of the rule: one exclusion,
      // not two.
      expect(
        ruleForNewSeries(['RRULE:FREQ=DAILY', 'EXDATE;VALUE=DATE:20270105,20270112,20270113'], {
          ...options,
          cancelled: ['2027-01-13'],
        }),
      ).toEqual(['RRULE:FREQ=DAILY', 'EXDATE;VALUE=DATE:20270112,20270113']);
      // Timed, the cancelled ones stand at the hour the new series gives them.
      expect(
        ruleForNewSeries(['RRULE:FREQ=WEEKLY;BYDAY=TU', 'EXDATE;VALUE=DATE:20261210'], {
          ...CUT_OPTIONS,
          cancelled: ['2026-12-15T14:00'],
          slotTime: '16:00',
        }),
      ).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=TU', 'EXDATE:20261210T150000Z,20261215T150000Z']);
    });
  });

  describe('untilValue', () => {
    it('gives a UTC instant one second before, or the day before for an all-day series', () => {
      expect(untilValue(Date.parse('2026-12-08T13:00:00Z'), false)).toBe('20261208T125959Z');
      expect(untilValue(Date.parse('2026-12-08T12:00:00Z'), true)).toBe('20261207');
    });
  });
});

describe('overlapsOf, the reads of every calendar', () => {
  const SNAPSHOT: CalendarSnapshot = {
    timeZone: 'Europe/Paris',
    calendars: [
      {
        ref: 'cal-aaaa1111',
        id: 'perso@exemple.test',
        name: 'Perso',
        color: null,
        primary: true,
        writable: true,
        timeZone: 'Europe/Paris',
      },
      {
        ref: 'cal-bbbb2222',
        id: 'famille@group.calendar.exemple.test',
        name: 'Famille',
        color: null,
        primary: false,
        writable: true,
        timeZone: 'Europe/Paris',
      },
    ],
  };

  it('says the agenda is disconnected when every calendar says so, not Google down', async () => {
    const calendar = {
      listCalendars: () => Promise.resolve([]),
      listEvents: () => Promise.reject(new GoogleError('disconnected')),
    };
    await expect(
      overlapsOf(
        calendar,
        SNAPSHOT,
        '2026-12-08T14:00',
        '2026-12-08T15:00',
        false,
        'Europe/Paris',
        {},
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ reason: 'disconnected' });
  });

  it('looks at every slot of an event that repeats, an event crossing two of them counted once', async () => {
    const listed: EventInfo[] = [
      {
        id: 'evt-reunion',
        status: 'confirmed',
        summary: 'Réunion',
        start: { dateTime: '2026-12-14T18:30:00+01:00' },
        end: { dateTime: '2026-12-14T19:00:00+01:00' },
      },
      {
        id: 'evt-seminaire',
        status: 'confirmed',
        summary: 'Séminaire',
        start: { dateTime: '2026-12-14T08:00:00+01:00' },
        end: { dateTime: '2026-12-15T20:00:00+01:00' },
      },
      {
        id: 'evt-dentiste',
        status: 'confirmed',
        summary: 'Dentiste',
        start: { dateTime: '2026-12-16T18:00:00+01:00' },
        end: { dateTime: '2026-12-16T19:00:00+01:00' },
      },
    ];
    const windows: string[] = [];
    const calendar = {
      listCalendars: () => Promise.resolve([]),
      listEvents: (calendarId: string, period: { timeMin?: string }) => {
        windows.push(`${calendarId} ${period.timeMin ?? ''}`);
        // Each calendar answers the same events, whatever the window: what the slot keeps counts.
        return Promise.resolve({
          events: calendarId === 'perso@exemple.test' ? listed : [],
          more: false,
        });
      },
    };
    const { overlaps, unchecked } = await overlapsOfSlots(
      calendar,
      SNAPSHOT,
      [
        { start: '2026-12-14T18:00', end: '2026-12-14T21:30' },
        { start: '2026-12-15T18:00', end: '2026-12-15T21:30' },
        { start: '2026-12-16T18:00', end: '2026-12-16T21:30' },
      ],
      false,
      'Europe/Paris',
      {},
      new AbortController().signal,
    );
    expect(overlaps).toEqual({
      count: 3,
      items: [
        { title: 'Séminaire', start: '2026-12-14T08:00', end: '2026-12-15T20:00' },
        { title: 'Réunion', start: '2026-12-14T18:30', end: '2026-12-14T19:00' },
        { title: 'Dentiste', start: '2026-12-16T18:00', end: '2026-12-16T19:00' },
      ],
    });
    expect(unchecked).toEqual([]);
    // Every slot is read on every calendar, its own window each time.
    expect(windows).toHaveLength(6);
    expect(new Set(windows).size).toBe(6);
  });

  it('names each calendar a read failed in, once, and still cites what the others hold', async () => {
    const calendar = {
      listCalendars: () => Promise.resolve([]),
      listEvents: (calendarId: string, period: { timeMin?: string }) =>
        calendarId === 'famille@group.calendar.exemple.test'
          ? Promise.reject(new GoogleError('unavailable', 403))
          : Promise.resolve({
              events: [
                {
                  id: 'evt-reunion',
                  status: 'confirmed' as const,
                  summary: 'Réunion',
                  start: { dateTime: `${(period.timeMin ?? '').slice(0, 10)}T18:30:00+01:00` },
                  end: { dateTime: `${(period.timeMin ?? '').slice(0, 10)}T19:00:00+01:00` },
                },
              ],
              more: false,
            }),
    };
    const { overlaps, unchecked } = await overlapsOfSlots(
      calendar,
      SNAPSHOT,
      [
        { start: '2026-12-14T18:00', end: '2026-12-14T21:30' },
        { start: '2026-12-15T18:00', end: '2026-12-15T21:30' },
      ],
      false,
      'Europe/Paris',
      {},
      new AbortController().signal,
    );
    expect(unchecked).toEqual(['Famille']);
    expect(overlaps?.count).toBe(2);
  });

  it('says Google is down when no read at all went through', async () => {
    const calendar = {
      listCalendars: () => Promise.resolve([]),
      listEvents: () => Promise.reject(new GoogleError('unavailable', 403)),
    };
    await expect(
      overlapsOfSlots(
        calendar,
        SNAPSHOT,
        [{ start: '2026-12-14T18:00', end: '2026-12-14T21:30' }],
        false,
        'Europe/Paris',
        {},
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ reason: 'unavailable' });
  });
});
