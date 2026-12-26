import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import {
  googleConnectAttemptResponseSchema,
  googleConnectOutcomeSchema,
  googleConnectResponseSchema,
  googleDisconnectResponseSchema,
  googleStatusResponseSchema,
} from './google';

const connected = {
  state: 'connected',
  connectedAt: '2026-12-20T09:15:00.000Z',
  calendar: true,
  gmail: true,
  mailAlerts: false,
  appConnect: true,
  email: 'ton.adresse@exemple.fr',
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
    const none = {
      state: 'disconnected',
      calendar: false,
      gmail: false,
      mailAlerts: false,
      appConnect: false,
    };
    expect(googleStatusResponseSchema.parse(none)).toEqual(none);
  });

  it('accepts a connection whose address is unknown (made before, or not verified)', () => {
    const withoutAddress = { ...connected, email: null };
    expect(googleStatusResponseSchema.parse(withoutAddress)).toEqual(withoutAddress);
  });

  it('reads the answer of an older server: no connection from the app, no address', () => {
    const older = {
      state: 'connected',
      connectedAt: connected.connectedAt,
      calendar: true,
      gmail: true,
      mailAlerts: false,
    };
    expect(googleStatusResponseSchema.parse(older)).toEqual({
      ...older,
      appConnect: false,
      email: null,
    });
    const none = { state: 'disconnected', calendar: false, gmail: false, mailAlerts: false };
    expect(googleStatusResponseSchema.parse(none)).toEqual({ ...none, appConnect: false });
  });

  it.each([
    ['an unknown state', { ...connected, state: 'revoked' }],
    ['a connection without its date', { ...connected, connectedAt: undefined }],
    ['a date that is not ISO', { ...connected, connectedAt: 'hier' }],
    ['no Gmail flag', { ...connected, gmail: undefined }],
    ['no switch of the alerts', { ...connected, mailAlerts: undefined }],
    ['an address that is no text', { ...connected, email: 42 }],
    ['an empty address', { ...connected, email: '' }],
    ['a flag of the connection from the app that is no boolean', { ...connected, appConnect: 1 }],
  ])('refuses %s', (_name, body) => {
    expect(() => googleStatusResponseSchema.parse(body)).toThrow(ZodError);
  });
});

describe('the connection from the app', () => {
  it('starts with the id of the attempt and the address of the consent page', () => {
    const started = {
      id: 'a'.repeat(43),
      address: 'https://accounts.google.com/o/oauth2/v2/auth?x=1',
    };
    expect(googleConnectResponseSchema.parse(started)).toEqual(started);
    expect(() => googleConnectResponseSchema.parse({ ...started, id: '' })).toThrow(ZodError);
    expect(() =>
      googleConnectResponseSchema.parse({ ...started, address: 'pas une adresse' }),
    ).toThrow(ZodError);
  });

  it('knows every outcome of an attempt, the same as those of the command', () => {
    expect(googleConnectOutcomeSchema.options).toEqual([
      'pending',
      'connected',
      'connectedWithoutGmail',
      'denied',
      'noCalendarRight',
      'noRefreshToken',
      'codeRefused',
      'refusedByGoogle',
      'unavailable',
      'notStored',
      'expired',
    ]);
    expect(googleConnectAttemptResponseSchema.parse({ outcome: 'denied' })).toEqual({
      outcome: 'denied',
    });
    expect(() => googleConnectAttemptResponseSchema.parse({ outcome: 'timeout' })).toThrow(
      ZodError,
    );
  });

  it('says how the disconnection went', () => {
    for (const result of ['revoked', 'alreadyGone', 'failed', 'none'] as const) {
      expect(googleDisconnectResponseSchema.parse({ result })).toEqual({ result });
    }
    expect(() => googleDisconnectResponseSchema.parse({ result: 'ok' })).toThrow(ZodError);
  });
});
