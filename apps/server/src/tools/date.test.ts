import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { toolContext } from '../../test/toolContext.js';
import { createDateTimeTool, localDateTime, serverTimeZone } from './date.js';
import { createToolRegistry, toSdkTools } from './registry.js';

const CONTEXT = toolContext();
/** The SDK's execute options (tool call id, messages…), unused by the definitions themselves. */
const NO_OPTIONS = {} as never;

/** No network in the tools' tests: any fetch would hit this stub, and the test would fail. */
const fetchStub = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchStub);
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(fetchStub).not.toHaveBeenCalled();
  fetchStub.mockClear();
});
// A Wednesday, early in the morning in UTC.
const NOW = new Date('2026-03-04T05:06:07.000Z');

describe('createDateTimeTool', () => {
  it('is a read tool the registry accepts', () => {
    const tool = createDateTimeTool();
    expect(tool.name).toBe('datetime');
    expect(tool.kind).toBe('read');
    expect(createToolRegistry([tool]).all()).toEqual([tool]);
  });

  it("tells the model the time zone is the server's, named in the result", () => {
    expect(createDateTimeTool().description).toContain(
      "in the server's time zone (see `timeZone`)",
    );
  });

  it('tells the model the day, the time and the weekday are local, the iso form in UTC (#516)', () => {
    const { description } = createDateTimeTool();
    for (const part of ['`day`', '`time`', '`weekday`', 'UTC']) {
      expect(description).toContain(part);
    }
    // The date of the day is in the instructions: the tool reads the exact time again.
    expect(description).not.toContain('any question about today');
    expect(description).toContain('in the instructions');
    expect(description).toContain('exact time');
  });

  it('words the bubble in French, without arguments', () => {
    const tool = createDateTimeTool();
    expect(tool.labels[0]?.({})).toEqual({
      running: "jette un œil à l'horloge",
      done: "a jeté un œil à l'horloge",
      failed: "n'a pas pu jeter un œil à l'horloge",
    });
  });

  it('gives the instant, its readable French form and the time zone', async () => {
    const tool = createDateTimeTool({ now: () => NOW, timeZone: 'UTC' });
    expect(await tool.execute({}, CONTEXT)).toEqual({
      ok: true,
      value: {
        iso: '2026-03-04T05:06:07.000Z',
        local: 'mercredi 4 mars 2026 à 05:06',
        day: '2026-03-04',
        time: '05:06',
        weekday: 'mercredi',
        timeZone: 'UTC',
      },
    });
  });

  it('reads the local form in the given time zone, which can change the day', async () => {
    // Etc/GMT+10 is UTC-10 (the sign is inverted in these names): still Tuesday evening there.
    const tool = createDateTimeTool({ now: () => NOW, timeZone: 'Etc/GMT+10' });
    expect(await tool.execute({}, CONTEXT)).toEqual({
      ok: true,
      value: {
        iso: '2026-03-04T05:06:07.000Z',
        local: 'mardi 3 mars 2026 à 19:06',
        day: '2026-03-03',
        time: '19:06',
        weekday: 'mardi',
        timeZone: 'Etc/GMT+10',
      },
    });
  });

  it("uses the server's clock and time zone by default", async () => {
    const before = Date.now();
    const result = await createDateTimeTool().execute({}, CONTEXT);
    const after = Date.now();
    if (!result.ok) throw new Error('the tool should succeed');
    const value = result.value as { iso: string; local: string; timeZone: string };
    expect(value.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const instant = Date.parse(value.iso);
    expect(instant).toBeGreaterThanOrEqual(before);
    expect(instant).toBeLessThanOrEqual(after);
    expect(value.local).toMatch(/^\p{L}+ \d{1,2} \p{L}+ \d{4} à \d{2}:\d{2}$/u);
  });

  describe("the server's time zone", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    async function zoneUnderTz(tz: string): Promise<unknown> {
      // Node applies a new TZ at once, to Intl as to Date.
      vi.stubEnv('TZ', tz);
      const result = await createDateTimeTool({ now: () => NOW }).execute({}, CONTEXT);
      if (!result.ok) throw new Error('the tool should succeed');
      return (result.value as { timeZone?: unknown }).timeZone;
    }

    it('is the one of the process, even far from UTC', async () => {
      expect(await zoneUnderTz('Etc/GMT+10')).toBe('Etc/GMT+10');
    });

    it.each([
      ['an empty TZ, resolved as Etc/Unknown, which Intl refuses', ''],
      ['an unknown TZ, resolved as no zone at all', 'Zone/Inconnue'],
    ])('falls back to UTC with %s', async (_case, tz) => {
      expect(await zoneUnderTz(tz)).toBe('UTC');
    });
  });

  it('runs through the SDK tools with the empty arguments a model sends', async () => {
    const tools = toSdkTools([createDateTimeTool({ now: () => NOW, timeZone: 'UTC' })], CONTEXT);
    const result: unknown = await tools['datetime']?.execute?.({}, NO_OPTIONS);
    expect(result).toMatchObject({ ok: true, value: { iso: '2026-03-04T05:06:07.000Z' } });
  });
});

describe('localDateTime', () => {
  it('gives the day and the time of an instant in a time zone, which can change the day', () => {
    const late = new Date(Date.UTC(2026, 10, 12, 23, 30));
    expect(localDateTime(late, 'UTC')).toEqual({ day: '2026-11-12', time: '23:30' });
    expect(localDateTime(late, 'Europe/Paris')).toEqual({ day: '2026-11-13', time: '00:30' });
    expect(localDateTime(new Date(Date.UTC(2026, 0, 1, 0, 5)), 'UTC')).toEqual({
      day: '2026-01-01',
      time: '00:05',
    });
  });
});

describe('serverTimeZone', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('is the zone of the process, UTC when Intl refuses it', () => {
    vi.stubEnv('TZ', 'Europe/Paris');
    expect(serverTimeZone()).toBe('Europe/Paris');
    vi.stubEnv('TZ', 'Zone/Inconnue');
    expect(serverTimeZone()).toBe('UTC');
  });
});
