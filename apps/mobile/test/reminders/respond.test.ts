import {
  act,
  respondToData,
  respondToResponse,
  responseOfTask,
  type RespondDeps,
} from '../../src/reminders/respond';
import type { TrainingTurnRequest } from '@murphy/shared';

import { parseQueue, type QueuedAction, type QueueStorage } from '../../src/reminders/queue';

const REMINDER_ID = '11111111-1111-4111-8111-111111111111';
const TIMER_ID = '22222222-2222-4222-8222-222222222222';
const NOTIFICATION_ID = 'scheduled-1';
const OCCURRENCE = '2026-12-07T17:30:00.000Z';

const reminderData = {
  murphy: 'reminder',
  reminderId: REMINDER_ID,
  dueAt: OCCURRENCE,
};

function deps(): RespondDeps & {
  readonly opened: number;
  /** The discussions of the pains of the morning opened (#528). */
  readonly painsOpened: TrainingTurnRequest[];
  readonly actions: QueuedAction[];
  readonly dismissed: string[];
  readonly titles: (string | undefined)[];
} {
  const state = {
    opened: 0,
    painsOpened: [] as TrainingTurnRequest[],
    actions: [] as QueuedAction[],
    dismissed: [] as string[],
    titles: [] as (string | undefined)[],
  };
  return {
    get opened() {
      return state.opened;
    },
    get actions() {
      return state.actions;
    },
    get painsOpened() {
      return state.painsOpened;
    },
    get dismissed() {
      return state.dismissed;
    },
    get titles() {
      return state.titles;
    },
    openPage: () => {
      state.opened += 1;
    },
    openPainsMorning: (turn) => {
      state.painsOpened.push(turn);
      return Promise.resolve();
    },
    act: (action, meta) => {
      state.actions.push(...(Array.isArray(action) ? action : [action]));
      state.titles.push(meta?.title);
      return Promise.resolve();
    },
    dismiss: (id) => {
      state.dismissed.push(id);
      return Promise.resolve();
    },
  };
}

describe('toucher une notification de rappel', () => {
  it('ouvre la page Rappels, sans action à envoyer', async () => {
    const built = deps();
    await respondToData(reminderData, null, built);
    await respondToData(reminderData, undefined, built);
    expect(built.opened).toBe(2);
    expect(built.actions).toEqual([]);
  });

  it('« Fait » envoie l’occurrence de la notification, puis la referme', async () => {
    const built = deps();
    await respondToData(reminderData, 'done', built, NOTIFICATION_ID);
    expect(built.actions).toEqual([
      { kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: OCCURRENCE },
    ]);
    expect(built.dismissed).toEqual([NOTIFICATION_ID]);
    expect(built.opened).toBe(0);
  });

  it('« Dans 10 min » et « Dans 1 h » reportent l’occurrence de la notification', async () => {
    const ten = deps();
    await respondToData(reminderData, 'snooze10', ten, NOTIFICATION_ID);
    expect(ten.actions).toEqual([
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 10, dueAt: OCCURRENCE },
    ]);
    const hour = deps();
    await respondToData(reminderData, 'snooze60', hour, NOTIFICATION_ID);
    expect(hour.actions).toEqual([
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 60, dueAt: OCCURRENCE },
    ]);
  });

  it('laisse les données étrangères ou abîmées sans rien faire', async () => {
    const built = deps();
    await respondToData({ autre: 'chose' }, 'done', built);
    await respondToData({ murphy: 'reminder', reminderId: REMINDER_ID }, 'done', built);
    await respondToData(undefined, 'done', built);
    expect(built.opened).toBe(0);
    expect(built.actions).toEqual([]);
    expect(built.dismissed).toEqual([]);
  });
});

describe('toucher une notification de minuteur', () => {
  const timerData = { murphy: 'timer', timerId: TIMER_ID };

  it('« Arrêter » arrête le minuteur, sans ouvrir l’appli', async () => {
    const built = deps();
    await respondToData(timerData, 'stop', built, NOTIFICATION_ID);
    expect(built.actions).toEqual([{ kind: 'timer-cancel', timerId: TIMER_ID }]);
    expect(built.opened).toBe(0);
  });

  it('toucher le corps ouvre la page Rappels', async () => {
    const built = deps();
    await respondToData(timerData, null, built);
    expect(built.opened).toBe(1);
  });
});

