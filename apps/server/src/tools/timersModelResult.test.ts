import { describe, expect, it } from 'vitest';

import { timersModelResultSchema } from './timersModelResult.js';

const TIMER_ID = '00000000-0000-4000-8000-000000000001';

/** A timer as the model reads it: its label under an untrusted key, `null` when it has none. */
function timer(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: TIMER_ID,
    untrustedLabel: 'Pâtes',
    endsAt: '2026-12-14T08:12:00.000Z',
    status: 'running',
    ...overrides,
  };
}

describe('timersModelResultSchema', () => {
  it('reads the result of a listing, empty or not', () => {
    const result = { action: 'listed', timers: [timer()] };
    expect(timersModelResultSchema.parse(result)).toEqual(result);
    expect(timersModelResultSchema.parse({ action: 'listed', timers: [] })).toEqual({
      action: 'listed',
      timers: [],
    });
    expect(timersModelResultSchema.safeParse({ action: 'listed' }).success).toBe(false);
  });

  it('reads the result of a launch: the timer, with the length of time it runs', () => {
    const result = {
      action: 'launched',
      timer: {
        id: TIMER_ID,
        untrustedLabel: 'Pâtes',
        endsAt: '2026-12-14T08:12:00.000Z',
        durationMs: 720_000,
      },
    };
    expect(timersModelResultSchema.parse(result)).toEqual(result);
    expect(timersModelResultSchema.safeParse({ action: 'launched', timer: timer() }).success).toBe(
      false,
    );
  });

  it('reads the result of a stop: what it still shows of the timer, its status gone', () => {
    const result = {
      action: 'cancelled',
      timer: { id: TIMER_ID, untrustedLabel: null, endsAt: '2026-12-14T08:12:00.000Z' },
    };
    expect(timersModelResultSchema.parse(result)).toEqual(result);
    // A status read in would be a key the card does not show: taken out, not refused.
    expect(
      timersModelResultSchema.parse({
        action: 'cancelled',
        timer: { ...result.timer, status: 'running' },
      }),
    ).toEqual(result);
  });

  it('refuses an unknown action, and a label beyond its 120 characters', () => {
    expect(timersModelResultSchema.safeParse({ action: 'renamed', timer: timer() }).success).toBe(
      false,
    );
    expect(
      timersModelResultSchema.safeParse({
        action: 'launched',
        timer: {
          id: TIMER_ID,
          untrustedLabel: 'x'.repeat(121),
          endsAt: '2026-12-14T08:12:00.000Z',
          durationMs: 720_000,
        },
      }).success,
    ).toBe(false);
  });

  it('round-trips through JSON, as the stream and the saved bubbles carry it', () => {
    const result = {
      action: 'launched',
      timer: {
        id: TIMER_ID,
        untrustedLabel: 'Pâtes',
        endsAt: '2026-12-14T08:12:00.000Z',
        durationMs: 720_000,
      },
    };
    expect(timersModelResultSchema.parse(JSON.parse(JSON.stringify(result)))).toEqual(result);
  });
});
