import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import {
  CALENDAR_NAME_MAX_LENGTH,
  MAX_REPEAT_COUNT,
  MAX_REPEAT_INTERVAL,
  calendarCardSchema,
  calendarRefSchema,
  calendarRepeatSchema,
  calendarStatusResponseSchema,
} from './calendar';

/** An event of the card, timed, in the zone of the card. */
const timedEvent = {
  title: 'Garagiste',
  start: '2026-12-08T14:30',
  end: '2026-12-08T15:30',
  allDay: false,
  location: 'Atelier',
  calendar: { ref: 'cal-1234abcd', name: 'Perso', color: '#7986CB', primary: true },
};

/** A full card of a creation, the way a write tool builds it. */
const createCard = {
  operation: 'create',
  event: timedEvent,
  overlaps: {
    count: 1,
    items: [{ title: 'Dentiste', start: '2026-12-08T14:00', end: '2026-12-08T15:00' }],
  },
  writableCalendars: [
    { ref: 'cal-1234abcd', name: 'Perso', color: '#7986CB', primary: true },
    { ref: 'cal-5678efab', name: 'Famille', color: '#9A69C7', primary: false },
  ],
  timeZone: 'Europe/Paris',
};

/** An update card: the event as it will be, the values before for the fields that change. */
const updateCard = {
  operation: 'update',
  event: { ...timedEvent, title: 'Garagiste', start: '2026-12-08T16:00' },
  before: { start: '2026-12-08T14:30' },
  timeZone: 'Europe/Paris',
};

/** A deletion of one occurrence of an event that repeats. */
const deleteCard = {
  operation: 'delete',
  event: {
    title: 'Atelier',
    start: '2026-12-08T14:00',
    end: '2026-12-08T15:00',
    allDay: false,
    calendar: { ref: 'cal-1234abcd', name: 'Perso', primary: true },
  },
  recurrence: 'Chaque semaine, le mardi',
  scope: 'one',
  timeZone: 'Europe/Paris',
};

const connected = {
  state: 'connected',
  connectedAt: '2026-12-06T18:30:00.000Z',
  timeZone: 'Europe/Paris',
  calendars: [
    { name: 'Perso', primary: true, readOnly: false },
    { name: 'Anniversaires', primary: false, readOnly: true },
  ],
};

describe('calendarStatusResponseSchema', () => {
  it.each(['disconnected', 'expired'])('accepts the state %s alone', (state) => {
    expect(calendarStatusResponseSchema.parse({ state })).toEqual({ state });
  });

  it('accepts a connected calendar with its date, its time zone and its calendars', () => {
    expect(calendarStatusResponseSchema.parse(connected)).toEqual(connected);
  });

  it('accepts a connected calendar without the detail, when Google cannot be reached', () => {
    const bare = { state: 'connected', connectedAt: connected.connectedAt };
    expect(calendarStatusResponseSchema.parse(bare)).toEqual(bare);
  });

  it('accepts a connected calendar whose time zone is unknown', () => {
    const withoutZone = {
      state: 'connected',
      connectedAt: connected.connectedAt,
      calendars: connected.calendars,
    };
    expect(calendarStatusResponseSchema.parse(withoutZone)).toEqual(withoutZone);
  });

  it('pins the longest name of a calendar', () => {
    expect(CALENDAR_NAME_MAX_LENGTH).toBe(200);
    const long = { name: 'é'.repeat(CALENDAR_NAME_MAX_LENGTH), primary: false, readOnly: true };
    expect(calendarStatusResponseSchema.parse({ ...connected, calendars: [long] })).toBeTruthy();
  });

  it.each([
    ['an unknown state', { state: 'revoked' }],
    ['a connected calendar without its date', { state: 'connected' }],
    ['a date that is not ISO', { ...connected, connectedAt: 'hier' }],
    ['an empty name', { ...connected, calendars: [{ name: '', primary: true, readOnly: false }] }],
    [
      'a name over the limit',
      {
        ...connected,
        calendars: [
          { name: 'a'.repeat(CALENDAR_NAME_MAX_LENGTH + 1), primary: true, readOnly: false },
        ],
      },
    ],
    ['a calendar without readOnly', { ...connected, calendars: [{ name: 'A', primary: true }] }],
  ])('refuses %s', (_name, body) => {
    expect(() => calendarStatusResponseSchema.parse(body)).toThrow(ZodError);
  });
});