describe('la réponse lue depuis la tâche d’arrière-plan', () => {
  // La vraie forme du paquet natif (`NotificationSerializer.toBundle`) : pour une notification
  // locale, Android passe les données en JSON texte (`dataString`), sans objet `data`.
  const payloadOf = (content: Record<string, unknown>, actionIdentifier = 'stop') => ({
    actionIdentifier,
    notification: { request: { identifier: NOTIFICATION_ID, content } },
  });

  it('lit les données de `dataString` quand `data` manque', () => {
    const response = responseOfTask(payloadOf({ dataString: JSON.stringify(reminderData) }));
    expect(response?.notification.request.content.data).toEqual(reminderData);
    expect(response?.actionIdentifier).toBe('stop');
    expect(response?.notification.request.identifier).toBe(NOTIFICATION_ID);
  });

  it('garde un objet `data` présent, et ne touche pas au reste du contenu', () => {
    const response = responseOfTask(payloadOf({ data: reminderData, title: 'Le titre' }));
    expect(response?.notification.request.content.data).toEqual(reminderData);
    expect(response?.notification.request.content.title).toBe('Le titre');
  });

  it('renvoie `undefined` pour un `dataString` illisible, un corps étranger ou un paquet vide', () => {
    expect(responseOfTask(payloadOf({ dataString: 'pas du json' }))).toBeUndefined();
    expect(
      responseOfTask(payloadOf({ dataString: JSON.stringify({ autre: 'chose' }) })),
    ).toBeDefined();
    expect(
      responseOfTask(payloadOf({}, 'expo.modules.notifications.actions.DEFAULT')),
    ).toBeUndefined();
    expect(responseOfTask(null)).toBeUndefined();
    expect(responseOfTask({ data: {} })).toBeUndefined();
    expect(responseOfTask({ actionIdentifier: 'stop', notification: {} })).toBeUndefined();
  });

  it('garde la date de la notification, et ignore une date qui n’est pas un nombre (#434)', () => {
    const content = { dataString: JSON.stringify(reminderData) };
    const dated = responseOfTask({
      actionIdentifier: 'stop',
      notification: { date: 1_766_210_000_000, request: { identifier: NOTIFICATION_ID, content } },
    });
    expect(dated?.notification.date).toBe(1_766_210_000_000);
    const odd = responseOfTask({
      actionIdentifier: 'stop',
      notification: { date: 'hier', request: { identifier: NOTIFICATION_ID, content } },
    });
    expect(odd).toBeDefined();
    expect(odd?.notification).not.toHaveProperty('date');
  });
});

describe('la clé d’une réponse : la notification, sa date et l’action (#434)', () => {
  function memory(): QueueStorage {
    const box = { value: null as string | null };
    return { get: () => box.value, set: (value) => ((box.value = value), Promise.resolve()) };
  }

  const touch = (date?: number) => ({
    actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
    notification: {
      ...(date === undefined ? {} : { date }),
      request: { identifier: 'morning-briefing', content: { data: reminderData } },
    },
  });

  it('une notification répétée sous le même identifiant agit à chaque jour', async () => {
    const seen = memory();
    const one = deps();
    await expect(respondToResponse(touch(1_000), { ...one, seen })).resolves.toBe('opened');
    await expect(respondToResponse(touch(1_000 + 86_400_000), { ...one, seen })).resolves.toBe(
      'opened',
    );
    expect(one.opened).toBe(2);
  });

  it('la même livraison n’agit qu’une fois, avec ou sans date', async () => {
    const seen = memory();
    const one = deps();
    await respondToResponse(touch(1_000), { ...one, seen });
    await expect(respondToResponse(touch(1_000), { ...one, seen })).resolves.toBe('ignored');
    await respondToResponse(touch(), { ...one, seen });
    await expect(respondToResponse(touch(), { ...one, seen })).resolves.toBe('ignored');
    expect(one.opened).toBe(2);
  });
});

describe('la réponse lue depuis la notification', () => {
  it('lit l’identifiant de l’action et les données du contenu', async () => {
    const built = deps();
    await respondToResponse(
      {
        actionIdentifier: 'done',
        notification: { request: { identifier: NOTIFICATION_ID, content: { data: reminderData } } },
      },
      built,
    );
    expect(built.actions).toEqual([
      { kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: OCCURRENCE },
    ]);
  });

  it('passe le titre de la notification à l’action, pour la sonnerie de secours du report', async () => {
    const built = deps();
    await respondToResponse(
      {
        actionIdentifier: 'snooze10',
        notification: {
          request: {
            identifier: NOTIFICATION_ID,
            content: { data: reminderData, title: 'Appeler le garage' },
          },
        },
      },
      built,
    );
    expect(built.actions).toEqual([
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 10, dueAt: OCCURRENCE },
    ]);
    expect(built.titles).toEqual(['Appeler le garage']);
  });
});

