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
    expect(activity.start(A, 'web_search', 'feuillette le web pour « crêpes »')).toBe(
      'feuillette le web pour « crêpes »',
    );
    expect(activity.entries()).toEqual([
      { tool: 'web_search', label: 'feuillette le web pour « crêpes »', state: 'running' },
    ]);
    expect(activity.running).toBe(1);

    expect(activity.finish(A, 'a feuilleté le web pour « crêpes »', 'done')).toBe(
      'a feuilleté le web pour « crêpes »',
    );
    expect(activity.entries()).toEqual([
      { tool: 'web_search', label: 'a feuilleté le web pour « crêpes »', state: 'done' },
    ]);
    expect(activity.running).toBe(0);
  });

  it('keeps the line under a bubble, trimmed and cut at 80 characters, none when blank', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'notes__notes_search', 'utilise notes_search', '  query : vélo ');
    activity.start(B, 'notes__notes_search', 'utilise notes_search', 'x'.repeat(100));
    activity.start(UNKNOWN, 'notes__notes_search', 'utilise notes_search', ' ');
    activity.finish(A, 'a utilisé notes_search', 'done');
    const [first, second, third] = activity.entries();
    expect(first).toEqual({
      tool: 'notes__notes_search',
      label: 'a utilisé notes_search',
      state: 'done',
      detail: 'query : vélo',
    });
    expect(second?.detail).toBe(`${'x'.repeat(79)}…`);
    expect(third).not.toHaveProperty('detail');
  });

  it('shows a call whose service broke down as failed, under its failure label', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'web_search', 'feuillette le web pour « crêpes »');
    expect(activity.finish(A, "n'a pas pu feuilleter le web pour « crêpes »", 'failed')).toBe(
      "n'a pas pu feuilleter le web pour « crêpes »",
    );
    expect(activity.entries()).toEqual([
      {
        tool: 'web_search',
        label: "n'a pas pu feuilleter le web pour « crêpes »",
        state: 'failed',
      },
    ]);
    expect(activity.running).toBe(0);
  });

  it('never cancels a failed call, nor lets a late result change it', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'web_search', 'regarde');
    activity.finish(A, "n'a pas pu regarder", 'failed');
    activity.cancelRunning();
    expect(activity.finish(A, 'a regardé', 'done')).toBeUndefined();
    expect(activity.entries()).toEqual([
      { tool: 'web_search', label: "n'a pas pu regarder", state: 'failed' },
    ]);
  });

  it('keeps the calls in the order they started, whatever the order of their results', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'web_search', 'cherche « crêpes » sur internet');
    activity.start(B, 'datetime', "regarde la date et l'heure");
    expect(activity.running).toBe(2);
    activity.finish(B, "a regardé la date et l'heure", 'done');
    expect(activity.running).toBe(1);
    expect(activity.entries()).toEqual([
      { tool: 'web_search', label: 'cherche « crêpes » sur internet', state: 'running' },
      { tool: 'datetime', label: "a regardé la date et l'heure", state: 'done' },
    ]);
  });

  it('ignores a result without a start, and a second start or result of the same call', () => {
    const activity = new ReplyActivity();
    expect(activity.finish(UNKNOWN, 'a regardé', 'done')).toBeUndefined();
    activity.start(A, 'web_search', 'regarde');
    expect(activity.start(A, 'datetime', 'regarde encore')).toBeUndefined();
    expect(activity.running).toBe(1);
    activity.finish(A, 'a regardé', 'done');
    expect(activity.finish(A, 'a regardé encore', 'done')).toBeUndefined();
    expect(activity.entries()).toEqual([{ tool: 'web_search', label: 'a regardé', state: 'done' }]);
    expect(activity.running).toBe(0);
  });

  it('never starts again a call that is already done', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'web_search', 'regarde');
    activity.finish(A, 'a regardé', 'done');
    expect(activity.start(A, 'web_search', 'regarde encore')).toBeUndefined();
    expect(activity.running).toBe(0);
    expect(activity.entries()).toEqual([{ tool: 'web_search', label: 'a regardé', state: 'done' }]);
  });

  it('cancels the calls still running, and keeps those done', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'web_search', 'cherche « crêpes » sur internet');
    activity.finish(A, 'a cherché « crêpes » sur internet', 'done');
    activity.cancelRunning();
    expect(activity.entries()).toEqual([
      { tool: 'web_search', label: 'a cherché « crêpes » sur internet', state: 'done' },
    ]);
    activity.start(B, 'datetime', "regarde la date et l'heure");
    activity.cancelRunning();
    expect(activity.entries()).toEqual([
      { tool: 'web_search', label: 'a cherché « crêpes » sur internet', state: 'done' },
      { tool: 'datetime', label: "regarde la date et l'heure", state: 'cancelled' },
    ]);
    expect(activity.running).toBe(0);
    // A cancelled call stays cancelled, even if its result comes late.
    expect(activity.finish(B, "a regardé la date et l'heure", 'done')).toBeUndefined();
    expect(activity.entries()[1]?.state).toBe('cancelled');
  });

  it('keeps the card a tool result carries with the bubble, and a copy keeps it', () => {
    const activity = new ReplyActivity();
    const card = {
      action: 'added' as const,
      list: { id: '22222222-3333-4444-8555-666666666666', name: 'Courses' },
      items: [{ id: '33333333-4444-4555-8666-777777777777', text: 'Du lait', checked: false }],
    };
    activity.start(A, 'lists', 'ajoute des éléments à « Courses »');
    activity.finish(A, 'a ajouté des éléments à « Courses »', 'done', { list: card });
    expect(activity.entries()).toEqual([
      {
        tool: 'lists',
        label: 'a ajouté des éléments à « Courses »',
        state: 'done',
        list: card,
      },
    ]);
    // The copy stands on its own: changing it changes nothing of the reply.
    const entries = activity.entries();
    if (entries[0] !== undefined) entries[0].list = undefined;
    expect(activity.entries()[0]?.list).toEqual(card);
  });

  it('keeps the cards of the reminders and the timers with the bubble, like the lists', () => {
    const activity = new ReplyActivity();
    const reminderCard = {
      action: 'created' as const,
      reminder: {
        id: '44444444-5555-4666-8777-888888888888',
        text: 'Sortir les poubelles',
        dueAt: '2026-12-14T08:00:00.000Z',
        timeZone: 'Europe/Paris',
        repeat: { kind: 'weekly' as const, weekdays: [1] },
        seriesTime: '08:00',
      },
    };
    const timerCard = {
      action: 'launched' as const,
      timer: {
        id: '44444444-5555-4666-8777-888888888888',
        label: 'Pâtes',
        endsAt: '2026-12-14T08:12:00.000Z',
        durationMs: 720_000,
      },
    };
    activity.start(A, 'reminders', 'crée le rappel « Sortir les poubelles »');
    activity.finish(A, 'a créé le rappel « Sortir les poubelles »', 'done', {
      reminder: reminderCard,
    });
    activity.start(B, 'timers', 'lance un minuteur de 12 min');
    activity.finish(B, 'a lancé un minuteur de 12 min', 'done', { timer: timerCard });
    expect(activity.entries()).toEqual([
      {
        tool: 'reminders',
        label: 'a créé le rappel « Sortir les poubelles »',
        state: 'done',
        reminder: reminderCard,
      },
      {
        tool: 'timers',
        label: 'a lancé un minuteur de 12 min',
        state: 'done',
        timer: timerCard,
      },
    ]);
  });

  it('keeps the card of the mails with its bubble', () => {
    const activity = new ReplyActivity();
    const mailCard = {
      mails: [
        {
          id: 'm-diner',
          threadId: 't-diner',
          from: 'Claire',
          date: '2026-12-20T08:42:00.000Z',
          subject: 'Dîner samedi ?',
          unread: true,
          attachment: false,
          summary: 'Samedi 20 h chez elle.',
          url: 'https://mail.google.com/mail/?authuser=proprietaire%40exemple.test#all/t-diner',
        },
      ],
    };
    activity.start(A, 'gmail_show', 'montre le mail');
    activity.finish(A, 'a montré le mail', 'done', { mail: mailCard });
    expect(activity.entries()).toEqual([
      { tool: 'gmail_show', label: 'a montré le mail', state: 'done', mail: mailCard },
    ]);
  });

  it('keeps no card when the result brings none', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'web_search', 'cherche');
    activity.finish(A, 'a cherché', 'done');
    expect(activity.entries()[0]).not.toHaveProperty('list');
  });

  it('gives a copy of the entries: changing it changes nothing', () => {
    const activity = new ReplyActivity();
    activity.start(A, 'web_search', 'regarde');
    const entries = activity.entries() as { label: string; state: string }[];
    entries.push({ label: 'x', state: 'done' });
    if (entries[0] !== undefined) entries[0].state = 'done';
    expect(activity.entries()).toEqual([
      { tool: 'web_search', label: 'regarde', state: 'running' },
    ]);
  });

  describe('labels', () => {
    it('trims them', () => {
      const activity = new ReplyActivity();
      expect(activity.start(A, 'web_search', '  regarde \n')).toBe('regarde');
      expect(activity.finish(A, '\ta regardé ', 'done')).toBe('a regardé');
    });

    it('replaces a blank label with a generic one', () => {
      const activity = new ReplyActivity();
      expect(activity.start(A, 'web_search', ' \n ')).toBe('utilise un outil');
      expect(activity.finish(A, '', 'done')).toBe('a utilisé un outil');
    });

    it('replaces a blank failure label with a generic one', () => {
      const activity = new ReplyActivity();
      activity.start(A, 'web_search', 'regarde');
      expect(activity.finish(A, ' ', 'failed')).toBe("n'a pas pu utiliser un outil");
    });

    it('shortens a label over the limit with an ellipsis, counting characters, not UTF-16 units', () => {
      const activity = new ReplyActivity();
      const long = '😀'.repeat(MAX_DISPLAY_TEXT_LENGTH + 50);
      const label = activity.start(A, 'web_search', long);
      expect(Array.from(label ?? '')).toHaveLength(MAX_DISPLAY_TEXT_LENGTH);
      expect(label).toBe(`${'😀'.repeat(MAX_DISPLAY_TEXT_LENGTH - 1)}…`);
      expect(displayTextSchema.parse(label)).toBe(label);
    });

    it('never splits a flag when it shortens a label', () => {
      const activity = new ReplyActivity();
      const flag = '\u{1F1EB}\u{1F1F7}';
      const label = activity.start(A, 'web_search', flag.repeat(MAX_DISPLAY_TEXT_LENGTH));
      // The limit falls in the middle of a flag: it is left out whole.
      expect(label).toBe(`${flag.repeat((MAX_DISPLAY_TEXT_LENGTH - 2) / 2)}…`);
    });

    it('keeps a label of exactly the limit as is', () => {
      const activity = new ReplyActivity();
      const label = 'a'.repeat(MAX_DISPLAY_TEXT_LENGTH);
      expect(activity.start(A, 'web_search', label)).toBe(label);
    });

    it('never ends a shortened label on blanks before the ellipsis', () => {
      const activity = new ReplyActivity();
      const label = activity.start(
        A,
        'web_search',
        `${'a'.repeat(MAX_DISPLAY_TEXT_LENGTH - 3)}     b`,
      );
      expect(label).toBe(`${'a'.repeat(MAX_DISPLAY_TEXT_LENGTH - 3)}…`);
      expect(displayTextSchema.parse(label)).toBe(label);
    });
  });
});
