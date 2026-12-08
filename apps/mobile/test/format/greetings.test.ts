import type { GreetingPeriod } from '@murphy/shared';

import {
  INTRO_GREETING,
  MOMENT_GREETINGS,
  WEEKEND_GREETINGS,
  DEFAULT_GREETING_QUESTION,
  localDateOf,
  momentOf,
  personalizedOf,
  pickGreeting,
  type Greeting,
  type Moment,
} from '../../src/format/greetings';
import type { CachedGreetings } from '../../src/greetings/cache';

/** A Saturday (2026-12-12) or a Sunday (2026-12-13), at `hour` local time. */
function weekendAt(day: 'saturday' | 'sunday', hour: number): Date {
  return new Date(2026, 11, day === 'saturday' ? 12 : 13, hour, 0);
}

/** A Wednesday (2026-12-09), at `hour` local time. */
function weekdayAt(hour: number): Date {
  return new Date(2026, 11, 9, hour, 0);
}

/**
 * The pool `pickGreeting` should draw from at `now`: the moment's list, plus the weekend's —
 * except at night, where the weekend brings no phrases of its own.
 */
function poolOf(now: Date): readonly Greeting[] {
  const moment = momentOf(now);
  const momentList = MOMENT_GREETINGS[moment];
  const weekend = (now.getDay() === 0 || now.getDay() === 6) && moment !== 'night';
  return weekend ? [...momentList, ...WEEKEND_GREETINGS] : momentList;
}

describe('moments de la journée', () => {
  it.each([
    [4, 59, 'night'],
    [5, 0, 'morning'],
    [10, 59, 'morning'],
    [11, 0, 'noon'],
    [13, 59, 'noon'],
    [14, 0, 'afternoon'],
    [17, 59, 'afternoon'],
    [18, 0, 'evening'],
    [22, 59, 'evening'],
    [23, 0, 'night'],
    [0, 0, 'night'],
    [3, 30, 'night'],
  ] as const)('%dh%dm est le moment « %s »', (hour, minute, moment) => {
    expect(momentOf(new Date(2026, 11, 9, hour, minute))).toBe(moment);
  });
});

describe('les listes de phrases', () => {
  const MOMENTS = Object.keys(MOMENT_GREETINGS) as Moment[];

  it('couvre les cinq moments de la journée', () => {
    expect(MOMENTS).toEqual(['morning', 'noon', 'afternoon', 'evening', 'night']);
  });

  it.each(MOMENTS)('donne au moins 4 phrases au moment « %s »', (moment) => {
    expect(MOMENT_GREETINGS[moment].length).toBeGreaterThanOrEqual(4);
  });

  it('donne au moins 4 phrases au week-end', () => {
    expect(WEEKEND_GREETINGS.length).toBeGreaterThanOrEqual(4);
  });

  const POOLS: readonly (readonly Greeting[])[] = [
    ...MOMENTS.map((m) => MOMENT_GREETINGS[m]),
    WEEKEND_GREETINGS,
  ];

  it.each(POOLS.map((pool) => [pool]))(
    'n’offre que des titres de 45 caractères au plus, sans doublon',
    (list) => {
      const titles = list.map((greeting) => greeting.title);
      expect(new Set(titles).size).toBe(titles.length);
      for (const title of titles) expect(title.length).toBeLessThanOrEqual(45);
    },
  );

  it('ne propose que des questions non vides', () => {
    const all = [...Object.values(MOMENT_GREETINGS).flat(), ...WEEKEND_GREETINGS, INTRO_GREETING];
    for (const greeting of all) expect(greeting.question.length).toBeGreaterThan(0);
  });

  it('garde la présentation d’origine pour la première ouverture', () => {
    expect(INTRO_GREETING).toEqual({
      title: 'Salut, moi c’est Murphy.',
      question: 'De quoi veux-tu parler ?',
    });
  });
});