describe('une même réponse n’agit qu’une fois, même en parallèle', () => {
  it('deux réponses identiques concurrentes : l’écriture du stockage étant asynchrone, l’action ne part qu’une fois', async () => {
    // Comme SecureStore : la valeur n'est visible qu'une fois l'écriture faite, si bien que
    // deux réponses lancées en parallèle (l'écouteur, puis la réponse initiale) lisent toutes
    // deux une mémoire vide. Le dédoublonnage doit donc les départager avant tout `await`.
    let stored: string | null = null;
    const seen: QueueStorage = {
      get: () => stored,
      set: (value) =>
        new Promise((resolve) => {
          setTimeout(() => {
            stored = value;
            resolve();
          }, 20);
        }),
    };
    const actions: QueuedAction[] = [];
    await Promise.all([
      respondToResponse(
        {
          actionIdentifier: 'stop',
          notification: {
            request: {
              identifier: 'scheduled-1',
              content: { data: { murphy: 'timer', timerId: TIMER_ID } },
            },
          },
        },
        {
          ...deps(),
          act: (action) => (
            actions.push(...(Array.isArray(action) ? action : [action])),
            Promise.resolve()
          ),
          seen,
        },
      ),
      respondToResponse(
        {
          actionIdentifier: 'stop',
          notification: {
            request: {
              identifier: 'scheduled-1',
              content: { data: { murphy: 'timer', timerId: TIMER_ID } },
            },
          },
        },
        {
          ...deps(),
          act: (action) => (
            actions.push(...(Array.isArray(action) ? action : [action])),
            Promise.resolve()
          ),
          seen,
        },
      ),
    ]);
    expect(actions).toEqual([{ kind: 'timer-cancel', timerId: TIMER_ID }]);
  });
});

