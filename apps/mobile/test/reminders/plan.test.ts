import type { Reminder, Timer } from '@murphy/shared';

import {
  desiredNotifications,
  planNotifications,
  reminderKey,
  scheduledKeyOf,
  timerKey,
  type DesiredNotification,
} from '../../src/reminders/plan';

/** Un rappel simple qui sonne le 7 décembre 2026 à 18:30 à Paris. */
function reminderOf(overrides: Partial<Reminder> = {}): Reminder {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    text: 'Appeler le garage',
    dueAt: '2026-12-07T17:30:00.000Z',
    timeZone: 'Europe/Paris',
    repeat: { kind: 'none' },
    status: 'active',
    doneAt: null,
    seriesTime: '18:30',
    ...overrides,
  };
}

function timerOf(overrides: Partial<Timer> = {}): Timer {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    label: 'Pâtes',
    endsAt: '2026-12-07T18:12:00.000Z',
    status: 'running',
    ...overrides,
  };
}

/** L'heure lue à Paris (ou ailleurs), pour lire les tests comme un calendrier. */
function wallTime(instant: number, timeZone: string): string {
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour12: false,
  }).format(instant);
}

describe('les notifications souhaitées', () => {
  const NOW = Date.parse('2026-12-07T10:00:00.000Z');

  it('programme un rappel simple à son dueAt futur', () => {
    const desired = desiredNotifications([reminderOf()], [], NOW);
    expect(desired.map((one) => one.key)).toEqual([
      reminderKey(
        '11111111-1111-4111-8111-111111111111',
        '2026-12-07T17:30:00.000Z',
        'Appeler le garage',
        'Rappel de 18:30',
      ),
    ]);
    expect(desired[0]?.date).toBe(Date.parse('2026-12-07T17:30:00.000Z'));
    expect(desired[0]?.channelId).toBe('rappels');
  });

  it('laisse un rappel simple déjà sonné sans notification : pas de rattrapage', () => {
    const desired = desiredNotifications(
      [reminderOf({ dueAt: '2026-12-07T09:00:00.000Z' })],
      [],
      NOW,
    );
    expect(desired).toEqual([]);
  });

  it('programme un minuteur en cours à sa fin', () => {
    const desired = desiredNotifications([], [timerOf()], NOW);
    expect(desired.map((one) => one.key)).toEqual([
      timerKey('22222222-2222-4222-8222-222222222222'),
    ]);
    expect(desired[0]?.channelId).toBe('minuteur-alarme');
  });

  it('laisse un minuteur déjà sonné ou arrêté sans notification', () => {
    expect(desiredNotifications([], [timerOf({ status: 'done' })], NOW)).toEqual([]);
    expect(desiredNotifications([], [timerOf({ status: 'cancelled' })], NOW)).toEqual([]);
    expect(
      desiredNotifications([], [timerOf({ endsAt: '2026-12-07T09:00:00.000Z' })], NOW),
    ).toEqual([]);
  });

  it('porte le texte et l’occurrence dans les données, pour les boutons et la clé', () => {
    const desired = desiredNotifications([reminderOf()], [], NOW);
    expect(desired[0]?.data).toEqual({
      murphy: 'reminder',
      reminderId: '11111111-1111-4111-8111-111111111111',
      dueAt: '2026-12-07T17:30:00.000Z',
      title: 'Appeler le garage',
      body: 'Rappel de 18:30',
    });
  });

  it('porte l’identifiant du minuteur dans les données, pour « Arrêter »', () => {
    const desired = desiredNotifications([], [timerOf()], NOW);
    expect(desired[0]?.data).toEqual({
      murphy: 'timer',
      timerId: '22222222-2222-4222-8222-222222222222',
      v: '2',
    });
  });

  it('programme un minuteur en alarme exacte : sa clé et ses données portent le mode', () => {
    const desired = desiredNotifications([], [timerOf()], NOW, true);
    expect(desired[0]?.key).toBe(timerKey('22222222-2222-4222-8222-222222222222', true));
    expect(desired[0]?.data).toEqual({
      murphy: 'timer',
      timerId: '22222222-2222-4222-8222-222222222222',
      v: '2',
      x: '1',
    });
  });
});