describe('tirage de la phrase', () => {
  it('tire dans la liste du moment, en semaine', () => {
    const now = weekdayAt(9);
    const pool = poolOf(now);
    expect(pickGreeting({ now, random: () => 0 })).toBe(pool[0]);
    expect(pickGreeting({ now, random: () => 0.999999 })).toBe(pool[pool.length - 1]);
    // Toutes les phrases enregistrées gardent la seconde ligne par défaut pour l'instant.
    expect(pool.every((greeting) => greeting.question === DEFAULT_GREETING_QUESTION)).toBe(true);
  });

  it('reste dans la liste quand le hasard donne 1', () => {
    const now = weekdayAt(9);
    const pool = poolOf(now);
    expect(pickGreeting({ now, random: () => 1 })).toBe(pool[pool.length - 1]);
  });

  it('mêle les phrases du week-end à celles du moment, le samedi comme le dimanche', () => {
    for (const day of ['saturday', 'sunday'] as const) {
      const now = weekendAt(day, 9);
      const pool = poolOf(now);
      expect(pool.length).toBe(MOMENT_GREETINGS.morning.length + WEEKEND_GREETINGS.length);
      // La partie week-end de la liste mêlée est atteignable par le tirage.
      const weekendIndex = pool.length - WEEKEND_GREETINGS.length;
      const drawn = pickGreeting({ now, random: () => weekendIndex / pool.length });
      expect(WEEKEND_GREETINGS).toContain(drawn);
      expect(MOMENT_GREETINGS.morning).not.toContain(drawn);
    }
  });

  it('ne mêle pas le week-end en semaine : vendredi soir reste du soir', () => {
    const fridayEvening = new Date(2026, 11, 11, 18, 0);
    const drawn = pickGreeting({ now: fridayEvening, random: () => 0 });
    expect(MOMENT_GREETINGS.evening).toContain(drawn);
    expect(WEEKEND_GREETINGS).not.toContain(drawn);
  });

  it('ne mêle pas le week-end la nuit : pas d’idée de sortie à 2 h du matin', () => {
    for (const day of ['saturday', 'sunday'] as const) {
      for (const hour of [2, 23] as const) {
        const now = weekendAt(day, hour);
        // Un tirage au bout de la liste : avec le week-end mêlé, il tomberait sur ses phrases.
        const drawn = pickGreeting({ now, random: () => 0.999999 });
        expect(MOMENT_GREETINGS.night).toContain(drawn);
        expect(WEEKEND_GREETINGS).not.toContain(drawn);
      }
    }
  });

  it('mêle les phrases personnalisées aux préenregistrées du moment, et les rend deux fois plus probables', () => {
    const personalized: Greeting[] = [
      { title: 'Salut Sam ! Prêt pour la muscu de ce soir ?', question: 'On y va ?' },
    ];
    const now = weekdayAt(9);
    const pool = poolOf(now);
    // Chaque personnalisée entre deux fois : la liste porte 4 préenregistrées + 2 fois la sienne.
    const expectedPool = [...pool, personalized[0], personalized[0]];
    expect(expectedPool).toHaveLength(6);
    // Une préenregistrée reste atteignable (début de la liste)…
    expect(pickGreeting({ now, random: () => 0, personalized })).toBe(pool[0]);
    // … comme une personnalisée (fin de la liste), deux fois plus probable qu'une préenregistrée.
    expect(pickGreeting({ now, random: () => 0.999999, personalized })).toBe(personalized[0]);
    // Le tirage reste borné par la liste mêlée, pas par celle du moment seul.
    expect(expectedPool).toContain(pickGreeting({ now, random: () => 0.9, personalized }));
    // Le poids ×2 se voit au milieu de la liste : au-delà des 4 préenregistrées (4/6, 5/6), le
    // tirage tombe sur la personnalisée. Entrée une seule fois, ces hasards donneraient les
    // dernières préenregistrées (la liste n'aurait que 5 places).
    expect(pickGreeting({ now, random: () => 4 / 6, personalized })).toBe(personalized[0]);
    expect(pickGreeting({ now, random: () => 5 / 6, personalized })).toBe(personalized[0]);
    expect(pool[3]).not.toBe(personalized[0]);
  });

  it('mêle les phrases personnalisées à celles du week-end, comme au reste', () => {
    const personalized: Greeting[] = [
      { title: 'Alors, Lisbonne, ça se précise ?', question: 'On regarde les vols ?' },
    ];
    const now = weekendAt('saturday', 9);
    // Le début de la liste mêlée garde les préenregistrées, week-end compris.
    expect(pickGreeting({ now, random: () => 0, personalized })).toBe(poolOf(now)[0]);
    // La fin porte les personnalisées, entrées deux fois.
    expect(pickGreeting({ now, random: () => 0.999999, personalized })).toBe(personalized[0]);
  });

  it('garde le tirage de la nuit quand une phrase personnalisée existe : la mascotte reste en dodo', () => {
    const personalized: Greeting[] = [
      { title: 'Encore debout ? Une dernière chose ?', question: 'On y regarde ?' },
    ];
    const now = weekendAt('saturday', 2);
    // La nuit, la liste du moment seul compte : le week-end n'y entre pas, la personnalisée oui.
    expect(pickGreeting({ now, random: () => 0.999999, personalized })).toBe(personalized[0]);
    expect(MOMENT_GREETINGS.night).toContain(pickGreeting({ now, random: () => 0, personalized }));
  });

  it('par défaut, tire au hasard avec Math.random', () => {
    const now = weekdayAt(9);
    const pool = poolOf(now);
    const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.25);
    try {
      expect(pickGreeting({ now })).toBe(pool[Math.floor(0.25 * pool.length)]);
    } finally {
      randomSpy.mockRestore();
    }
  });
});