describe('l’action pressée : envoyée maintenant, ou mise en file', () => {
  function storage(): QueueStorage {
    const box = { value: null as string | null };
    return { get: () => box.value, set: (value) => ((box.value = value), Promise.resolve()) };
  }

  it('l’envoi réussi ne laisse rien en file', async () => {
    const storageBox = storage();
    const sent: QueuedAction[] = [];
    await act(
      { kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: OCCURRENCE },
      {
        queueStorage: storageBox,
        send: (action) => (sent.push(action), Promise.resolve('done')),
        now: () => 0,
      },
    );
    expect(sent).toEqual([
      { kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: OCCURRENCE, queuedAt: 0 },
    ]);
    expect(parseQueue(storageBox)).toEqual([]);
  });

  it('l’envoi raté laisse l’action en file, prête pour la synchronisation', async () => {
    const storageBox = storage();
    await act(
      { kind: 'timer-cancel', timerId: TIMER_ID },
      { queueStorage: storageBox, send: () => Promise.resolve('unreachable'), now: () => 0 },
    );
    // L'action porte la date de sa presse : le rejeu saura l'abandonner après 7 jours.
    expect(parseQueue(storageBox)).toEqual([
      { kind: 'timer-cancel', timerId: TIMER_ID, queuedAt: 0 },
    ]);
  });

  it('un report que le serveur n’a pas pu prendre programme une sonnerie de secours à maintenant + 10 min', async () => {
    const storageBox = storage();
    const NOW = Date.parse('2026-12-07T10:00:00.000Z');
    const standIns: { reminderId: string; minutes: number; ringsAt: number }[] = [];
    await act(
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 10, dueAt: OCCURRENCE },
      {
        queueStorage: storageBox,
        send: () => Promise.resolve('unreachable'),
        now: () => NOW,
        snoozeStandIn: (standIn, ringsAt) => {
          standIns.push({ reminderId: standIn.reminderId, minutes: standIn.minutes, ringsAt });
          return Promise.resolve(() => Promise.resolve());
        },
      },
    );
    expect(standIns).toEqual([
      { reminderId: REMINDER_ID, minutes: 10, ringsAt: Date.parse('2026-12-07T10:10:00.000Z') },
    ]);
    // L'action reste en file : la synchronisation suivante la rejouera.
    expect(parseQueue(storageBox)).toEqual([
      {
        kind: 'reminder-snooze',
        reminderId: REMINDER_ID,
        minutes: 10,
        dueAt: OCCURRENCE,
        queuedAt: NOW,
      },
    ]);
  });

  it('un report d’une heure sonne à maintenant + 60 min', async () => {
    const storageBox = storage();
    const NOW = Date.parse('2026-12-07T10:00:00.000Z');
    const standIns: number[] = [];
    await act(
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 60, dueAt: OCCURRENCE },
      {
        queueStorage: storageBox,
        send: () => Promise.resolve('unreachable'),
        now: () => NOW,
        snoozeStandIn: (_standIn, ringsAt) => {
          standIns.push(ringsAt);
          return Promise.resolve(() => Promise.resolve());
        },
      },
    );
    expect(standIns).toEqual([Date.parse('2026-12-07T11:00:00.000Z')]);
  });

  it('la file écrite reste plafonnée à 50 actions, même entre deux synchronisations', async () => {
    const storageBox = storage();
    // 50 actions déjà en file, serveur injoignable : la 51ᵉ presse la plus ancienne dehors.
    const plein: QueuedAction[] = Array.from({ length: 50 }, (_, index) => ({
      kind: 'timer-cancel',
      timerId: `timer-${String(index)}`,
    }));
    await storageBox.set(JSON.stringify(plein));
    await act(
      { kind: 'timer-cancel', timerId: 'timer-nouveau' },
      { queueStorage: storageBox, send: () => Promise.resolve('unreachable') },
    );
    const restée = parseQueue(storageBox);
    expect(restée).toHaveLength(50);
    const ids = restée.map((action) => (action.kind === 'timer-cancel' ? action.timerId : ''));
    expect(ids[0]).toBe('timer-1');
    expect(ids.at(-1)).toBe('timer-nouveau');
  });

  it('un report pris par le serveur programme quand même la sonnerie de secours', async () => {
    // Le serveur a pris le report, mais la synchronisation qui programmera la nouvelle
    // occurrence peut être coupée (appli tuée) : la sonnerie de secours existe dès la presse.
    const storageBox = storage();
    const NOW = Date.parse('2026-12-07T10:00:00.000Z');
    const standIns: { reminderId: string; minutes: number; ringsAt: number }[] = [];
    await act(
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 10, dueAt: OCCURRENCE },
      {
        queueStorage: storageBox,
        send: () => Promise.resolve('done'),
        now: () => NOW,
        snoozeStandIn: (standIn, ringsAt) => {
          standIns.push({ reminderId: standIn.reminderId, minutes: standIn.minutes, ringsAt });
          return Promise.resolve(() => Promise.resolve());
        },
      },
    );
    expect(standIns).toEqual([
      { reminderId: REMINDER_ID, minutes: 10, ringsAt: Date.parse('2026-12-07T10:10:00.000Z') },
    ]);
    // Rien en file : le serveur a pris l'action.
    expect(parseQueue(storageBox)).toEqual([]);
  });

  it('appli tuée, émetteur muet : la file est écrite et la secours programmée avant le premier envoi', async () => {
    const storageBox = storage();
    const events: string[] = [];
    const watched: QueueStorage = {
      get: () => storageBox.get(),
      set: (value) => {
        events.push('file écrite');
        return storageBox.set(value);
      },
    };
    const NOW = Date.parse('2026-12-07T10:00:00.000Z');
    const sent: QueuedAction[] = [];
    let release!: (outcome: 'unreachable') => void;
    const muet = new Promise<'unreachable'>((resolve) => {
      release = resolve;
    });
    const enCourse = act(
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 10, dueAt: OCCURRENCE },
      {
        queueStorage: watched,
        send: (action) => {
          events.push('envoi');
          sent.push(action);
          return muet;
        },
        now: () => NOW,
        snoozeStandIn: () => {
          events.push('secours');
          return Promise.resolve(() => Promise.resolve());
        },
      },
    );
    // L'émetteur ne répond jamais : les assertions se font pendant que l'envoi pend.
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
    // La presse est déjà sur le téléphone, et la secours sonne, avant le premier envoi : l'appli
    // peut être tuée pendant que l'émetteur attend.
    expect(events).toEqual(['file écrite', 'secours', 'envoi']);
    expect(parseQueue(storageBox)).toEqual([
      {
        kind: 'reminder-snooze',
        reminderId: REMINDER_ID,
        minutes: 10,
        dueAt: OCCURRENCE,
        queuedAt: NOW,
      },
    ]);
    expect(sent).toEqual([
      {
        kind: 'reminder-snooze',
        reminderId: REMINDER_ID,
        minutes: 10,
        dueAt: OCCURRENCE,
        queuedAt: NOW,
      },
    ]);
    release('unreachable');
    await enCourse;
  });

  it('n’envoie que l’action pressée : le reste de la file attend la synchronisation', async () => {
    const storageBox = storage();
    const AUTRE_ID = '33333333-3333-4333-8333-333333333333';
    await storageBox.set(
      JSON.stringify([{ kind: 'reminder-done', reminderId: AUTRE_ID, dueAt: OCCURRENCE }]),
    );
    const sent: QueuedAction[] = [];
    await act(
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 10, dueAt: OCCURRENCE },
      {
        queueStorage: storageBox,
        send: (action) => (sent.push(action), Promise.resolve('unreachable')),
        now: () => 0,
      },
    );
    // Seul le report pressé part : le « Fait » qui attendait reste en file, pour le rejeu de la
    // synchronisation.
    expect(sent).toEqual([
      {
        kind: 'reminder-snooze',
        reminderId: REMINDER_ID,
        minutes: 10,
        dueAt: OCCURRENCE,
        queuedAt: 0,
      },
    ]);
    expect(parseQueue(storageBox)).toEqual([
      { kind: 'reminder-done', reminderId: AUTRE_ID, dueAt: OCCURRENCE },
      {
        kind: 'reminder-snooze',
        reminderId: REMINDER_ID,
        minutes: 10,
        dueAt: OCCURRENCE,
        queuedAt: 0,
      },
    ]);
  });

  it('un report refusé pour de bon quitte la file, et sa secours est annulée', async () => {
    // Le rappel a disparu côté serveur (404) ou l'état est en conflit (409) : la secours
    // sonnerait pour un rappel qui n'existe plus si la synchronisation suivante échouait.
    const storageBox = storage();
    const annulées: string[] = [];
    await act(
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 10, dueAt: OCCURRENCE },
      {
        queueStorage: storageBox,
        send: () => Promise.resolve('gone'),
        now: () => 0,
        snoozeStandIn: () =>
          Promise.resolve(() => {
            annulées.push('secours');
            return Promise.resolve();
          }),
      },
    );
    expect(annulées).toEqual(['secours']);
    // L'action quitte la file comme une action prise : elle ne sera pas renvoyée.
    expect(parseQueue(storageBox)).toEqual([]);
  });

  it('une secours qui ne s’annule pas ne masque pas la réponse du serveur (#364)', async () => {
    // Le téléphone refuse le retrait (notifications coupées…) : le serveur a tout de même
    // répondu, et l'action quitte la file.
    const storageBox = storage();
    const outcome = await act(
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 10, dueAt: OCCURRENCE },
      {
        queueStorage: storageBox,
        send: () => Promise.resolve('gone'),
        now: () => 0,
        snoozeStandIn: () => Promise.resolve(() => Promise.reject(new Error('refusé'))),
      },
    );
    expect(outcome).toBe('gone');
    expect(parseQueue(storageBox)).toEqual([]);
  });

  it('une secours qui ne se programme pas n’empêche pas l’envoi (#364)', async () => {
    const storageBox = storage();
    const sent: string[] = [];
    const outcome = await act(
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 10, dueAt: OCCURRENCE },
      {
        queueStorage: storageBox,
        send: (queued) => {
          sent.push(queued.kind);
          return Promise.resolve('done');
        },
        now: () => 0,
        snoozeStandIn: () => Promise.reject(new Error('refusé')),
      },
    );
    expect(sent).toEqual(['reminder-snooze']);
    expect(outcome).toBe('done');
    expect(parseQueue(storageBox)).toEqual([]);
  });

  it('un « Fait » ne programme pas de secours, pris ou non par le serveur', async () => {
    const storageBox = storage();
    let calls = 0;
    await act(
      { kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: OCCURRENCE },
      {
        queueStorage: storageBox,
        send: () => Promise.resolve('done'),
        now: () => 0,
        snoozeStandIn: () => {
          calls += 1;
          return Promise.resolve(() => Promise.resolve());
        },
      },
    );
    await act(
      { kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: OCCURRENCE },
      {
        queueStorage: storage(),
        send: () => Promise.resolve('unreachable'),
        now: () => 0,
        snoozeStandIn: () => {
          calls += 1;
          return Promise.resolve(() => Promise.resolve());
        },
      },
    );
    expect(calls).toBe(0);
  });
});

