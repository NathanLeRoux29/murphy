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

  it('shows a call as running, then as done under its result label', () => {
    const activity = new ReplyActivity();
    expect(activity.start(A, 'regarde la météo à Villefictive')).toBe(
      'regarde la météo à Villefictive',
    );
    expect(activity.entries()).toEqual([
      { label: 'regarde la météo à Villefictive', state: 'running' },
    ]);
    expect(activity.running).toBe(1);

    expect(activity.finish(A, 'a regardé la météo à Villefictive')).toBe(
      'a regardé la météo à Villefictive',
    );
    expect(activity.entries()).toEqual([
      { label: 'a regardé la météo à Villefictive', state: 'done' },
    ]);
    expect(activity.running).toBe(0);
  });

  it('keeps the calls in the order they started, whatever the order of their results', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'regarde la météo à Villefictive');
    activity.start(B, "regarde la date et l'heure");
    expect(activity.running).toBe(2);
    activity.finish(B, "a regardé la date et l'heure");
    expect(activity.running).toBe(1);
    expect(activity.entries()).toEqual([
      { label: 'regarde la météo à Villefictive', state: 'running' },
      { label: "a regardé la date et l'heure", state: 'done' },
    ]);
  });

  it('ignores a result without a start, and a second start or result of the same call', () => {
    const activity = new ReplyActivity();
    expect(activity.finish(UNKNOWN, 'a regardé')).toBeUndefined();
    activity.start(A, 'regarde');
    expect(activity.start(A, 'regarde encore')).toBeUndefined();
    expect(activity.running).toBe(1);
    activity.finish(A, 'a regardé');
    expect(activity.finish(A, 'a regardé encore')).toBeUndefined();
    expect(activity.entries()).toEqual([{ label: 'a regardé', state: 'done' }]);
    expect(activity.running).toBe(0);
  });

  it('never starts again a call that is already done', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'regarde');
    activity.finish(A, 'a regardé');
    expect(activity.start(A, 'regarde encore')).toBeUndefined();
    expect(activity.running).toBe(0);
    expect(activity.entries()).toEqual([{ label: 'a regardé', state: 'done' }]);
  });

  it('cancels the calls still running, and keeps those done', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'regarde la météo à Villefictive');
    activity.finish(A, 'a regardé la météo à Villefictive');
    activity.cancelRunning();
    expect(activity.entries()).toEqual([
      { label: 'a regardé la météo à Villefictive', state: 'done' },
    ]);
    activity.start(B, "regarde la date et l'heure");
    activity.cancelRunning();
    expect(activity.entries()).toEqual([
      { label: 'a regardé la météo à Villefictive', state: 'done' },
      { label: "regarde la date et l'heure", state: 'cancelled' },
    ]);
    expect(activity.running).toBe(0);
    // A cancelled call stays cancelled, even if its result comes late.
    expect(activity.finish(B, "a regardé la date et l'heure")).toBeUndefined();
    expect(activity.entries()[1]?.state).toBe('cancelled');
  });

  it('gives a copy of the entries: changing it changes nothing', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'regarde');
    const entries = activity.entries() as { label: string; state: string }[];
    entries.push({ label: 'x', state: 'done' });
    if (entries[0] !== undefined) entries[0].state = 'done';
    expect(activity.entries()).toEqual([{ label: 'regarde', state: 'running' }]);
  });

  describe('labels', () => {
    it('trims them', () => {
      const activity = new ReplyActivity();
      expect(activity.start(A, '  regarde \n')).toBe('regarde');
      expect(activity.finish(A, '\ta regardé ')).toBe('a regardé');
    });

    it('replaces a blank label with a generic one', () => {
      const activity = new ReplyActivity();
      expect(activity.start(A, ' \n ')).toBe('utilise un outil');
      expect(activity.finish(A, '')).toBe('a utilisé un outil');
    });

    it('shortens a label over the limit with an ellipsis, counting characters, not UTF-16 units', () => {
      const activity = new ReplyActivity();
      const long = '😀'.repeat(MAX_DISPLAY_TEXT_LENGTH + 50);
      const label = activity.start(A, long);
      expect(Array.from(label ?? '')).toHaveLength(MAX_DISPLAY_TEXT_LENGTH);
      expect(label).toBe(`${'😀'.repeat(MAX_DISPLAY_TEXT_LENGTH - 1)}…`);
      expect(displayTextSchema.parse(label)).toBe(label);
    });

    it('keeps a label of exactly the limit as is', () => {
      const activity = new ReplyActivity();
      const label = 'a'.repeat(MAX_DISPLAY_TEXT_LENGTH);
      expect(activity.start(A, label)).toBe(label);
    });

    it('never ends a shortened label on blanks before the ellipsis', () => {
      const activity = new ReplyActivity();
      const label = activity.start(A, `${'a'.repeat(MAX_DISPLAY_TEXT_LENGTH - 3)}     b`);
      expect(label).toBe(`${'a'.repeat(MAX_DISPLAY_TEXT_LENGTH - 3)}…`);
      expect(displayTextSchema.parse(label)).toBe(label);
    });
  });

  describe('actions', () => {
    const CARD = { title: 'Noter', detail: 'Noter le rendez-vous' };

    function action(state: string, id = A) {
      return { kind: 'action', actionId: id, ...CARD, state };
    }

    it('shows a proposed action as pending, among the bubbles, then as decided', () => {
      const activity = new ReplyActivity();
      activity.start(B, 'regarde');
      activity.finish(B, 'a regardé');
      expect(activity.propose(A, CARD.title, CARD.detail)).toEqual(CARD);
      expect(activity.entries()).toEqual([
        { label: 'a regardé', state: 'done' },
        action('pending'),
      ]);
      expect(activity.pendingActions()).toEqual([A]);

      expect(activity.decide(A, true)).toBe(true);
      expect(activity.entries()[1]).toEqual(action('approved'));
      expect(activity.pendingActions()).toEqual([]);
    });

    it('marks a refused action as refused', () => {
      const activity = new ReplyActivity();
      activity.propose(A, CARD.title, CARD.detail);
      expect(activity.decide(A, false)).toBe(true);
      expect(activity.entries()).toEqual([action('refused')]);
    });

    it('counts a pending action as running: the reply waits for the owner', () => {
      const activity = new ReplyActivity();
      activity.propose(A, CARD.title, CARD.detail);
      expect(activity.running).toBe(1);
      activity.decide(A, true);
      expect(activity.running).toBe(0);
    });

    it('ignores a second proposal of an action, and a decision without a pending action', () => {
      const activity = new ReplyActivity();
      expect(activity.decide(UNKNOWN, true)).toBe(false);
      activity.propose(A, CARD.title, CARD.detail);
      expect(activity.propose(A, 'Autre', 'Autre chose')).toBeUndefined();
      activity.decide(A, false);
      expect(activity.decide(A, true)).toBe(false);
      expect(activity.entries()).toEqual([action('refused')]);
    });

    it('cancels the actions still pending with the calls still running, and keeps those decided', () => {
      const activity = new ReplyActivity();
      activity.propose(A, CARD.title, CARD.detail);
      activity.decide(A, true);
      activity.start(UNKNOWN, 'note');
      activity.propose(B, CARD.title, CARD.detail);
      activity.cancelRunning();
      expect(activity.entries()).toEqual([
        action('approved'),
        { label: 'note', state: 'cancelled' },
        action('cancelled', B),
      ]);
      expect(activity.running).toBe(0);
      expect(activity.pendingActions()).toEqual([]);
      expect(activity.decide(B, true)).toBe(false);
    });

    it('trims the title and the detail, and replaces a blank one', () => {
      const activity = new ReplyActivity();
      expect(activity.propose(A, ' Noter ', '\t ')).toEqual({
        title: 'Noter',
        detail: 'Murphy propose une action.',
      });
      expect(activity.propose(B, '', 'Noter le rendez-vous')).toEqual({
        title: 'Action proposée',
        detail: 'Noter le rendez-vous',
      });
    });

    it('shortens a title or a detail over the limit', () => {
      const activity = new ReplyActivity();
      const long = 'a'.repeat(MAX_DISPLAY_TEXT_LENGTH + 1);
      const shown = activity.propose(A, long, long);
      expect(displayTextSchema.parse(shown?.title)).toBe(shown?.title);
      expect(displayTextSchema.parse(shown?.detail)).toBe(shown?.detail);
    });
  });
});