describe('phrases personnalisées du cache', () => {
  /** A greeting of the server, prepared for `period`. */
  function shared(period: GreetingPeriod, title: string, subtitle = 'De quoi veux-tu parler ?') {
    return { period, title, subtitle };
  }

  it('rend les phrases d’aujourd’hui du moment actuel, en phrases de l’appli', () => {
    const now = new Date(2026, 11, 8, 9, 30); // mardi matin
    const cached: CachedGreetings = {
      date: '2026-12-08',
      greetings: [
        shared('morning', 'Salut Sam ! Prêt pour la muscu de ce soir ?', 'On y va ?'),
        shared('evening', 'Bonsoir ! Quelle journée ?'),
      ],
    };

    expect(personalizedOf(cached, now)).toEqual([
      { title: 'Salut Sam ! Prêt pour la muscu de ce soir ?', question: 'On y va ?' },
    ]);
  });

  it('compte le midi de l’appli comme le « midday » du serveur', () => {
    const now = new Date(2026, 11, 8, 12, 30);
    const cached: CachedGreetings = {
      date: '2026-12-08',
      greetings: [shared('midday', 'Midi ! Une question à emporter ?')],
    };

    expect(personalizedOf(cached, now)).toEqual([
      { title: 'Midi ! Une question à emporter ?', question: 'De quoi veux-tu parler ?' },
    ]);
  });

  it('ignore le cache d’hier', () => {
    const now = new Date(2026, 11, 8, 9, 30);
    const cached: CachedGreetings = {
      date: '2026-12-07',
      greetings: [shared('morning', 'Salut Sam !')],
    };

    expect(personalizedOf(cached, now)).toEqual([]);
  });

  it('ignore les phrases d’un autre moment, même aujourd’hui', () => {
    const now = new Date(2026, 11, 8, 14, 0); // après-midi
    const cached: CachedGreetings = {
      date: '2026-12-08',
      greetings: [shared('morning', 'Salut Sam !'), shared('evening', 'Bonsoir !')],
    };

    expect(personalizedOf(cached, now)).toEqual([]);
  });

  it('rend une liste vide sans cache', () => {
    expect(personalizedOf(null, weekdayAt(9))).toEqual([]);
  });

  it('rend une liste vide quand le cache ne garde aucune phrase', () => {
    const cached: CachedGreetings = { date: '2026-12-08', greetings: [] };

    expect(personalizedOf(cached, weekdayAt(9))).toEqual([]);
  });

  describe('date locale du téléphone', () => {
    it('donne le jour local en AAAA-MM-JJ, ce que le serveur demande', () => {
      expect(localDateOf(new Date(2026, 11, 8, 9, 30))).toBe('2026-12-08');
      // Avant minuit, le jour reste celui du même mois ; le 1er du mois aussi.
      expect(localDateOf(new Date(2026, 11, 8, 23, 59))).toBe('2026-12-08');
      expect(localDateOf(new Date(2026, 0, 1, 0, 0))).toBe('2026-01-01');
    });

    it('ignore les phrases d’un cache daté d’un autre jour que le tirage', () => {
      const now = new Date(2026, 11, 8, 9, 30);
      const cached: CachedGreetings = {
        date: '2026-12-07',
        greetings: [shared('morning', 'Salut Sam ! Prêt pour la muscu de ce soir ?', 'On y va ?')],
      };

      // Le filtre compare la date du cache à la date locale du tirage : hier, ce n'est pas
      // aujourd'hui, les phrases du cache ne sont pas tirées.
      expect(personalizedOf(cached, now)).toEqual([]);
      expect(personalizedOf({ ...cached, date: localDateOf(now) }, now)).not.toEqual([]);
    });
  });
});