describe('toucher la notification du lendemain matin (#335)', () => {
  const PAIN_ID = '77777777-7777-4777-8777-777777777777';
  const SESSION_ID = '44444444-4444-4444-8444-444444444444';
  const morningData = { murphy: 'training-morning', painId: PAIN_ID, sessionId: SESSION_ID };

  beforeEach(() => {
    jest.useFakeTimers({ now: Date.parse('2026-12-31T07:20:00.000Z') });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    ['better', 'better'],
    ['same', 'same'],
  ] as const)(
    '« %s » envoie la réponse de la douleur et de la séance, puis la referme, sans rien ouvrir',
    async (button, value) => {
      const built = deps();
      await expect(respondToData(morningData, button, built, NOTIFICATION_ID)).resolves.toBe(
        'acted',
      );
      expect(built.actions).toEqual([
        {
          kind: 'training-morning',
          painId: PAIN_ID,
          sessionId: SESSION_ID,
          value,
          at: '2026-12-31T07:20:00.000Z',
        },
      ]);
      expect(built.dismissed).toEqual([NOTIFICATION_ID]);
      expect(built.painsOpened).toEqual([]);
    },
  );

  it('« Moins bien » envoie la réponse, la referme, puis ouvre la discussion qui le sait (#528)', async () => {
    const built = deps();
    await expect(respondToData(morningData, 'worse', built, NOTIFICATION_ID)).resolves.toBe(
      'opened',
    );
    expect(built.actions).toEqual([
      {
        kind: 'training-morning',
        painId: PAIN_ID,
        sessionId: SESSION_ID,
        value: 'worse',
        at: '2026-12-31T07:20:00.000Z',
      },
    ]);
    expect(built.dismissed).toEqual([NOTIFICATION_ID]);
    expect(built.painsOpened).toEqual([
      { reason: 'pains-morning', sessionId: SESSION_ID, painIds: [PAIN_ID], answer: 'worse' },
    ]);
  });

  it('« Moins bien » : la réponse est confiée avant que la discussion ne s’ouvre', async () => {
    const order: string[] = [];
    const built = deps();
    const recording: RespondDeps = {
      ...built,
      act: () => (order.push('act'), Promise.resolve()),
      openPainsMorning: () => (order.push('open'), Promise.resolve()),
    };
    await respondToData(morningData, 'worse', recording, NOTIFICATION_ID);
    expect(order).toEqual(['act', 'open']);
  });

  it('le corps ouvre la discussion des douleurs avec Murphy, sans rien envoyer (#528)', async () => {
    const built = deps();
    await expect(respondToData(morningData, null, built, NOTIFICATION_ID)).resolves.toBe('opened');
    // Refermée : un « Moins bien » pressé ensuite ne lancerait pas un second tour.
    expect(built.dismissed).toEqual([NOTIFICATION_ID]);
    expect(built.painsOpened).toEqual([
      { reason: 'pains-morning', sessionId: SESSION_ID, painIds: [PAIN_ID] },
    ]);
    expect(built.opened).toBe(0);
    expect(built.actions).toEqual([]);
  });

  it('la tâche d’arrière-plan laisse « Moins bien » à l’appli, qu’il ouvre, et prend les autres', () => {
    const payload = (actionIdentifier: string) => ({
      actionIdentifier,
      notification: {
        request: { identifier: NOTIFICATION_ID, content: { data: morningData } },
      },
    });
    expect(responseOfTask(payload('worse'))).toBeUndefined();
    expect(responseOfTask(payload('better'))?.actionIdentifier).toBe('better');
    expect(responseOfTask(payload('same'))?.actionIdentifier).toBe('same');
  });

  it('des données incomplètes ne font rien', async () => {
    const built = deps();
    await expect(
      respondToData({ murphy: 'training-morning', painId: PAIN_ID }, 'same', built),
    ).resolves.toBe('ignored');
    await expect(
      respondToData(
        { murphy: 'training-morning', painIds: [], sessionId: SESSION_ID },
        'same',
        built,
      ),
    ).resolves.toBe('ignored');
    await expect(
      respondToData(
        { murphy: 'training-morning', painIds: [PAIN_ID, 3], sessionId: SESSION_ID },
        'same',
        built,
      ),
    ).resolves.toBe('ignored');
    expect(built.actions).toEqual([]);
  });

  describe('une seule notification pour toutes les douleurs de la séance (#435)', () => {
    const BACK_ID = '88888888-8888-4888-8888-888888888888';
    const grouped = {
      murphy: 'training-morning',
      painIds: [PAIN_ID, BACK_ID],
      sessionId: SESSION_ID,
    };

    it('un bouton donne la même réponse à chaque douleur, en un seul envoi groupé', async () => {
      const batches: (QueuedAction | QueuedAction[])[] = [];
      const built = deps();
      const recording: RespondDeps = {
        ...built,
        act: (actions) => (batches.push(actions), Promise.resolve()),
      };
      await expect(respondToData(grouped, 'worse', recording, NOTIFICATION_ID)).resolves.toBe(
        'opened',
      );
      const answer = (painId: string) => ({
        kind: 'training-morning',
        painId,
        sessionId: SESSION_ID,
        value: 'worse',
        at: '2026-12-31T07:20:00.000Z',
      });
      // Un seul appel : toutes les réponses sont mises en file ensemble, avant le moindre envoi.
      expect(batches).toEqual([[answer(PAIN_ID), answer(BACK_ID)]]);
      expect(built.dismissed).toEqual([NOTIFICATION_ID]);
      expect(built.painsOpened).toEqual([
        {
          reason: 'pains-morning',
          sessionId: SESSION_ID,
          painIds: [PAIN_ID, BACK_ID],
          answer: 'worse',
        },
      ]);
    });

    it('le corps ouvre la discussion de toutes les douleurs, sans rien envoyer', async () => {
      const built = deps();
      await expect(respondToData(grouped, null, built)).resolves.toBe('opened');
      expect(built.painsOpened).toEqual([
        { reason: 'pains-morning', sessionId: SESSION_ID, painIds: [PAIN_ID, BACK_ID] },
      ]);
      expect(built.actions).toEqual([]);
    });
  });
});