describe('les occurrences d’un rappel répété, les 30 prochains jours', () => {
  const NOW = Date.parse('2026-12-07T10:00:00.000Z');
  const HORIZON = NOW + 30 * 24 * 60 * 60 * 1000;

  it('garde le dueAt comme première occurrence quand il est à venir, puis suit l’heure de la série', () => {
    const soon = Date.parse('2026-12-07T06:00:00.000Z');
    const desired = desiredNotifications(
      [
        reminderOf({
          repeat: { kind: 'daily' },
          seriesTime: '08:00',
          dueAt: '2026-12-07T07:00:00.000Z',
        }),
      ],
      [],
      soon,
    );
    // La première est le dueAt (07:00 UTC = 08:00 à Paris) ; la série continue à 08:00 à Paris.
    expect(wallTime(desired[0]?.date ?? 0, 'Europe/Paris')).toBe('07/12/2026 08:00');
    for (const one of desired) {
      expect(wallTime(one.date, 'Europe/Paris')).toMatch(/ 08:00$/);
    }
  });

  it('ne rattrape pas une occurrence manquée : la prochaine est strictement après maintenant', () => {
    const desired = desiredNotifications(
      [
        reminderOf({
          repeat: { kind: 'daily' },
          seriesTime: '08:00',
          dueAt: '2026-12-06T07:00:00.000Z',
        }),
      ],
      [],
      NOW,
    );
    // Le 7 décembre à 08:00 est déjà passé (10:00 UTC) : le premier son est le 8.
    expect(desired.map((one) => wallTime(one.date, 'Europe/Paris'))).not.toContain(
      '07/12/2026 08:00',
    );
    expect(wallTime(desired[0]?.date ?? 0, 'Europe/Paris')).toBe('08/12/2026 08:00');
  });

  it('sonne chaque lundi d’une répétition hebdomadaire', () => {
    const desired = desiredNotifications(
      [
        reminderOf({
          repeat: { kind: 'weekly', weekdays: [1] },
          seriesTime: '08:00',
          dueAt: '2026-12-07T07:00:00.000Z',
        }),
      ],
      [],
      NOW,
    );
    const days = new Set(desired.map((one) => new Date(one.date).getUTCDay()));
    expect(days).toEqual(new Set([1]));
  });

  it('fait tomber le 31 sur le dernier jour des mois plus courts', () => {
    const reminder = reminderOf({
      repeat: { kind: 'monthly', monthDay: 31 },
      seriesTime: '08:00',
      dueAt: '2027-01-31T07:00:00.000Z',
    });
    // Trente jours ne tiennent qu'une occurrence mensuelle : janvier sonne le 31.
    const daysInJanuary = desiredNotifications(
      [reminder],
      [],
      Date.parse('2027-01-10T10:00:00.000Z'),
    ).map((one) => new Date(one.date).getUTCDate());
    expect(daysInJanuary).toEqual([31]);
    // Le 31 janvier passé, la prochaine est le 28 février 2027 (le 31 n'a pas de place).
    const daysInFebruary = desiredNotifications(
      [reminder],
      [],
      Date.parse('2027-02-01T10:00:00.000Z'),
    ).map((one) => new Date(one.date).getUTCDate());
    expect(daysInFebruary).toEqual([28]);
  });

  it('porte une heure supprimée par le changement d’heure après le saut, à Paris', () => {
    // Une série quotidienne à 02:30 à Paris ; la nuit du 28 au 29 mars 2026, 02:30 n'existe pas.
    const desired = desiredNotifications(
      [
        reminderOf({
          repeat: { kind: 'daily' },
          seriesTime: '02:30',
          dueAt: '2026-03-29T01:30:00.000Z',
          timeZone: 'Europe/Paris',
        }),
      ],
      [],
      Date.parse('2026-03-27T12:00:00.000Z'),
    );
    const times = new Set(desired.map((one) => wallTime(one.date, 'Europe/Paris').slice(-5)));
    // 02:30 les jours ordinaires, 03:30 le jour du saut (comme Google lit le sien).
    expect(times.has('02:30')).toBe(true);
    expect(times.has('03:30')).toBe(true);
  });

  it('s’arrête à l’horizon des 30 jours', () => {
    const desired = desiredNotifications(
      [
        reminderOf({
          repeat: { kind: 'daily' },
          seriesTime: '08:00',
          dueAt: '2026-12-07T07:00:00.000Z',
        }),
      ],
      [],
      NOW,
    );
    // Exactement 30 sonneries : la première est le dueAt (07:00 UTC), puis une par jour,
    // la dernière tombant avant l'horizon du jour 30.
    expect(desired.length).toBe(30);
    expect(desired[desired.length - 1]?.date).toBeLessThanOrEqual(HORIZON);
    expect(desired[desired.length - 1]?.date).toBeGreaterThan(HORIZON - 24 * 60 * 60 * 1000);
  });
});

