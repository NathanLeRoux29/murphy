import { describe, expect, it } from 'vitest';
import {
  GREETING_PERIODS,
  MAX_GREETING_SUBTITLE_LENGTH,
  MAX_GREETING_TITLE_LENGTH,
  greetingBatchSchema,
  greetingPeriodSchema,
  greetingSchema,
  greetingsResponseSchema,
} from './greetings';

describe('greeting schemas', () => {
  it('names the five periods of the day, in order', () => {
    expect(GREETING_PERIODS).toEqual(['morning', 'midday', 'afternoon', 'evening', 'night']);
    for (const period of GREETING_PERIODS) {
      expect(greetingPeriodSchema.safeParse(period).success).toBe(true);
    }
    expect(greetingPeriodSchema.safeParse('noon').success).toBe(false);
    expect(greetingPeriodSchema.safeParse('Morning').success).toBe(false);
  });

  it('takes a greeting of a period, with a title and a subtitle at their limits', () => {
    const greeting = { period: 'morning', title: 'Bonjour !', subtitle: 'Bien dormi ?' };
    expect(greetingSchema.parse(greeting)).toEqual(greeting);
    expect(
      greetingSchema.safeParse({
        period: 'morning',
        title: 'a'.repeat(MAX_GREETING_TITLE_LENGTH),
        subtitle: 'b'.repeat(MAX_GREETING_SUBTITLE_LENGTH),
      }).success,
    ).toBe(true);
  });

  it('refuses an empty, a too long or a non text title and subtitle', () => {
    for (const title of ['', '   ', 'a'.repeat(MAX_GREETING_TITLE_LENGTH + 1), 12, undefined]) {
      expect(
        greetingSchema.safeParse({ period: 'morning', title, subtitle: 'Bien dormi ?' }).success,
      ).toBe(false);
    }
    for (const subtitle of ['', '   ', 'b'.repeat(MAX_GREETING_SUBTITLE_LENGTH + 1), 12]) {
      expect(
        greetingSchema.safeParse({ period: 'morning', title: 'Bonjour !', subtitle }).success,
      ).toBe(false);
    }
    expect(greetingSchema.safeParse({ period: 'midday', title: 'Bon appétit !' }).success).toBe(
      false,
    );
  });

  it('refuses a title or a subtitle that a reader cannot see whole on one line', () => {
    const hidden = [
      'Sur deux\nlignes',
      'Retour\rà la ligne',
      'Contrôle \u0007 sonore',
      'Sens \u202e inversé',
      'Largeur \u200b nulle',
      'Séparateur \u2028 de ligne',
      'Braille \u2800 vide',
    ];
    for (const title of hidden) {
      expect(
        greetingSchema.safeParse({ period: 'morning', title, subtitle: 'Bien dormi ?' }).success,
      ).toBe(false);
    }
    for (const subtitle of hidden) {
      expect(
        greetingSchema.safeParse({ period: 'morning', title: 'Bonjour !', subtitle }).success,
      ).toBe(false);
    }
    // Ce que l'appli et les scripts ont besoin de garder reste pris.
    expect(
      greetingSchema.safeParse({
        period: 'morning',
        title: 'Famille \u200d soudée',
        subtitle: 'Cœur \ufe0f rouge',
      }).success,
    ).toBe(true);
  });

  it('trims the title and the subtitle', () => {
    expect(
      greetingSchema.parse({
        period: 'night',
        title: ' Encore debout ? ',
        subtitle: ' Je suis là. ',
      }),
    ).toEqual({
      period: 'night',
      title: 'Encore debout ?',
      subtitle: 'Je suis là.',
    });
  });

  it('takes a batch of exactly three greetings per period, and nothing else', () => {
    const three = (period: string) => [
      { period, title: `T1 ${period}`, subtitle: 'S1' },
      { period, title: `T2 ${period}`, subtitle: 'S2' },
      { period, title: `T3 ${period}`, subtitle: 'S3' },
    ];
    const batch = GREETING_PERIODS.flatMap((period) => three(period));
    expect(greetingBatchSchema.safeParse({ greetings: batch }).success).toBe(true);

    expect(greetingBatchSchema.safeParse({ greetings: batch.slice(0, 14) }).success).toBe(false);
    const missingNight = GREETING_PERIODS.filter((p) => p !== 'night').flatMap((p) => three(p));
    expect(greetingBatchSchema.safeParse({ greetings: missingNight }).success).toBe(false);
    // Four greetings in the morning, only two at midday.
    const uneven = [
      ...three('morning'),
      ...three('midday').slice(0, 2),
      ...GREETING_PERIODS.filter((p) => p !== 'morning' && p !== 'midday').flatMap((p) => three(p)),
    ];
    expect(greetingBatchSchema.safeParse({ greetings: uneven }).success).toBe(false);
  });

  it('takes the response of the route, an empty list included', () => {
    expect(greetingsResponseSchema.parse({ greetings: [] })).toEqual({ greetings: [] });
    const greeting = { period: 'evening', title: 'Bonsoir !', subtitle: 'Bien fatigué ?' };
    expect(greetingsResponseSchema.parse({ greetings: [greeting] })).toEqual({
      greetings: [greeting],
    });
    expect(greetingsResponseSchema.safeParse({ greetings: [greeting, 3] }).success).toBe(false);
    expect(greetingsResponseSchema.safeParse({}).success).toBe(false);
  });
});
