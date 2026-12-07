import {
  INTRO_GREETING,
  MOMENT_GREETINGS,
  WEEKEND_GREETINGS,
  DEFAULT_GREETING_QUESTION,
  momentOf,
  pickGreeting,
  type Greeting,
  type Moment,
} from '../../src/format/greetings';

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

  it('tire parmi les phrases personnalisées seules quand il y en a', () => {
    const personalized: Greeting[] = [
      { title: 'Salut Sam ! Prêt pour la muscu de ce soir ?', question: 'On y va ?' },
      { title: 'Alors, Lisbonne, ça se précise ?', question: 'On regarde les vols ?' },
    ];
    expect(pickGreeting({ now: weekdayAt(9), random: () => 0, personalized })).toBe(
      personalized[0],
    );
    expect(personalized[1]).toBe(
      pickGreeting({ now: weekendAt('saturday', 22), random: () => 0.5, personalized }),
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
