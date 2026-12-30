import {
  planNotifications,
  reminderKey,
  timerKey,
  type DesiredNotification,
} from '../../src/reminders/plan';
import { applyPlan, ensureCategories, ensureChannels } from '../../src/reminders/notifier';

import { fakeNotifications, sampleReminder, sampleTimer } from './fakes';

/** La notification souhaitée d'un rappel simple. */
function desiredReminder(overrides: Partial<DesiredNotification> = {}): DesiredNotification {
  return {
    key: reminderKey(sampleReminder.id, sampleReminder.dueAt),
    date: Date.parse(sampleReminder.dueAt),
    channelId: 'rappels',
    title: 'Appeler le garage',
    body: 'Rappel de 18:30',
    data: { murphy: 'reminder', reminderId: sampleReminder.id, dueAt: sampleReminder.dueAt },
    ...overrides,
  };
}

describe('les canaux demandés à Android', () => {
  it('crée « Rappels » : notification ordinaire, son du téléphone, vibration', async () => {
    const notifications = fakeNotifications();
    await ensureChannels({ notifications });
    expect(notifications.channels.map((one) => one.id)).toEqual(['rappels', 'minuteur-alarme']);
    expect(notifications.channels[0]?.channel).toEqual(
      expect.objectContaining({
        name: 'Rappels',
        importance: 6,
        sound: 'default',
        enableVibrate: true,
      }),
    );
  });

  it('crée « Minuteurs » : importance maximale, flux alarme, la sonnerie d’environ une minute', async () => {
    const notifications = fakeNotifications();
    await ensureChannels({ notifications });
    expect(notifications.channels[1]?.channel).toEqual(
      expect.objectContaining({
        name: 'Minuteurs',
        importance: 7,
        sound: 'minuteur_alarme.wav',
        audioAttributes: expect.objectContaining({ usage: 4, contentType: 4 }) as Record<
          string,
          unknown
        >,
      }),
    );
  });

  it('supprime l’ancien canal « minuteurs » : le son d’un canal ne change plus après sa création', async () => {
    const notifications = fakeNotifications();
    await ensureChannels({ notifications });
    expect(notifications.deletedChannels).toEqual(['minuteurs']);
  });
});

describe('les catégories de boutons demandées à Android', () => {
  it('crée « rappel » : « Dans 10 min », « Dans 1 h », « Fait », sans ouvrir l’appli', async () => {
    const notifications = fakeNotifications();
    await ensureCategories({ notifications });
    expect(notifications.categories.map((one) => one.id)).toEqual([
      'rappel',
      'minuteur',
      'lendemain',
      'cuisine-semaine',
      'cuisine-soir',
    ]);
    expect(notifications.categories[0]?.actions).toEqual([
      {
        identifier: 'snooze10',
        buttonTitle: 'Dans 10 min',
        options: { opensAppToForeground: false },
      },
      { identifier: 'snooze60', buttonTitle: 'Dans 1 h', options: { opensAppToForeground: false } },
      { identifier: 'done', buttonTitle: 'Fait', options: { opensAppToForeground: false } },
    ]);
  });

  it('crée « minuteur » : « Arrêter », sans ouvrir l’appli', async () => {
    const notifications = fakeNotifications();
    await ensureCategories({ notifications });
    expect(notifications.categories[1]?.actions).toEqual([
      { identifier: 'stop', buttonTitle: 'Arrêter', options: { opensAppToForeground: false } },
    ]);
  });
});

describe('la catégorie du lendemain matin (#335)', () => {
  it('crée « lendemain » : « Mieux », « Pareil » sans ouvrir l’appli, « Moins bien » l’ouvre (#528)', async () => {
    const notifications = fakeNotifications();
    await ensureCategories({ notifications });
    expect(notifications.categories[2]?.actions).toEqual([
      { identifier: 'better', buttonTitle: 'Mieux', options: { opensAppToForeground: false } },
      { identifier: 'same', buttonTitle: 'Pareil', options: { opensAppToForeground: false } },
      // La discussion des douleurs suit la réponse « Moins bien » (#528).
      { identifier: 'worse', buttonTitle: 'Moins bien', options: { opensAppToForeground: true } },
    ]);
  });
});

describe('les catégories de la Cuisine (#602)', () => {
  it('« Je te prépare la semaine ? » : « Proposer » ouvre l’appli, « Plus tard » non', async () => {
    const notifications = fakeNotifications();
    await ensureCategories({ notifications });
    expect(notifications.categories[3]?.actions).toEqual([
      {
        identifier: 'meals-propose',
        buttonTitle: 'Proposer',
        options: { opensAppToForeground: true },
      },
      {
        identifier: 'meals-later',
        buttonTitle: 'Plus tard',
        options: { opensAppToForeground: false },
      },
    ]);
  });

  it('« Ce soir : … » : « Cuisiner » et « Voir la semaine » ouvrent l’appli', async () => {
    const notifications = fakeNotifications();
    await ensureCategories({ notifications });
    expect(notifications.categories[4]?.actions).toEqual([
      {
        identifier: 'meals-cook',
        buttonTitle: 'Cuisiner',
        options: { opensAppToForeground: true },
      },
      {
        identifier: 'meals-week',
        buttonTitle: 'Voir la semaine',
        options: { opensAppToForeground: true },
      },
    ]);
  });
});

