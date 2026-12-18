import { describe, expect, it } from 'vitest';
import {
  briefingConversationResponseSchema,
  briefingSettingsSchema,
  briefingTurnRequestSchema,
  DEFAULT_BRIEFING_SETTINGS,
} from './briefing';

describe('briefingSettingsSchema', () => {
  it('accepts a switch and an hour of the day', () => {
    expect(briefingSettingsSchema.parse({ enabled: false, time: '06:45' })).toEqual({
      enabled: false,
      time: '06:45',
    });
  });

  it('rejects an hour that is not HH:MM', () => {
    for (const time of ['7:30', '24:00', '07:60', '07h30', '', 730]) {
      expect(briefingSettingsSchema.safeParse({ enabled: true, time }).success).toBe(false);
    }
  });

  it('rejects a missing or non-boolean switch', () => {
    expect(briefingSettingsSchema.safeParse({ time: '07:30' }).success).toBe(false);
    expect(briefingSettingsSchema.safeParse({ enabled: 'oui', time: '07:30' }).success).toBe(false);
  });

  it('drops unknown keys', () => {
    expect(briefingSettingsSchema.parse({ enabled: true, time: '07:30', city: 'Brest' })).toEqual({
      enabled: true,
      time: '07:30',
    });
  });
});

describe('DEFAULT_BRIEFING_SETTINGS', () => {
  it('is on, at 07:30, as decided in the design', () => {
    expect(DEFAULT_BRIEFING_SETTINGS).toEqual({ enabled: true, time: '07:30' });
    expect(briefingSettingsSchema.safeParse(DEFAULT_BRIEFING_SETTINGS).success).toBe(true);
  });
});

describe('briefingTurnRequestSchema', () => {
  it('takes the local day of the phone, YYYY-MM-DD', () => {
    expect(briefingTurnRequestSchema.parse({ date: '2026-12-18' })).toEqual({ date: '2026-12-18' });
  });

  it('rejects a day the calendar does not hold, another shape, or another key', () => {
    for (const date of ['2026-02-30', '18/12/2026', '2026-12-18T07:30:00Z', '', 20261218]) {
      expect(briefingTurnRequestSchema.safeParse({ date }).success).toBe(false);
    }
    expect(briefingTurnRequestSchema.safeParse({}).success).toBe(false);
    expect(
      briefingTurnRequestSchema.safeParse({ date: '2026-12-18', prompt: 'Dis bonjour' }).success,
    ).toBe(false);
  });
});

describe('briefingConversationResponseSchema', () => {
  it('gives the conversation of the day and whether its briefing is written', () => {
    const response = { conversationId: '00000000-0000-4000-8000-000000000001', written: false };
    expect(briefingConversationResponseSchema.parse(response)).toEqual(response);
    expect(
      briefingConversationResponseSchema.safeParse({ conversationId: 'x', written: true }).success,
    ).toBe(false);
  });
});