describe('toucher la notification du bilan de la semaine (#336)', () => {
  const reviewData = { murphy: 'training-review', weekday: 0, time: '19:00' };

  it('ouvre le bilan, et attend qu’il soit lancé', async () => {
    const built = deps();
    let reviews = 0;
    built.openWeekReview = () => {
      reviews += 1;
      return Promise.resolve();
    };
    await expect(
      respondToData(reviewData, 'expo.modules.notifications.actions.DEFAULT', built),
    ).resolves.toBe('opened');
    expect(reviews).toBe(1);
    expect(built.opened).toBe(0);
    expect(built.painsOpened).toEqual([]);
    expect(built.actions).toEqual([]);
  });

  it('sans ouverture du bilan branchée, ne fait rien', async () => {
    await expect(respondToData(reviewData, null, deps())).resolves.toBe('ignored');
  });
});

describe('toucher la notification du briefing du matin (#386)', () => {
  const briefingData = { murphy: 'briefing', time: '07:30' };

  it('ouvre le briefing du jour, et attend qu’il soit ouvert', async () => {
    const built = deps();
    let briefings = 0;
    built.openBriefing = () => {
      briefings += 1;
      return Promise.resolve();
    };
    await expect(
      respondToData(briefingData, 'expo.modules.notifications.actions.DEFAULT', built),
    ).resolves.toBe('opened');
    expect(briefings).toBe(1);
    expect(built.opened).toBe(0);
    expect(built.painsOpened).toEqual([]);
    expect(built.actions).toEqual([]);
  });

  it('sans ouverture du briefing branchée, ne fait rien', async () => {
    await expect(respondToData(briefingData, null, deps())).resolves.toBe('ignored');
  });
});

