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

  it('réécrit les phrases de secours, toutes chaleureuses (maquette accueil v2, section 3)', () => {
    const titlesOf = (list: readonly Greeting[]): string[] =>
      list.map((greeting) => greeting.title);
    expect({
      morning: titlesOf(MOMENT_GREETINGS.morning),
      noon: titlesOf(MOMENT_GREETINGS.noon),
      afternoon: titlesOf(MOMENT_GREETINGS.afternoon),
      evening: titlesOf(MOMENT_GREETINGS.evening),
      night: titlesOf(MOMENT_GREETINGS.night),
    }).toEqual({
      morning: [
        'Bonjour ! Bien dormi ?',
        'Bonjour ! Prêt pour la journée ?',
        'Un café, et on s’y met ensemble ?',
        'Bonjour ! Une idée pour aujourd’hui ?',
      ],
      noon: [
        'Bon appétit !',
        'Une petite pause ensemble ?',
        'Salut ! Envie de souffler un peu ?',
        'Bon appétit ! Je suis là si besoin.',
      ],
      afternoon: [
        'Comment se passe ta journée ?',
        'Salut ! Besoin d’un coup de main ?',
        'Une question pour cet après-midi ?',
        'Salut ! Je suis tout à toi.',
      ],
      evening: [
        'Bonsoir ! Ta journée s’est bien passée ?',
        'Bonsoir ! Envie de te poser un peu ?',
        'Salut ! Qu’est-ce qu’on fait ce soir ?',
        'Bonsoir ! Une envie pour ce soir ?',
      ],
      night: [
        'Encore debout ? Je suis là.',
        'Une dernière chose avant de dormir ?',
        'Tu ne dors pas ? On discute un peu ?',
        'Il est tard, prends soin de toi.',
      ],
    });
    // Les phrases du week-end restent inchangées.
    expect(titlesOf(WEEKEND_GREETINGS)).toEqual([
      'C’est le week-end ! Un plan en tête ?',
      'Bon week-end ! On en profite ?',
      'Salut ! Quoi de neuf ce week-end ?',
      'Week-end ! Une idée de sortie ?',
    ]);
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

  it('tire seulement parmi les phrases personnalisées quand il y en a', () => {
    const personalized: Greeting[] = [
      { title: 'Salut Sam ! Prêt pour la muscu de ce soir ?', question: 'On y va ?' },
      { title: 'Alors, Lisbonne, ça se précise ?', question: 'On regarde les vols ?' },
    ];
    const now = weekdayAt(9);
    const preRegistered = poolOf(now);
    // Chaque part du tirage, du début à la fin, tombe sur une personnalisée : les phrases
    // préenregistrées ne servent plus qu'en secours, quand Murphy n'a rien préparé.
    for (let part = 0; part < 20; part += 1) {
      expect(personalized).toContain(pickGreeting({ now, random: () => part / 20, personalized }));
    }
    expect(pickGreeting({ now, random: () => 0, personalized })).toBe(personalized[0]);
    expect(pickGreeting({ now, random: () => 0.999999, personalized })).toBe(personalized[1]);
    expect(MOMENT_GREETINGS.morning).not.toContain(
      pickGreeting({ now, random: () => 0.5, personalized }),
    );
    expect(preRegistered).not.toContain(pickGreeting({ now, random: () => 0.5, personalized }));
  });

  it('ne mêle pas les phrases du week-end quand des phrases personnalisées existent', () => {
    const personalized: Greeting[] = [
      { title: 'Alors, Lisbonne, ça se précise ?', question: 'On regarde les vols ?' },
    ];
    const now = weekendAt('saturday', 9);
    // Le samedi, le tirage porte quand même sur les personnalisées seules.
    expect(pickGreeting({ now, random: () => 0, personalized })).toBe(personalized[0]);
    expect(WEEKEND_GREETINGS).not.toContain(pickGreeting({ now, random: () => 0.9, personalized }));
  });

  it('garde le tirage de la nuit parmi les personnalisées quand il y en a', () => {
    const personalized: Greeting[] = [
      { title: 'Encore debout ? Une dernière chose ?', question: 'On y regarde ?' },
    ];
    const now = weekendAt('saturday', 2);
    // La nuit comme le jour : des personnalisées, et rien d'autre.
    expect(pickGreeting({ now, random: () => 0, personalized })).toBe(personalized[0]);
    expect(MOMENT_GREETINGS.night).not.toContain(
      pickGreeting({ now, random: () => 0.9, personalized }),
    );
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
