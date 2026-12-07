import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { CALENDAR_NAME_MAX_LENGTH, calendarStatusResponseSchema } from './calendar';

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