describe('toucher la notification des mails importants (#443)', () => {
  const BATCH_ID = '8c1d6e4f-3a2b-4d9c-8e7f-2b3c4d5e6f70';
  const mailData = { murphy: 'mail', batchId: BATCH_ID };

  it('ouvre la discussion du lot, et attend qu’elle soit ouverte', async () => {
    const built = deps();
    const batches: string[] = [];
    let finishOpening: () => void = () => undefined;
    built.openMailAlerts = (batchId) => {
      batches.push(batchId);
      return new Promise((resolve) => {
        finishOpening = resolve;
      });
    };
    let answered = false;
    const answer = respondToData(
      mailData,
      'expo.modules.notifications.actions.DEFAULT',
      built,
    ).then((result) => {
      answered = true;
      return result;
    });
    await Promise.resolve();
    expect(answered).toBe(false);
    finishOpening();
    await expect(answer).resolves.toBe('opened');
    expect(batches).toEqual([BATCH_ID]);
    expect(built.opened).toBe(0);
    expect(built.actions).toEqual([]);
  });

  it('ignore un lot dont l’identifiant n’est pas un uuid', async () => {
    const built = deps();
    const batches: string[] = [];
    built.openMailAlerts = (batchId) => {
      batches.push(batchId);
      return Promise.resolve();
    };
    await expect(
      respondToData({ murphy: 'mail', batchId: '../conversations' }, null, built),
    ).resolves.toBe('ignored');
    await expect(respondToData({ murphy: 'mail' }, null, built)).resolves.toBe('ignored');
    expect(batches).toEqual([]);
  });

  it('sans ouverture branchée, ne fait rien', async () => {
    await expect(respondToData(mailData, null, deps())).resolves.toBe('ignored');
  });

  it('l’accès Google expiré ouvre Réglages › Google', async () => {
    const built = deps();
    let opened = 0;
    built.openGoogleSettings = () => {
      opened += 1;
    };
    await expect(respondToData({ murphy: 'google-expired' }, null, built)).resolves.toBe('opened');
    expect(opened).toBe(1);
  });
});

describe('toucher la notification d’une mise à jour prête (#509)', () => {
  const updateData = { murphy: 'app-update', versionCode: 262 };

  function withOpener() {
    const built = deps();
    let opened = 0;
    built.openAppUpdate = () => {
      opened += 1;
      return Promise.resolve();
    };
    return {
      built,
      get opened() {
        return opened;
      },
    };
  }

  it('le corps ouvre l’installation', async () => {
    const touched = withOpener();
    await expect(
      respondToData(
        updateData,
        'expo.modules.notifications.actions.DEFAULT',
        touched.built,
        NOTIFICATION_ID,
      ),
    ).resolves.toBe('opened');
    expect(touched.opened).toBe(1);
  });

  it('« Installer » ouvre l’installation et ferme la notification', async () => {
    const touched = withOpener();
    await expect(
      respondToData(updateData, 'install', touched.built, NOTIFICATION_ID),
    ).resolves.toBe('opened');
    expect(touched.opened).toBe(1);
    expect(touched.built.dismissed).toEqual([NOTIFICATION_ID]);
  });

  it('« Plus tard » ferme la notification, sans rien ouvrir ni envoyer', async () => {
    const touched = withOpener();
    await expect(respondToData(updateData, 'later', touched.built, NOTIFICATION_ID)).resolves.toBe(
      'acted',
    );
    expect(touched.opened).toBe(0);
    expect(touched.built.dismissed).toEqual([NOTIFICATION_ID]);
    expect(touched.built.actions).toEqual([]);
  });

  it('sans ouverture branchée, ne fait rien', async () => {
    await expect(respondToData(updateData, null, deps())).resolves.toBe('ignored');
  });

  it('la tâche d’arrière-plan laisse « Installer » à l’appli, qu’il ouvre, et prend « Plus tard »', () => {
    const payload = (actionIdentifier: string) => ({
      actionIdentifier,
      notification: {
        request: { identifier: NOTIFICATION_ID, content: { data: updateData } },
      },
    });
    expect(responseOfTask(payload('install'))).toBeUndefined();
    expect(responseOfTask(payload('later'))?.actionIdentifier).toBe('later');
  });
});

