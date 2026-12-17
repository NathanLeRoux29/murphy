import type { Reminder, Timer } from '@murphy/shared';

import {
  countdown,
  dayLongLabel,
  monthlyHint,
  msUntilNextDay,
  newReminderForm,
  reminderCardStatusLabel,
  reminderCardWhen,
  reminderDayLabel,
  reminderFormOf,
  reminderRepeatLabel,
  reminderSections,
  remindersTodayLabel,
  repeatOfForm,
  runningTimers,
  timerCardValue,
  todayReminderCount,
} from '../../src/format/reminders';

const PARIS = 'Europe/Paris';
/** Le jeudi 10 décembre 2026, 14 h 23 à Paris. */
const NOW = Date.parse('2026-12-10T13:23:10.000Z');

let count = 0;

function reminder(dueAt: string, overrides: Partial<Reminder> = {}): Reminder {
  count += 1;
  return {
    id: `00000000-0000-4000-8000-${count.toString(16).padStart(12, '0')}`,
    text: `Rappel ${String(count)}`,
    dueAt,
    timeZone: PARIS,
    repeat: { kind: 'none' },
    status: 'active',
    doneAt: null,
    seriesTime: '18:30',
    ...overrides,
  };
}

function timer(endsAt: string, status: Timer['status'] = 'running'): Timer {
  count += 1;
  return {
    id: `00000000-0000-4000-9000-${count.toString(16).padStart(12, '0')}`,
    label: 'Pâtes',
    endsAt,
    status,
  };
}

describe('le jour d’un rappel, comme la maquette l’écrit', () => {
  it.each([
    ['2026-12-10T17:30:00.000Z', 'aujourd’hui'],
    ['2026-12-11T07:00:00.000Z', 'demain'],
    ['2026-12-09T07:00:00.000Z', 'hier'],
    ['2026-12-14T07:00:00.000Z', 'lun. 14 déc.'],
    ['2027-01-01T09:00:00.000Z', '1ᵉʳ janv.'],
    ['2027-08-03T09:00:00.000Z', '3 août 2027'],
    ['2026-11-20T09:00:00.000Z', '20 nov.'],
  ])('%s se dit « %s »', (dueAt, expected) => {
    expect(reminderDayLabel(Date.parse(dueAt), PARIS, NOW)).toBe(expected);
  });

  it('lit le jour dans le fuseau du rappel, pas dans celui du téléphone', () => {
    // 23 h 30 à Paris, le 10 : déjà le 11 en temps universel, et à Kiritimati.
    expect(reminderDayLabel(Date.parse('2026-12-10T22:30:00.000Z'), PARIS, NOW)).toBe(
      'aujourd’hui',
    );
  });
});

describe('la répétition d’un rappel', () => {
  it.each<[Reminder['repeat'], string | null]>([
    [{ kind: 'none' }, null],
    [{ kind: 'daily' }, 'tous les jours'],
    [{ kind: 'weekly', weekdays: [1] }, 'chaque lundi'],
    [{ kind: 'weekly', weekdays: [4, 1] }, 'chaque lundi et jeudi'],
    [{ kind: 'weekly', weekdays: [0, 3, 5] }, 'chaque mercredi, vendredi et dimanche'],
    [{ kind: 'weekly', weekdays: [0, 1, 2, 3, 4, 5, 6] }, 'tous les jours'],
    [{ kind: 'monthly', monthDay: 1 }, 'chaque mois, le 1ᵉʳ'],
    [{ kind: 'monthly', monthDay: 15 }, 'chaque mois, le 15'],
  ])('%j se dit « %s »', (repeat, expected) => {
    expect(reminderRepeatLabel(repeat)).toBe(expected);
  });
});

describe('le compte à rebours d’un minuteur', () => {
  it.each([
    [522_000, '08:42'],
    [521_100, '08:42'],
    [59_000, '00:59'],
    [3_723_000, '1:02:03'],
    [0, '00:00'],
    [-5_000, '00:00'],
  ])('%i ms se lisent « %s »', (ms, expected) => {
    expect(countdown(ms)).toBe(expected);
  });
});

describe('les rappels du jour, pour le menu des outils', () => {
  it('compte les rappels actifs dont l’heure tombe aujourd’hui, passée ou non', () => {
    const reminders = [
      reminder('2026-12-10T07:00:00.000Z'),
      reminder('2026-12-10T17:30:00.000Z'),
      reminder('2026-12-10T22:30:00.000Z'),
      reminder('2026-12-11T07:00:00.000Z'),
      reminder('2026-12-10T17:00:00.000Z', { status: 'done' }),
    ];
    expect(todayReminderCount(reminders, NOW)).toBe(3);
  });

  it.each([
    [0, null],
    [1, '1 aujourd’hui'],
    [2, '2 aujourd’hui'],
  ])('%i rappels se disent %j', (total, expected) => {
    expect(remindersTodayLabel(total)).toBe(expected);
  });
});

