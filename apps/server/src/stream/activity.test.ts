import { displayTextSchema, MAX_DISPLAY_TEXT_LENGTH } from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { ReplyActivity } from './activity.js';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const UNKNOWN = '00000000-0000-4000-8000-0000000000ff';

describe('ReplyActivity', () => {
  it('starts empty, with nothing running', () => {
    const activity = new ReplyActivity();
    expect(activity.entries()).toEqual([]);
    expect(activity.running).toBe(0);
  });

  it('shows a call as running, then as done under its result label, with its tool', () => {
    const activity = new ReplyActivity();
    expect(activity.start(A, 'weather', 'lève le nez vers le ciel de Villefictive')).toBe(
      'lève le nez vers le ciel de Villefictive',
    );
    expect(activity.entries()).toEqual([
      { tool: 'weather', label: 'lève le nez vers le ciel de Villefictive', state: 'running' },
    ]);
    expect(activity.running).toBe(1);

    expect(activity.finish(A, 'a levé le nez vers le ciel de Villefictive', 'done')).toBe(
      'a levé le nez vers le ciel de Villefictive',
    );
    expect(activity.entries()).toEqual([
      { tool: 'weather', label: 'a levé le nez vers le ciel de Villefictive', state: 'done' },
    ]);
    expect(activity.running).toBe(0);
  });

  it('shows a call whose service broke down as failed, under its failure label', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'weather', 'lève le nez vers le ciel de Villefictive');
    expect(
      activity.finish(A, "n'a pas pu lever le nez vers le ciel de Villefictive", 'failed'),
    ).toBe("n'a pas pu lever le nez vers le ciel de Villefictive");
    expect(activity.entries()).toEqual([
      {
        tool: 'weather',
        label: "n'a pas pu lever le nez vers le ciel de Villefictive",
        state: 'failed',
      },
    ]);
    expect(activity.running).toBe(0);
  });

  it('never cancels a failed call, nor lets a late result change it', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'weather', 'regarde');
    activity.finish(A, "n'a pas pu regarder", 'failed');
    activity.cancelRunning();
    expect(activity.finish(A, 'a regardé', 'done')).toBeUndefined();
    expect(activity.entries()).toEqual([
      { tool: 'weather', label: "n'a pas pu regarder", state: 'failed' },
    ]);
  });

  it('keeps the calls in the order they started, whatever the order of their results', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'weather', 'regarde la météo à Villefictive');
    activity.start(B, 'datetime', "regarde la date et l'heure");
    expect(activity.running).toBe(2);
    activity.finish(B, "a regardé la date et l'heure", 'done');
    expect(activity.running).toBe(1);
    expect(activity.entries()).toEqual([
      { tool: 'weather', label: 'regarde la météo à Villefictive', state: 'running' },
      { tool: 'datetime', label: "a regardé la date et l'heure", state: 'done' },
    ]);
  });

  it('ignores a result without a start, and a second start or result of the same call', () => {
    const activity = new ReplyActivity();
    expect(activity.finish(UNKNOWN, 'a regardé', 'done')).toBeUndefined();
    activity.start(A, 'weather', 'regarde');
    expect(activity.start(A, 'datetime', 'regarde encore')).toBeUndefined();
    expect(activity.running).toBe(1);
    activity.finish(A, 'a regardé', 'done');
    expect(activity.finish(A, 'a regardé encore', 'done')).toBeUndefined();
    expect(activity.entries()).toEqual([{ tool: 'weather', label: 'a regardé', state: 'done' }]);
    expect(activity.running).toBe(0);
  });

  it('never starts again a call that is already done', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'weather', 'regarde');
    activity.finish(A, 'a regardé', 'done');
    expect(activity.start(A, 'weather', 'regarde encore')).toBeUndefined();
    expect(activity.running).toBe(0);
    expect(activity.entries()).toEqual([{ tool: 'weather', label: 'a regardé', state: 'done' }]);
  });

  it('cancels the calls still running, and keeps those done', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'weather', 'regarde la météo à Villefictive');
    activity.finish(A, 'a regardé la météo à Villefictive', 'done');
    activity.cancelRunning();
    expect(activity.entries()).toEqual([
      { tool: 'weather', label: 'a regardé la météo à Villefictive', state: 'done' },
    ]);
    activity.start(B, 'datetime', "regarde la date et l'heure");
    activity.cancelRunning();
    expect(activity.entries()).toEqual([
      { tool: 'weather', label: 'a regardé la météo à Villefictive', state: 'done' },
      { tool: 'datetime', label: "regarde la date et l'heure", state: 'cancelled' },
    ]);
    expect(activity.running).toBe(0);
    // A cancelled call stays cancelled, even if its result comes late.
    expect(activity.finish(B, "a regardé la date et l'heure", 'done')).toBeUndefined();
    expect(activity.entries()[1]?.state).toBe('cancelled');
  });

  it('gives a copy of the entries: changing it changes nothing', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'weather', 'regarde');
    const entries = activity.entries() as { label: string; state: string }[];
    entries.push({ label: 'x', state: 'done' });
    if (entries[0] !== undefined) entries[0].state = 'done';
    expect(activity.entries()).toEqual([{ tool: 'weather', label: 'regarde', state: 'running' }]);
  });

  describe('labels', () => {
    it('trims them', () => {
      const activity = new ReplyActivity();
      expect(activity.start(A, 'weather', '  regarde \n')).toBe('regarde');
      expect(activity.finish(A, '\ta regardé ', 'done')).toBe('a regardé');
    });

    it('replaces a blank label with a generic one', () => {
      const activity = new ReplyActivity();
      expect(activity.start(A, 'weather', ' \n ')).toBe('utilise un outil');
      expect(activity.finish(A, '', 'done')).toBe('a utilisé un outil');
    });

    it('replaces a blank failure label with a generic one', () => {
      const activity = new ReplyActivity();
      activity.start(A, 'weather', 'regarde');
      expect(activity.finish(A, ' ', 'failed')).toBe("n'a pas pu utiliser un outil");
    });

    it('shortens a label over the limit with an ellipsis, counting characters, not UTF-16 units', () => {
      const activity = new ReplyActivity();
      const long = '😀'.repeat(MAX_DISPLAY_TEXT_LENGTH + 50);
      const label = activity.start(A, 'weather', long);
      expect(Array.from(label ?? '')).toHaveLength(MAX_DISPLAY_TEXT_LENGTH);
      expect(label).toBe(`${'😀'.repeat(MAX_DISPLAY_TEXT_LENGTH - 1)}…`);
      expect(displayTextSchema.parse(label)).toBe(label);
    });

    it('never splits a flag when it shortens a label', () => {
      const activity = new ReplyActivity();
      const flag = '\u{1F1EB}\u{1F1F7}';
      const label = activity.start(A, 'weather', flag.repeat(MAX_DISPLAY_TEXT_LENGTH));
      // The limit falls in the middle of a flag: it is left out whole.
      expect(label).toBe(`${flag.repeat((MAX_DISPLAY_TEXT_LENGTH - 2) / 2)}…`);
    });

    it('keeps a label of exactly the limit as is', () => {
      const activity = new ReplyActivity();
      const label = 'a'.repeat(MAX_DISPLAY_TEXT_LENGTH);
      expect(activity.start(A, 'weather', label)).toBe(label);
    });

    it('never ends a shortened label on blanks before the ellipsis', () => {
      const activity = new ReplyActivity();
      const label = activity.start(
        A,
        'weather',
        `${'a'.repeat(MAX_DISPLAY_TEXT_LENGTH - 3)}     b`,
      );
      expect(label).toBe(`${'a'.repeat(MAX_DISPLAY_TEXT_LENGTH - 3)}…`);
      expect(displayTextSchema.parse(label)).toBe(label);
    });
  });
});
