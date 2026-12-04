import {
  conversationSourceLabel,
  conversationSourceOrigin,
  conversationSourceTitle,
} from '../../src/format/conversationSources';
import type { CalendarDayOf } from '../../src/format/groupByDate';
import { conversationSource } from '../fakeServer';

/** The calendar day in UTC: the tests do not depend on the time zone of the machine. */
const utcDay: CalendarDayOf = (instant) => ({
  year: instant.getUTCFullYear(),
  monthIndex: instant.getUTCMonth(),
  day: instant.getUTCDate(),
});

const NOW = new Date('2026-12-04T12:00:00.000Z');

describe('discussion citée', () => {
  it('dit d’où elle vient : « Tes discussions · 12 nov. »', () => {
    expect(conversationSourceOrigin(conversationSource(1), NOW, utcDay)).toBe(
      'Tes discussions · 12 nov.',
    );
  });

  it('ajoute l’année d’une discussion d’une autre année', () => {
    const old = { ...conversationSource(1), date: '2025-11-12T18:30:00.000Z' };

    expect(conversationSourceOrigin(old, NOW, utcDay)).toBe('Tes discussions · 12 nov. 2025');
  });

  it('montre son titre, ou « Discussion sans titre »', () => {
    expect(conversationSourceTitle(conversationSource(1))).toBe('Recette du far breton');
    expect(conversationSourceTitle({ ...conversationSource(1), title: null })).toBe(
      'Discussion sans titre',
    );
  });

  it('se lit « Source 1 : tes discussions, 12 novembre, Recette du far breton »', () => {
    expect(conversationSourceLabel(conversationSource(1), NOW, false, utcDay)).toBe(
      'Source 1 : tes discussions, 12 novembre, Recette du far breton',
    );
    expect(
      conversationSourceLabel({ ...conversationSource(3), title: null }, NOW, false, utcDay),
    ).toBe('Source 3 : tes discussions, 12 novembre, Discussion sans titre');
  });

  it('supprimée, se lit « discussion supprimée » à la place du titre', () => {
    expect(conversationSourceLabel(conversationSource(2), NOW, true, utcDay)).toBe(
      'Source 2 : tes discussions, 12 novembre, discussion supprimée',
    );
  });
});
