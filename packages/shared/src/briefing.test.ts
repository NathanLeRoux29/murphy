import { describe, expect, it } from 'vitest';
import { briefingSettingsSchema, DEFAULT_BRIEFING_SETTINGS } from './briefing';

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
