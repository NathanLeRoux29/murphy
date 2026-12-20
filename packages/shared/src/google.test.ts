import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { googleStatusResponseSchema } from './google';

const connected = {
  state: 'connected',
  connectedAt: '2026-12-20T09:15:00.000Z',
  calendar: true,
  gmail: true,
  mailAlerts: false,
};

describe('googleStatusResponseSchema', () => {
  it('accepts a connection with the calendar and Gmail, since its date', () => {
    expect(googleStatusResponseSchema.parse(connected)).toEqual(connected);
  });

  it('accepts a connection that holds the calendar alone: Gmail not connected', () => {
    const calendarOnly = { ...connected, gmail: false };
    expect(googleStatusResponseSchema.parse(calendarOnly)).toEqual(calendarOnly);
  });

  it('accepts an expired connection, with its date, and no connection at all', () => {
    const expired = { ...connected, state: 'expired', calendar: false, gmail: false };
    expect(googleStatusResponseSchema.parse(expired)).toEqual(expired);
    const none = { state: 'disconnected', calendar: false, gmail: false, mailAlerts: false };
    expect(googleStatusResponseSchema.parse(none)).toEqual(none);
  });

  it.each([
    ['an unknown state', { ...connected, state: 'revoked' }],
    ['a connection without its date', { ...connected, connectedAt: undefined }],
    ['a date that is not ISO', { ...connected, connectedAt: 'hier' }],
    ['no Gmail flag', { ...connected, gmail: undefined }],
    ['no switch of the alerts', { ...connected, mailAlerts: undefined }],
  ])('refuses %s', (_name, body) => {
    expect(() => googleStatusResponseSchema.parse(body)).toThrow(ZodError);
  });
});