describe('les parties de la page', () => {
  it('range les rappels à venir par date, et les passés ou faits du plus récent au plus ancien', () => {
    const later = reminder('2026-12-14T07:00:00.000Z');
    const soon = reminder('2026-12-10T17:30:00.000Z');
    const missed = reminder('2026-12-10T07:00:00.000Z');
    const done = reminder('2026-12-09T07:00:00.000Z', { status: 'done' });
    const cancelled = reminder('2026-12-09T09:00:00.000Z', { status: 'cancelled' });

    const sections = reminderSections([later, soon, missed], [cancelled, done], NOW);

    expect(sections.upcoming).toEqual([soon, later]);
    expect(sections.past).toEqual([missed, done]);
  });

  it('ne garde que les minuteurs qui tournent encore, le prochain à sonner d’abord', () => {
    const long = timer('2026-12-10T14:00:00.000Z');
    const short = timer('2026-12-10T13:30:00.000Z');
    const ended = timer('2026-12-10T13:20:00.000Z');
    const stopped = timer('2026-12-10T13:40:00.000Z', 'cancelled');

    expect(runningTimers([long, ended, stopped, short], NOW)).toEqual([short, long]);
  });
});

describe('le formulaire d’un rappel', () => {
  it('propose l’heure pleine qui suit, aujourd’hui, pour un nouveau rappel', () => {
    expect(newReminderForm(NOW, PARIS)).toEqual({
      text: '',
      day: '2026-12-10',
      time: '15:00',
      kind: 'none',
      weekdays: [4],
      monthDay: 10,
    });
  });

  it('passe au lendemain quand l’heure pleine suivante tombe après minuit', () => {
    const late = Date.parse('2026-12-10T22:40:00.000Z');
    expect(newReminderForm(late, PARIS)).toMatchObject({ day: '2026-12-11', time: '00:00' });
  });

  it('reprend le texte, le jour, l’heure et la répétition d’un rappel, lus dans son fuseau', () => {
    const weekly = reminder('2026-12-14T07:00:00.000Z', {
      text: 'Sortir les poubelles',
      repeat: { kind: 'weekly', weekdays: [1, 4] },
    });
    expect(reminderFormOf(weekly)).toEqual({
      text: 'Sortir les poubelles',
      day: '2026-12-14',
      time: '08:00',
      kind: 'weekly',
      weekdays: [1, 4],
      monthDay: 14,
    });
    expect(reminderFormOf(reminder('2026-12-14T07:00:00.000Z')).weekdays).toEqual([1]);
  });

  it('rend la répétition choisie, le jour du mois pris sur la date', () => {
    const form = newReminderForm(NOW, PARIS);
    expect(repeatOfForm({ ...form, kind: 'none' })).toEqual({ kind: 'none' });
    expect(repeatOfForm({ ...form, kind: 'daily' })).toEqual({ kind: 'daily' });
    expect(repeatOfForm({ ...form, kind: 'weekly', weekdays: [5, 1] })).toEqual({
      kind: 'weekly',
      weekdays: [1, 5],
    });
    expect(repeatOfForm({ ...form, kind: 'monthly', monthDay: 31 })).toEqual({
      kind: 'monthly',
      monthDay: 31,
    });
  });

  it('garde le jour du mois de la série, même quand l’occurrence tombe un jour plus court', () => {
    // « Chaque mois, le 31 », dont l'occurrence tombe le dimanche 28 février 2027.
    const monthly = reminder('2027-02-28T09:00:00.000Z', {
      repeat: { kind: 'monthly', monthDay: 31 },
    });
    const form = reminderFormOf(monthly);
    expect(form).toMatchObject({ day: '2027-02-28', monthDay: 31 });
    expect(repeatOfForm(form)).toEqual({ kind: 'monthly', monthDay: 31 });
  });

  it('refuse une semaine sans aucun jour', () => {
    expect(repeatOfForm({ ...newReminderForm(NOW, PARIS), kind: 'weekly', weekdays: [] })).toBe(
      null,
    );
  });
});