describe('toucher les notifications de la Cuisine (#602)', () => {
  const RECIPE_ID = '00000001-1111-4111-8111-111111111111';
  const prepareData = {
    murphy: 'meals-prepare',
    start: '2027-01-04',
    at: 1,
    title: 'Je te prépare la semaine ?',
    body: 'Rien n’est prévu du 4 au 10 janvier.',
  };
  const tonightData = {
    murphy: 'meals-tonight',
    date: '2027-01-05',
    recipeId: RECIPE_ID,
    servings: 4,
    at: 1,
    title: 'Ce soir : Curry de poulet',
    body: '35 min, 4 parts.',
  };

  function withMeals() {
    const built = deps();
    const calls: unknown[][] = [];
    built.openMealsPrepare = (start) => {
      calls.push(['propose', start]);
    };
    built.snoozeMealsPrepare = (prepare) => {
      calls.push(['later', prepare]);
      return Promise.resolve();
    };
    built.openCooking = (recipeId, servings) => {
      calls.push(['cook', recipeId, servings]);
    };
    built.openMealsWeek = () => {
      calls.push(['week']);
    };
    return { built, calls };
  }

  it.each([
    ['le corps', 'expo.modules.notifications.actions.DEFAULT'],
    ['« Proposer »', 'meals-propose'],
  ])(
    '« Je te prépare la semaine ? » : %s ouvre la discussion avec la demande prête, et la referme',
    async (_case, action) => {
      const { built, calls } = withMeals();
      await expect(respondToData(prepareData, action, built, NOTIFICATION_ID)).resolves.toBe(
        'opened',
      );
      expect(calls).toEqual([['propose', '2027-01-04']]);
      expect(built.dismissed).toEqual([NOTIFICATION_ID]);
    },
  );

  it('« Plus tard » la décale, la referme, sans rien ouvrir ni envoyer', async () => {
    const { built, calls } = withMeals();
    await expect(respondToData(prepareData, 'meals-later', built, NOTIFICATION_ID)).resolves.toBe(
      'acted',
    );
    expect(calls).toEqual([
      [
        'later',
        {
          start: '2027-01-04',
          title: 'Je te prépare la semaine ?',
          body: 'Rien n’est prévu du 4 au 10 janvier.',
        },
      ],
    ]);
    expect(built.dismissed).toEqual([NOTIFICATION_ID]);
    expect(built.actions).toEqual([]);
  });

  it.each([
    ['le corps', 'expo.modules.notifications.actions.DEFAULT'],
    ['« Cuisiner »', 'meals-cook'],
  ])('« Ce soir : … » : %s ouvre le mode cuisine avec les parts', async (_case, action) => {
    const { built, calls } = withMeals();
    await expect(respondToData(tonightData, action, built, NOTIFICATION_ID)).resolves.toBe(
      'opened',
    );
    expect(calls).toEqual([['cook', RECIPE_ID, 4]]);
    expect(built.dismissed).toEqual([NOTIFICATION_ID]);
  });

  it('« Voir la semaine » ouvre l’onglet Semaine', async () => {
    const { built, calls } = withMeals();
    await expect(respondToData(tonightData, 'meals-week', built, NOTIFICATION_ID)).resolves.toBe(
      'opened',
    );
    expect(calls).toEqual([['week']]);
  });

  it('des données abîmées ne font rien', async () => {
    const { built, calls } = withMeals();
    await expect(respondToData({ ...prepareData, start: 'demain' }, null, built)).resolves.toBe(
      'ignored',
    );
    await expect(respondToData({ ...tonightData, recipeId: '../x' }, null, built)).resolves.toBe(
      'ignored',
    );
    await expect(respondToData({ ...tonightData, servings: 0 }, null, built)).resolves.toBe(
      'ignored',
    );
    expect(calls).toEqual([]);
  });

  it('sans ouverture branchée, ne fait rien', async () => {
    await expect(respondToData(prepareData, null, deps())).resolves.toBe('ignored');
    await expect(respondToData(tonightData, null, deps())).resolves.toBe('ignored');
  });

  it('la tâche d’arrière-plan prend « Plus tard », et laisse à l’appli ce qui l’ouvre', () => {
    const payload = (actionIdentifier: string, data: unknown) => ({
      actionIdentifier,
      notification: { request: { identifier: NOTIFICATION_ID, content: { data } } },
    });
    expect(responseOfTask(payload('meals-later', prepareData))?.actionIdentifier).toBe(
      'meals-later',
    );
    expect(responseOfTask(payload('meals-propose', prepareData))).toBeUndefined();
    expect(responseOfTask(payload('meals-cook', tonightData))).toBeUndefined();
    expect(responseOfTask(payload('meals-week', tonightData))).toBeUndefined();
  });
});