describe('le plan de synchronisation', () => {
  const NOW = Date.parse('2026-12-07T10:00:00.000Z');

  function keysOf(desired: DesiredNotification[]): string[] {
    return desired.map((one) => one.key);
  }

  it('reprogramme un rappel dont le texte a changé : la nouvelle clé remplace l’ancienne', () => {
    const ancien = reminderOf({ text: 'Appeler le garage' });
    const nouveau = reminderOf({ text: 'Appeler le garage pour le rendez-vous' });
    const plan = planNotifications(desiredNotifications([nouveau], [], NOW), [
      reminderKey(ancien.id, ancien.dueAt, 'Appeler le garage', 'Rappel de 18:30'),
    ]);
    // Le texte est dans la clé : l'ancienne notification part, la nouvelle vient avec son texte.
    expect(plan.add).toHaveLength(1);
    expect(plan.add[0]?.title).toBe('Appeler le garage pour le rendez-vous');
    expect(plan.cancel).toEqual([
      reminderKey(ancien.id, ancien.dueAt, 'Appeler le garage', 'Rappel de 18:30'),
    ]);
  });

  it('garde ce qui est déjà programmé, ajoute ce qui manque, retire ce qui a disparu', () => {
    const kept = desiredNotifications([reminderOf()], [], NOW);
    const wished = desiredNotifications(
      [reminderOf(), reminderOf({ id: '33333333-3333-4333-8333-333333333333' })],
      [],
      NOW,
    );
    const plan = planNotifications(wished, [
      ...keysOf(kept),
      timerKey('22222222-2222-4222-8222-222222222222'),
    ]);
    expect(keysOf(plan.add)).toEqual([
      reminderKey(
        '33333333-3333-4333-8333-333333333333',
        '2026-12-07T17:30:00.000Z',
        'Appeler le garage',
        'Rappel de 18:30',
      ),
    ]);
    expect(plan.cancel).toEqual([timerKey('22222222-2222-4222-8222-222222222222')]);
  });

  it('déplace un rappel repoussé : l’ancienne occurrence part, la nouvelle vient', () => {
    const wished = desiredNotifications(
      [reminderOf({ dueAt: '2026-12-07T18:40:00.000Z' })],
      [],
      NOW,
    );
    const plan = planNotifications(wished, [
      reminderKey(
        '11111111-1111-4111-8111-111111111111',
        '2026-12-07T17:30:00.000Z',
        'Appeler le garage',
        'Rappel de 18:30',
      ),
    ]);
    expect(keysOf(plan.add)).toEqual([
      reminderKey(
        '11111111-1111-4111-8111-111111111111',
        '2026-12-07T18:40:00.000Z',
        'Appeler le garage',
        'Rappel de 19:40',
      ),
    ]);
    expect(plan.cancel).toEqual([
      reminderKey(
        '11111111-1111-4111-8111-111111111111',
        '2026-12-07T17:30:00.000Z',
        'Appeler le garage',
        'Rappel de 18:30',
      ),
    ]);
  });

  it('ne propose rien quand tout est déjà en place', () => {
    const wished = desiredNotifications([reminderOf()], [timerOf()], NOW);
    const plan = planNotifications(wished, [
      reminderKey(
        '11111111-1111-4111-8111-111111111111',
        '2026-12-07T17:30:00.000Z',
        'Appeler le garage',
        'Rappel de 18:30',
      ),
      timerKey('22222222-2222-4222-8222-222222222222'),
    ]);
    expect(plan.add).toEqual([]);
    expect(plan.cancel).toEqual([]);
  });
});

