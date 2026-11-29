import { groupByDate, type CalendarDayOf } from '../../src/format/groupByDate';

/**
 * The calendar day of an instant in `timeZone`, as the phone would give it there. Jest cannot
 * change the time zone of the process (`process.env.TZ` is read once): the tests give it this way.
 */
function dayIn(timeZone: string): CalendarDayOf {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  });
  return (instant) => {
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      Number(format.formatToParts(instant).find((p) => p.type === type)?.value);
    return { year: part('year'), monthIndex: part('month') - 1, day: part('day') };
  };
}

/** A conversation-like item, named after its date of last update. */
function item(updatedAt: string) {
  return { id: updatedAt, updatedAt };
}

/** The ids of each group, by title. */
function idsByGroup(groups: ReturnType<typeof groupByDate<{ id: string; updatedAt: string }>>) {
  return groups.map((group) => [group.title, group.items.map((i) => i.id)]);
}

describe('groupement des conversations par date', () => {
  it('donne une liste vide pour une liste vide', () => {
    expect(groupByDate([], new Date('2026-11-29T10:00:00Z'), dayIn('Europe/Paris'))).toEqual([]);
  });

  it('range « Aujourd’hui », « Hier » puis « Plus ancien », en gardant l’ordre de la liste', () => {
    const now = new Date('2026-11-29T15:00:00Z');
    const items = [
      item('2026-11-29T14:00:00Z'),
      item('2026-11-29T09:00:00Z'),
      item('2026-11-28T20:00:00Z'),
      item('2026-11-20T08:00:00Z'),
      item('2025-06-01T08:00:00Z'),
    ];

    expect(idsByGroup(groupByDate(items, now, dayIn('UTC')))).toEqual([
      ["Aujourd'hui", ['2026-11-29T14:00:00Z', '2026-11-29T09:00:00Z']],
      ['Hier', ['2026-11-28T20:00:00Z']],
      ['Plus ancien', ['2026-11-20T08:00:00Z', '2025-06-01T08:00:00Z']],
    ]);
  });

  it('donne une clé stable à chaque groupe et n’affiche pas les groupes vides', () => {
    const now = new Date('2026-11-29T15:00:00Z');
    const groups = groupByDate(
      [item('2026-11-29T14:00:00Z'), item('2026-11-01T08:00:00Z')],
      now,
      dayIn('UTC'),
    );

    expect(groups.map((group) => group.key)).toEqual(['today', 'older']);
  });

  it('change de jour à minuit pile, heure du téléphone', () => {
    // 10 h à Paris (UTC+1 en hiver).
    const now = new Date('2026-11-29T09:00:00Z');
    const items = [
      item('2026-11-28T23:00:00.000Z'), // 29 novembre, 0 h 00, à Paris
      item('2026-11-28T22:59:59.999Z'), // 28 novembre, 23 h 59, à Paris
      item('2026-11-27T23:00:00.000Z'), // 28 novembre, 0 h 00, à Paris
      item('2026-11-27T22:59:59.999Z'), // 27 novembre, 23 h 59, à Paris
    ];

    expect(idsByGroup(groupByDate(items, now, dayIn('Europe/Paris')))).toEqual([
      ["Aujourd'hui", ['2026-11-28T23:00:00.000Z']],
      ['Hier', ['2026-11-28T22:59:59.999Z', '2026-11-27T23:00:00.000Z']],
      ['Plus ancien', ['2026-11-27T22:59:59.999Z']],
    ]);
  });

  it('suit le fuseau horaire : le même instant est « Aujourd’hui » à Paris et « Hier » à New York', () => {
    const now = new Date('2026-11-30T09:00:00Z');
    const items = [item('2026-11-29T23:30:00Z')];

    expect(groupByDate(items, now, dayIn('Europe/Paris')).map((g) => g.key)).toEqual(['today']);
    expect(groupByDate(items, now, dayIn('America/New_York')).map((g) => g.key)).toEqual([
      'yesterday',
    ]);
    expect(groupByDate(items, now, dayIn('UTC')).map((g) => g.key)).toEqual(['yesterday']);
  });

  it('prend par défaut le jour du téléphone, en heure locale', () => {
    // Built in the time zone of the machine that runs the tests, whatever it is.
    const now = new Date(2026, 10, 29, 10, 0);
    const items = [
      item(new Date(2026, 10, 29, 0, 0).toISOString()),
      item(new Date(2026, 10, 28, 23, 59, 59, 999).toISOString()),
      item(new Date(2026, 10, 28, 0, 0).toISOString()),
      item(new Date(2026, 10, 27, 23, 59, 59, 999).toISOString()),
    ];

    expect(groupByDate(items, now).map((g) => [g.key, g.items.length])).toEqual([
      ['today', 1],
      ['yesterday', 2],
      ['older', 1],
    ]);
  });

  it('par défaut aussi, le 28 février est « Hier » le 1er mars, en heure locale', () => {
    const now = new Date(2027, 2, 1, 10, 0);
    const items = [
      item(new Date(2027, 1, 28, 12, 0).toISOString()),
      item(new Date(2027, 1, 27, 12, 0).toISOString()),
    ];

    expect(groupByDate(items, now).map((g) => [g.key, g.items.length])).toEqual([
      ['yesterday', 1],
      ['older', 1],
    ]);
  });

  it('passage à l’heure d’été (journée de 23 h) : avant-hier reste « Plus ancien »', () => {
    // Le 29 mars 2026, Paris passe de UTC+1 à UTC+2. Il est 10 h le 30 mars.
    const now = new Date('2026-03-30T08:00:00Z');
    const items = [
      item('2026-03-28T23:30:00Z'), // 29 mars, 0 h 30
      item('2026-03-28T22:30:00Z'), // 28 mars, 23 h 30 : moins de 48 h avant, mais avant-hier
    ];

    expect(idsByGroup(groupByDate(items, now, dayIn('Europe/Paris')))).toEqual([
      ['Hier', ['2026-03-28T23:30:00Z']],
      ['Plus ancien', ['2026-03-28T22:30:00Z']],
    ]);
  });

  it('passage à l’heure d’hiver (journée de 25 h) : le début d’hier reste « Hier »', () => {
    // Le 25 octobre 2026, Paris passe de UTC+2 à UTC+1. Il est 0 h 30 le 26 octobre.
    const now = new Date('2026-10-25T23:30:00Z');
    const items = [
      item('2026-10-24T22:30:00Z'), // 25 octobre, 0 h 30 : plus de 24 h avant minuit, mais hier
      item('2026-10-24T21:30:00Z'), // 24 octobre, 23 h 30
    ];

    expect(idsByGroup(groupByDate(items, now, dayIn('Europe/Paris')))).toEqual([
      ['Hier', ['2026-10-24T22:30:00Z']],
      ['Plus ancien', ['2026-10-24T21:30:00Z']],
    ]);
  });

  it('passe d’un mois et d’une année à l’autre : le 31 décembre est « Hier » le 1er janvier', () => {
    const now = new Date('2027-01-01T10:00:00Z');
    const items = [item('2026-12-31T10:00:00Z'), item('2026-12-30T10:00:00Z')];

    expect(idsByGroup(groupByDate(items, now, dayIn('Europe/Paris')))).toEqual([
      ['Hier', ['2026-12-31T10:00:00Z']],
      ['Plus ancien', ['2026-12-30T10:00:00Z']],
    ]);
  });

  it('passe de février à mars : le 28 février est « Hier » le 1er mars', () => {
    const now = new Date('2027-03-01T10:00:00Z');
    const items = [item('2027-02-28T10:00:00Z'), item('2027-02-27T10:00:00Z')];

    expect(idsByGroup(groupByDate(items, now, dayIn('Europe/Paris')))).toEqual([
      ['Hier', ['2027-02-28T10:00:00Z']],
      ['Plus ancien', ['2027-02-27T10:00:00Z']],
    ]);
  });

  it('compte le 29 février d’une année bissextile', () => {
    const now = new Date('2028-03-01T10:00:00Z');
    const items = [item('2028-02-29T10:00:00Z'), item('2028-02-28T10:00:00Z')];

    expect(idsByGroup(groupByDate(items, now, dayIn('Europe/Paris')))).toEqual([
      ['Hier', ['2028-02-29T10:00:00Z']],
      ['Plus ancien', ['2028-02-28T10:00:00Z']],
    ]);
  });

  it('range une date à venir (horloge du téléphone en retard) dans « Aujourd’hui »', () => {
    const now = new Date('2026-11-29T10:00:00Z');

    expect(
      groupByDate([item('2026-11-30T10:00:00Z')], now, dayIn('Europe/Paris')).map((g) => g.key),
    ).toEqual(['today']);
  });
});