describe('les textes du panneau', () => {
  it('dit un jour en entier', () => {
    expect(dayLongLabel('2026-12-10')).toBe('jeudi 10 décembre 2026');
    expect(dayLongLabel('2027-01-01')).toBe('vendredi 1ᵉʳ janvier 2027');
  });

  it('dit le jour d’une répétition mensuelle, et les mois plus courts', () => {
    expect(monthlyHint(1)).toBe('Le 1ᵉʳ de chaque mois.');
    expect(monthlyHint(31)).toBe('Le 31 de chaque mois, ou le dernier jour des mois plus courts.');
  });
});

describe('les cartes des rappels et des minuteurs dans la discussion (#283)', () => {
  it('la date et l’heure de la maquette : « Lun. 14 déc. à 08:00 »', () => {
    const card = { dueAt: '2026-12-14T07:00:00.000Z', timeZone: PARIS };

    expect(reminderCardWhen(card, NOW)).toBe('Lun. 14 déc. à 08:00');
  });

  it('aujourd’hui et demain, avec une majuscule', () => {
    expect(reminderCardWhen({ dueAt: '2026-12-10T17:30:00.000Z', timeZone: PARIS }, NOW)).toBe(
      'Aujourd’hui à 18:30',
    );
    expect(reminderCardWhen({ dueAt: '2026-12-11T07:00:00.000Z', timeZone: PARIS }, NOW)).toBe(
      'Demain à 08:00',
    );
  });

  it('dit combien de temps reste avant le jour suivant, dans le fuseau du rappel (#342)', () => {
    // 14 h 23 min 10 s à Paris : minuit vient 9 h 36 min 50 s plus tard.
    expect(msUntilNextDay(NOW, PARIS)).toBe(((9 * 60 + 36) * 60 + 50) * 1000);
    // À New York, il est 8 h 23 min 10 s.
    expect(msUntilNextDay(NOW, 'America/New_York')).toBe(((15 * 60 + 36) * 60 + 50) * 1000);
    // À minuit pile, un jour entier.
    expect(msUntilNextDay(Date.parse('2026-12-10T23:00:00.000Z'), PARIS)).toBe(86_400_000);
  });

  it.each([
    // 00 h 30 le 29 mars à Paris : à 2 h il sera 3 h, minuit vient 22 h 30 plus tard.
    ['l’heure d’été', '2026-03-28T23:30:00.000Z', (22 * 60 + 30) * 60_000],
    // 00 h 30 le 25 octobre à Paris : à 3 h il sera 2 h, minuit vient 24 h 30 plus tard.
    ['l’heure d’hiver', '2026-10-24T22:30:00.000Z', (24 * 60 + 30) * 60_000],
    // 23 h 59 min 59 s la veille : la nuit du changement n’est pas encore là.
    ['la veille de l’heure d’été', '2026-03-28T22:59:59.500Z', 500],
  ])('compte juste quand le passage à %s tombe avant minuit (#371)', (_change, now, expected) => {
    expect(msUntilNextDay(Date.parse(now), PARIS)).toBe(expected);
  });

  it.each([
    ['22 h', '2026-09-06T02:00:00.000Z', 2 * 3_600_000],
    ['23 h', '2026-09-06T03:00:00.000Z', 3_600_000],
  ])(
    'un minuit sauté (Santiago passe de 23 h 59 à 1 h) : le jour change à 1 h, à %s (#371)',
    (_hour, now, expected) => {
      expect(msUntilNextDay(Date.parse(now), 'America/Santiago')).toBe(expected);
    },
  );

  it.each([
    ['active', null],
    ['done', 'Fait'],
    ['cancelled', 'Annulé'],
    ['gone', 'Ce rappel n’existe plus'],
  ] as const)('l’état d’un rappel « %s »', (status, label) => {
    expect(reminderCardStatusLabel(status)).toBe(label);
  });

  it('un minuteur en marche : son nom et ce qui reste, « Pâtes · 12:00 »', () => {
    expect(timerCardValue('Pâtes', 'running', 12 * 60_000)).toBe('Pâtes · 12:00');
    expect(timerCardValue(null, 'running', 65_000)).toBe('01:05');
  });

  it('un minuteur fini ou arrêté le dit à la place du compte à rebours', () => {
    expect(timerCardValue('Pâtes', 'done', 0)).toBe('Pâtes · terminé');
    expect(timerCardValue('Pâtes', 'cancelled', 30_000)).toBe('Pâtes · arrêté');
    expect(timerCardValue(null, 'done', 0)).toBe('Terminé');
    expect(timerCardValue(null, 'cancelled', 0)).toBe('Arrêté');
  });
});