describe('calendarCardSchema', () => {
  it('takes a creation card with its overlaps and the calendars the owner may choose', () => {
    expect(calendarCardSchema.parse(createCard)).toEqual(createCard);
  });

  it('takes the calendars whose overlaps could not be read: counted, three named at most', () => {
    const unchecked = {
      ...createCard,
      uncheckedCalendars: { count: 25, names: ['Club 1', 'Club 2', 'Club 3'] },
    };
    expect(calendarCardSchema.parse(unchecked)).toEqual(unchecked);
    for (const uncheckedCalendars of [
      { count: 1, names: [] },
      { count: 4, names: ['A', 'B', 'C', 'D'] },
      { count: 0, names: ['A'] },
      ['Famille'],
    ]) {
      expect(() => calendarCardSchema.parse({ ...createCard, uncheckedCalendars })).toThrow(
        ZodError,
      );
    }
  });

  it('takes an update card with the values before, on the fields that change alone', () => {
    expect(calendarCardSchema.parse(updateCard)).toEqual(updateCard);
  });

  it('takes a deletion of one occurrence of an event that repeats', () => {
    expect(calendarCardSchema.parse(deleteCard)).toEqual(deleteCard);
  });

  it('takes an event without a title, nor a place, nor a description', () => {
    const bare = {
      operation: 'create',
      event: {
        start: '2026-12-08',
        end: '2026-12-09',
        allDay: true,
        calendar: { ref: 'cal-11112222', name: 'Agenda partagé', primary: false },
      },
      timeZone: 'Europe/Paris',
    };
    expect(calendarCardSchema.parse(bare)).toEqual(bare);
  });

  it('carries the reference of every calendar, and the note principal or not', () => {
    // Two calendars may share a name (« Agenda partagé »): the reference tells them apart, for
    // the panel « Modifier » and the app.
    expect(timedEvent.calendar.ref).toMatch(/^cal-[0-9a-f]+$/);
    for (const entry of createCard.writableCalendars) expect(typeof entry.primary).toBe('boolean');
  });

  it('pins a color as Google gives it, #RRGGBB', () => {
    expect(
      calendarCardSchema.parse({
        ...createCard,
        event: { ...timedEvent, calendar: { ...timedEvent.calendar, color: '#000000' } },
      }),
    ).toBeTruthy();
    expect(() =>
      calendarCardSchema.parse({
        ...createCard,
        event: { ...timedEvent, calendar: { ...timedEvent.calendar, color: 'blue' } },
      }),
    ).toThrow(ZodError);
    expect(() =>
      calendarCardSchema.parse({
        ...createCard,
        event: { ...timedEvent, calendar: { ...timedEvent.calendar, color: '#12345' } },
      }),
    ).toThrow(ZodError);
  });

  it.each([
    ['an unknown operation', { ...createCard, operation: 'move' }],
    [
      'an event without its calendar',
      { ...createCard, event: { ...timedEvent, calendar: undefined } },
    ],
    ['a start that is no stamp', { ...createCard, event: { ...timedEvent, start: 'demain 14 h' } }],
    ['an end that is no stamp', { ...createCard, event: { ...timedEvent, end: '14:30' } }],
    ['an overlap without its count', { ...createCard, overlaps: { items: [] } }],
    ['a count below one', { ...createCard, overlaps: { count: 0, items: [] } }],
    [
      'more than three overlaps shown',
      {
        ...createCard,
        overlaps: {
          count: 4,
          items: [1, 2, 3, 4].map(() => ({
            title: 'A',
            start: '2026-12-08T14:00',
            end: '2026-12-08T15:00',
          })),
        },
      },
    ],
    ['a scope that is not one of the two', { ...deleteCard, scope: 'series' }],
    [
      'the calendar of the event without its reference',
      { ...createCard, event: { ...timedEvent, calendar: { name: 'Perso', primary: true } } },
    ],
    [
      'a writable calendar without its reference',
      { ...createCard, writableCalendars: [{ name: 'Perso' }] },
    ],
    [
      'a writable calendar whose reference is no reference',
      { ...createCard, writableCalendars: [{ ref: 'proprietaire@exemple.test', name: 'Perso' }] },
    ],
    ['a card without its zone', { ...createCard, timeZone: undefined }],
    ['an empty title', { ...createCard, event: { ...timedEvent, title: '   ' } }],
    [
      'a title over the limit of the texts shown',
      { ...createCard, event: { ...timedEvent, title: 'a'.repeat(201) } },
    ],
  ])('refuses %s', (_name, body) => {
    expect(() => calendarCardSchema.parse(body)).toThrow(ZodError);
  });
});