describe('l’application du plan', () => {
  it('programme chaque notification ajoutée : date exacte, son canal, sa catégorie', async () => {
    const notifications = fakeNotifications();
    const desiredTimer: DesiredNotification = {
      key: timerKey(sampleTimer.id),
      date: Date.parse(sampleTimer.endsAt),
      channelId: 'minuteur-alarme',
      title: "Pâtes : c'est l'heure !",
      body: 'Minuteur terminé',
      data: { murphy: 'timer', timerId: sampleTimer.id },
    };
    await applyPlan({ notifications }, { add: [desiredReminder(), desiredTimer], cancel: [] });
    expect(notifications.scheduleCalls).toHaveLength(2);
    expect(notifications.scheduleCalls[0]).toEqual({
      identifier: reminderKey(sampleReminder.id, sampleReminder.dueAt),
      content: {
        title: 'Appeler le garage',
        body: 'Rappel de 18:30',
        data: { murphy: 'reminder', reminderId: sampleReminder.id, dueAt: sampleReminder.dueAt },
        categoryIdentifier: 'rappel',
      },
      trigger: {
        type: 'date',
        date: Date.parse(sampleReminder.dueAt),
        channelId: 'rappels',
      },
    });
    expect(notifications.scheduleCalls[1]?.trigger).toEqual({
      type: 'date',
      date: Date.parse(sampleTimer.endsAt),
      channelId: 'minuteur-alarme',
      delivery: 'alarmClock',
    });
    // Le minuteur porte la catégorie « minuteur », et donc son bouton « Arrêter » — pas celle
    // des rappels.
    expect(notifications.scheduleCalls[1]?.content).toEqual({
      title: "Pâtes : c'est l'heure !",
      body: 'Minuteur terminé',
      data: { murphy: 'timer', timerId: sampleTimer.id },
      categoryIdentifier: 'minuteur',
    });
  });

  it('un rappel ne se déclare pas comme alarme : ni icône de réveil, ni prochaine alarme remplacée', async () => {
    const notifications = fakeNotifications();
    await applyPlan({ notifications }, { add: [desiredReminder()], cancel: [] });
    const trigger = notifications.scheduleCalls[0]?.trigger as { delivery?: string };
    expect(trigger.delivery).toBeUndefined();
  });

  it('annule les notifications périmées de l’appli, pas celles des autres', async () => {
    const notifications = fakeNotifications();
    notifications.scheduled.push(
      {
        identifier: 'ours-1',
        data: { murphy: 'reminder', reminderId: sampleTimer.id, dueAt: sampleReminder.dueAt },
      },
      { identifier: 'foreign', data: { autre: 'chose' } },
      { identifier: 'ours-2', data: undefined },
    );
    await applyPlan(
      { notifications },
      planNotifications(
        [],
        [reminderKey(sampleTimer.id, sampleReminder.dueAt), timerKey(sampleReminder.id)],
      ),
    );
    expect(notifications.cancelled).toEqual(['ours-1']);
  });

  it('ne reprograme pas ce qui est déjà en place', async () => {
    const notifications = fakeNotifications();
    notifications.scheduled.push({
      identifier: 'already',
      data: { murphy: 'reminder', reminderId: sampleReminder.id, dueAt: sampleReminder.dueAt },
    });
    await applyPlan(
      { notifications },
      planNotifications(
        [desiredReminder()],
        [reminderKey(sampleReminder.id, sampleReminder.dueAt)],
      ),
    );
    expect(notifications.scheduleCalls).toEqual([]);
    expect(notifications.cancelled).toEqual([]);
  });

  it('programme chaque ajout sous l’identifiant de sa clé : une même occurrence se remplace, jamais se double', async () => {
    const notifications = fakeNotifications();
    await applyPlan({ notifications }, { add: [desiredReminder()], cancel: [] });
    expect(notifications.scheduleCalls[0]).toEqual(
      expect.objectContaining({ identifier: reminderKey(sampleReminder.id, sampleReminder.dueAt) }),
    );
  });

  it('annule les identifiants en trop pour une même clé avant de reprogrammer', async () => {
    const notifications = fakeNotifications();
    // Deux notifications portent la même clé (un doublon laissé par une synchronisation passée).
    notifications.scheduled.push(
      {
        identifier: 'double-1',
        data: { murphy: 'reminder', reminderId: sampleReminder.id, dueAt: sampleReminder.dueAt },
      },
      {
        identifier: 'double-2',
        data: { murphy: 'reminder', reminderId: sampleReminder.id, dueAt: sampleReminder.dueAt },
      },
    );
    await applyPlan({ notifications }, { add: [desiredReminder()], cancel: [] });
    expect(notifications.cancelled).toEqual(['double-1', 'double-2']);
    expect(notifications.scheduleCalls).toHaveLength(1);
  });
});