describe('la clé d’une notification déjà programmée, relue des données', () => {
  it('relit la clé d’une occurrence de rappel, avec l’empreinte de son texte', () => {
    expect(
      scheduledKeyOf({
        murphy: 'reminder',
        reminderId: '11111111-1111-4111-8111-111111111111',
        dueAt: '2026-12-07T17:30:00.000Z',
        title: 'Appeler le garage',
        body: 'Rappel de 18:30',
      }),
    ).toBe(
      reminderKey(
        '11111111-1111-4111-8111-111111111111',
        '2026-12-07T17:30:00.000Z',
        'Appeler le garage',
        'Rappel de 18:30',
      ),
    );
  });

  it('relit la clé d’une notification d’avant l’empreinte : la synchronisation la remplacera', () => {
    expect(
      scheduledKeyOf({
        murphy: 'reminder',
        reminderId: '11111111-1111-4111-8111-111111111111',
        dueAt: '2026-12-07T17:30:00.000Z',
      }),
    ).toBe(reminderKey('11111111-1111-4111-8111-111111111111', '2026-12-07T17:30:00.000Z'));
  });

  it('relit la clé d’un minuteur, et distingue celle d’avant le canal de la sonnerie d’une minute', () => {
    expect(
      scheduledKeyOf({
        murphy: 'timer',
        timerId: '22222222-2222-4222-8222-222222222222',
        v: '2',
      }),
    ).toBe(timerKey('22222222-2222-4222-8222-222222222222'));
    // L'ancienne version : sa clé ne matche pas la voulue, la synchronisation la remplace.
    expect(
      scheduledKeyOf({ murphy: 'timer', timerId: '22222222-2222-4222-8222-222222222222' }),
    ).toBe('timer:22222222-2222-4222-8222-222222222222');
  });

  it('relit la clé d’un minuteur exact, marqué dans les données', () => {
    expect(
      scheduledKeyOf({
        murphy: 'timer',
        timerId: '22222222-2222-4222-8222-222222222222',
        v: '2',
        x: '1',
      }),
    ).toBe(timerKey('22222222-2222-4222-8222-222222222222', true));
  });

  it('ignore ce qui ne vient pas de l’appli', () => {
    expect(scheduledKeyOf(undefined)).toBeUndefined();
    expect(scheduledKeyOf({})).toBeUndefined();
    expect(scheduledKeyOf({ murphy: 'autre' })).toBeUndefined();
    expect(
      scheduledKeyOf({ murphy: 'reminder', reminderId: '11111111-1111-4111-8111-111111111111' }),
    ).toBeUndefined();
    expect(scheduledKeyOf({ murphy: 'timer', timerId: 42 })).toBeUndefined();
  });
});

describe('le plafond des notifications programmées', () => {
  const NOW = Date.parse('2026-12-07T10:00:00.000Z');

  it('garde au plus 400 notifications, les plus proches de toutes les séries', () => {
    // Vingt rappels quotidiens à 08:00 à Paris sur trente jours : 600 occurrences en tout.
    const reminders = Array.from({ length: 20 }, (_, index) =>
      reminderOf({
        id: `11111111-1111-4111-8111-1111111111${String(index).padStart(2, '0')}`,
        repeat: { kind: 'daily' },
        seriesTime: '08:00',
        dueAt: '2026-12-07T07:00:00.000Z',
      }),
    );
    const desired = desiredNotifications(reminders, [], NOW);
    expect(desired).toHaveLength(400);
    // La fenêtre est la plus proche : demain sonne pour chaque rappel.
    const deDemain = desired.filter((one) =>
      wallTime(one.date, 'Europe/Paris').startsWith('08/12/2026'),
    );
    expect(deDemain).toHaveLength(20);
    // La plus lointaine gardée est la 400e dans l'ordre du temps.
    const [premièrePerdue] = desired.slice(-1);
    expect(premièrePerdue?.date).toBeLessThan(NOW + 30 * 24 * 60 * 60 * 1000);
  });
});