describe('calendarRefSchema', () => {
  it('takes the references the reading tool derives, and longer ones on a collision', () => {
    expect(calendarRefSchema.safeParse('cal-1234abcd').success).toBe(true);
    expect(calendarRefSchema.safeParse('cal-1234abcd5678efab').success).toBe(true);
  });

  it('refuses anything else: a name, a Google id, an address', () => {
    for (const notARef of ['Perso', 'proprietaire@exemple.test', 'cal-', 'cal-1234']) {
      expect(calendarRefSchema.safeParse(notARef).success).toBe(false);
    }
  });
});

describe('calendarRepeatSchema', () => {
  it.each([
    ['a daily repetition', { frequency: 'daily' }],
    [
      'a weekly one on two days, every two weeks',
      { frequency: 'weekly', weekdays: [1, 4], interval: 2 },
    ],
    ['a monthly one that ends at a date', { frequency: 'monthly', until: '2027-06-30' }],
    ['an end on the last day of 2100', { frequency: 'daily', until: '2100-12-31' }],
    ['a yearly one that ends after ten times', { frequency: 'yearly', count: 10 }],
  ])('takes %s', (_name, repeat) => {
    expect(calendarRepeatSchema.parse(repeat)).toEqual(repeat);
  });

  it.each([
    ['an unknown frequency', { frequency: 'hourly' }],
    ['an interval of zero', { frequency: 'daily', interval: 0 }],
    ['an interval over the limit', { frequency: 'daily', interval: MAX_REPEAT_INTERVAL + 1 }],
    ['a count of zero', { frequency: 'daily', count: 0 }],
    ['a count over the limit', { frequency: 'daily', count: MAX_REPEAT_COUNT + 1 }],
    ['an end that is no day', { frequency: 'daily', until: '30 juin' }],
    ['an end at a day no calendar holds', { frequency: 'daily', until: '2027-02-30' }],
    ['an end at a month no calendar holds', { frequency: 'daily', until: '2027-13-01' }],
    ['an end after the year 2100', { frequency: 'daily', until: '2101-01-01' }],
    ['an end in the year 10000 and more', { frequency: 'daily', until: '99999-01-01' }],
    ['a day of the week twice', { frequency: 'weekly', weekdays: [1, 1] }],
    ['no day of the week at all', { frequency: 'weekly', weekdays: [] }],
    ['a rule written out', { frequency: 'weekly', rule: 'RRULE:FREQ=WEEKLY' }],
  ])('refuses %s', (_name, repeat) => {
    expect(() => calendarRepeatSchema.parse(repeat)).toThrow(ZodError);
  });
});
