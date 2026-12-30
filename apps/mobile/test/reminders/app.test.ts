import * as ExpoNotifications from 'expo-notifications';
import { router } from 'expo-router';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { expoNotificationsMemory, resetExpoNotifications } from '../expoNotificationsStandIn';
import { expoTaskManagerMemory } from '../expoTaskManagerStandIn';

// La tâche des boutons est définie au chargement de l'entrée de l'appli (`index.ts` la charge
// avant le routeur) : le module de la tâche est chargé ici, comme le ferait le point d'entrée.
import '../../src/reminders/task';

import {
  handleInitialResponse,
  remindersSyncDeps,
  respondDeps,
  queuedTrainingFeedback,
  queuedTrainingSets,
  scheduleTrainingNextMorning,
  sendTrainingFeedback,
  sendTrainingSet,
  setBriefingOpener,
  setSessionDoneOpener,
  setPainsMorningOpener,
  startReminders,
  setWeekReviewOpener,
  stopTimer,
  SYNC_WAIT_MS,
  syncAppReminders,
  syncBriefing,
  syncMeals,
  syncTrainingReview,
} from '../../src/reminders/app';
import { askReminderPermissions } from '../../src/reminders/sync';
import { respondToResponse } from '../../src/reminders/respond';
import { useRemindersPermission } from '../../src/reminders/state';
import { useSettingsStore } from '../../src/settings/store';
import { reminderCardsStore } from '../../src/state/reminderCards';
import { Alert, AppState } from 'react-native';
import {
  activeProgram,
  knee,
  noProgram,
  profile,
  SQUAT_ROW_ID,
  squatSetDone,
  wednesdayGym,
} from '../trainingFixtures';
import { weekCopy } from '../../src/training/weekCopy';
import { useTrainingQueueStore } from '../../src/state/trainingQueue';
import { resetSecureStore, secureStoreData, seedSettings } from '../secureStore';
import { useSharedFilesStore } from '../../src/share/store';
import { notifyMealsChanged } from '../../src/state/mealsRefresh';
import { DEFAULT_MEAL_SETTINGS, type MealSettings, type MealWeek } from '@murphy/shared';
import { recipeSlot } from '../mealsFixtures';
import { recipe } from '../recipesFixtures';

/**
 * L'appli reliée au vrai client et au vrai stockage : le module `expo-notifications` est la
 * doublure du preset (ce que l'appli demande est enregistré), le client des routes parle à un
 * serveur simulé que chaque test règle.
 */

const REMINDER_ID = '11111111-1111-4111-8111-111111111111';
const TIMER_ID = '22222222-2222-4222-8222-222222222222';
const OCCURRENCE = '2026-12-20T17:30:00.000Z';

const reminder = {
  id: REMINDER_ID,
  text: 'Appeler le garage',
  dueAt: OCCURRENCE,
  timeZone: 'Europe/Paris',
  repeat: { kind: 'none' },
  status: 'active',
  doneAt: null,
  seriesTime: '18:30',
};

const timer = {
  id: TIMER_ID,
  label: 'Pâtes',
  endsAt: '2026-12-20T18:12:00.000Z',
  status: 'running',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

interface Call {
  url: string;
  init: RequestInit;
}

const seen: Call[] = [];
let mockRoute: (call: Call) => Promise<Response> = () =>
  Promise.reject(new TypeError('Le serveur est injoignable'));

/** Règle le serveur simulé pour ce test ; chaque appel est enregistré. */
function serve(handler: (call: Call) => Promise<Response>): void {
  mockRoute = (call) => {
    seen.push(call);
    return handler(call);
  };
}

/** L'injoignable, par défaut. */
function offline(): void {
  mockRoute = () => Promise.reject(new TypeError('Le serveur est injoignable'));
}

jest.mock('../../src/api', () => {
  const { createRemindersClient } =
    jest.requireActual<typeof import('../../src/api/reminders')>('../../src/api/reminders');
  const { useSettingsStore } = jest.requireActual<typeof import('../../src/settings/store')>(
    '../../src/settings/store',
  );
  const { createTrainingClient } =
    jest.requireActual<typeof import('../../src/api/training')>('../../src/api/training');
  const { createBriefingClient } =
    jest.requireActual<typeof import('../../src/api/briefing')>('../../src/api/briefing');
  const { createMealsClient } =
    jest.requireActual<typeof import('../../src/api/meals')>('../../src/api/meals');
  const clientDeps = {
    // Comme le vrai client : les réglages viennent du store, lus à chaque demande. Le store
    // n'est pas chargé, la demande est crue hors ligne — c'est ce que la tâche doit éviter.
    getSettings: () => {
      const { settings } = useSettingsStore.getState();
      if (settings == null) throw new Error('Réglages absents.');
      return settings;
    },
    fetch: (input: unknown, init: RequestInit = {}) => mockRoute({ url: input as string, init }),
    timers: { setTimeout: () => 1, clearTimeout: () => undefined },
  };
  return {
    remindersApi: createRemindersClient(clientDeps),
    trainingApi: createTrainingClient(clientDeps),
    briefingApi: createBriefingClient(clientDeps),
    mealsApi: createMealsClient(clientDeps),
  };
});

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

beforeEach(() => {
  resetExpoNotifications();
  resetSecureStore();
  seen.length = 0;
  offline();
  (router.push as jest.Mock).mockClear();
  // Les réglages, comme au démarrage de l'appli : le layout racine les charge.
  seedSettings();
  useSettingsStore.getState().load();
});

/** Le chemin d'un appel, sans l'adresse du serveur. */
function pathOf(call: Call): string {
  return new URL(call.url).pathname;
}

/** Laisse les microtâches de la synchronisation se dérouler. */
async function flush(): Promise<void> {
  for (let index = 0; index < 10; index += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

// L'écouteur des touches est posé une seule fois par lancement : il est capté au démarrage pour
// les tests suivants (la mémoire de la doublure est vidée entre deux tests).
let responseListener: ((response: unknown) => void) | undefined;

// Les changements d'état de l'appli, pilotés à la main : l'implémentation réelle n'a pas
// d'abonnement utilisable sous Jest. L'abonnement est posé au démarrage, une fois par lancement.
const appStateChanges: ((state: string) => void)[] = [];
jest.spyOn(AppState, 'addEventListener').mockImplementation((type, handler) => {
  if (type === 'change') appStateChanges.push(handler as (state: string) => void);
  return { remove: () => undefined };
});

/** L'appli passe à cet état : chaque abonné l'apprend, comme sur le téléphone. */
function appStateBecomes(state: string): void {
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: state });
  for (const handler of appStateChanges) handler(state);
}

describe('le démarrage des rappels', () => {
  it('crée les canaux et les catégories, et écoute les touches', async () => {
    // Une sonnerie de fin de série restée d'un lancement tué en pleine série (#407), et un rappel.
    await ExpoNotifications.scheduleNotificationAsync({
      identifier: 'training-work',
      content: { title: 'Gainage : série 1 finie', body: '', data: { murphy: 'training-work' } },
      trigger: null,
    });
    await ExpoNotifications.scheduleNotificationAsync({
      identifier: 'other',
      content: { title: 'Autre', body: '', data: { murphy: 'reminder' } },
      trigger: null,
    });
    startReminders();
    await flush();
    expect([...expoNotificationsMemory.channels.keys()]).toContain('rappels');
    expect(expoNotificationsMemory.categories.has('rappel')).toBe(true);
    expect(expoNotificationsMemory.categories.get('minuteur')).toEqual([
      { identifier: 'stop', buttonTitle: 'Arrêter', options: { opensAppToForeground: false } },
    ]);
    // « Moins bien » ouvre l'appli : la discussion des douleurs suit sa réponse (#528).
    expect(expoNotificationsMemory.categories.get('lendemain')).toEqual([
      { identifier: 'better', buttonTitle: 'Mieux', options: { opensAppToForeground: false } },
      { identifier: 'same', buttonTitle: 'Pareil', options: { opensAppToForeground: false } },
      { identifier: 'worse', buttonTitle: 'Moins bien', options: { opensAppToForeground: true } },
    ]);
    expect(expoNotificationsMemory.handler).not.toBeNull();
    // Aucun minuteur ne vit au démarrage : la sonnerie orpheline part, le reste demeure.
    expect(
      [...expoNotificationsMemory.scheduled.values()].map(
        (request) => (request.content as { data: { murphy: string } }).data.murphy,
      ),
    ).toEqual(['reminder']);
    expect(expoNotificationsMemory.responses.some((one) => 'listener' in (one as object))).toBe(
      true,
    );
    // La tâche des boutons est enregistrée : Android la déclenche même quand l'appli est tuée.
    expect(expoNotificationsMemory.registeredTasks).toContain('murphy-reminders-response');
    responseListener = (
      expoNotificationsMemory.responses.find((one) => 'listener' in (one as object)) as {
        listener: (response: unknown) => void;
      }
    ).listener;
    // Le démarrage est unique : un second appel ne redemande rien.
    startReminders();
    expect(expoNotificationsMemory.channels.size).toBeLessThanOrEqual(3);
  });

  // Avant tout appel à `handleInitialResponse` du fichier : c'est lui qui dit les écrans prêts.
  it('avant que les écrans soient prêts, le toucher du corps attend la réponse initiale (#434)', async () => {
    const listener = responseListener;
    if (listener === undefined) throw new Error('écouteur manquant');
    const response = {
      actionIdentifier: ExpoNotifications.DEFAULT_ACTION_IDENTIFIER,
      notification: {
        date: 1_766_210_000_000,
        request: {
          identifier: 'scheduled-1',
          content: { data: { murphy: 'timer', timerId: TIMER_ID } },
        },
      },
    };
    // Appli lancée par le toucher : l'écouteur l'entend avant que le routeur ne soit monté, la
    // navigation ne peut pas encore partir. Le retour au premier plan non plus n'y touche pas.
    Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'background' });
    const spy = jest
      .spyOn(ExpoNotifications, 'getLastNotificationResponse')
      .mockReturnValue(response as never);
    try {
      listener(response);
      appStateBecomes('active');
      await flush();
      expect(router.push).not.toHaveBeenCalled();
      expect(expoNotificationsMemory.clearedLastResponse).toBe(false);
      // Les écrans prêts, la réponse initiale le traite : il n'a pas été pris pour déjà vu.
      handleInitialResponse();
      await flush();
      expect(router.push).toHaveBeenCalledTimes(1);
      expect(router.push).toHaveBeenCalledWith('/reminders');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('un report pressé sur une notification', () => {
  // L'occurrence reportée par le serveur, toujours à venir (la synchronisation ne programme rien
  // de passé, et une date figée finirait par l'être), et loin de la sonnerie de secours à
  // maintenant + 10 min : les tests voient laquelle des deux reste programmée.
  const snoozedDue = new Date(Date.now() + 30 * 60_000).toISOString();

  it('en ligne : envoyé au serveur, puis la synchronisation programme la nouvelle occurrence', async () => {
    const reportée = { ...reminder, dueAt: snoozedDue };
    serve(({ url }) => {
      if (new URL(url).pathname === '/reminders') {
        return Promise.resolve(json({ reminders: [reportée] }));
      }
      if (new URL(url).pathname === '/timers') return Promise.resolve(json({ timers: [] }));
      if (new URL(url).pathname.endsWith('/snooze')) return Promise.resolve(json(reportée));
      throw new Error(`route inattendue : ${url}`);
    });
    await respondDeps().act(
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 10, dueAt: OCCURRENCE },
      { title: 'Appeler le garage' },
    );
    await flush();
    expect(seen.map(pathOf)).toEqual([`/reminders/${REMINDER_ID}/snooze`, '/reminders', '/timers']);
    // La sonnerie de secours n'a pas été programmée : le serveur a répondu, et la synchronisation
    // a remplacé l'occurrence passée par la reportée.
    expect(
      [...expoNotificationsMemory.scheduled.values()].map((one) => {
        const data = (one as { content: { data: Record<string, string> } }).content.data;
        return data['dueAt'];
      }),
    ).toEqual([snoozedDue]);
  });

  it('hors ligne : mis en file, et une sonnerie de secours à maintenant + 10 min', async () => {
    offline();
    const before = Date.now();
    await respondDeps().act(
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 10, dueAt: OCCURRENCE },
      { title: 'Appeler le garage' },
    );
    const standIn = [...expoNotificationsMemory.scheduled.values()][0] as unknown as {
      trigger: { date: number; channelId: string };
      content: { title: string; body: string; data: Record<string, string> };
    };
    expect(standIn.trigger.channelId).toBe('rappels');
    // À maintenant + 10 minutes, à une seconde près.
    expect(standIn.trigger.date).toBeGreaterThanOrEqual(before + 10 * 60_000);
    expect(standIn.trigger.date).toBeLessThanOrEqual(Date.now() + 10 * 60_000 + 1_000);
    expect(standIn.content.title).toBe('Appeler le garage');
    expect(standIn.content.data).toEqual(
      expect.objectContaining({ murphy: 'reminder', reminderId: REMINDER_ID }),
    );
    const queue = JSON.parse(secureStoreData.get('murphy.reminders.queue') ?? '[]') as unknown[];
    expect(queue).toHaveLength(1);
  });

  it('en ligne : la sonnerie de secours est programmée avant toute synchronisation', async () => {
    const reportée = { ...reminder, dueAt: snoozedDue };
    // La lecture du serveur note ce qui est déjà programmé à ce moment : la sonnerie de secours
    // doit y être, pour sonner même si l'appli meurt avant la fin de la synchronisation.
    let programméesÀLaLecture = -1;
    serve(({ url }) => {
      if (new URL(url).pathname === '/reminders') {
        programméesÀLaLecture = expoNotificationsMemory.scheduled.size;
        return Promise.resolve(json({ reminders: [reportée] }));
      }
      if (new URL(url).pathname === '/timers') return Promise.resolve(json({ timers: [] }));
      if (new URL(url).pathname.endsWith('/snooze')) return Promise.resolve(json(reportée));
      throw new Error(`route inattendue : ${url}`);
    });
    await respondDeps().act(
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 10, dueAt: OCCURRENCE },
      { title: 'Appeler le garage' },
    );
    await flush();
    expect(programméesÀLaLecture).toBe(1);
    // La synchronisation a fini par remplacer la secours par l'occurrence du serveur.
    const restantes = [...expoNotificationsMemory.scheduled.values()].map((one) => {
      const data = (one as { content: { data: Record<string, string> } }).content.data;
      return data['dueAt'];
    });
    expect(restantes).toEqual([snoozedDue]);
  });

  it('la synchronisation suivante remplace la sonnerie de secours par l’occurrence du serveur', async () => {
    // La sonnerie de secours d'un report hors ligne porte la clé de son occurrence.
    await respondDeps().act(
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 10, dueAt: OCCURRENCE },
      { title: 'Appeler le garage' },
    );
    // Le serveur redevient joignable, et place l'occurrence reportée ailleurs.
    const reportée = { ...reminder, dueAt: snoozedDue };
    serve(({ url }) => {
      if (new URL(url).pathname === '/reminders') {
        return Promise.resolve(json({ reminders: [reportée] }));
      }
      if (new URL(url).pathname === '/timers') return Promise.resolve(json({ timers: [] }));
      if (new URL(url).pathname.endsWith('/snooze')) return Promise.resolve(json(reportée));
      throw new Error(`route inattendue : ${url}`);
    });
    await syncAppReminders();
    const restantes = [...expoNotificationsMemory.scheduled.values()].map((one) => {
      const data = (one as { content: { data: Record<string, string> } }).content.data;
      return data['dueAt'];
    });
    // La sonnerie de secours est partie ; l'occurrence du serveur est là.
    expect(restantes).toEqual([snoozedDue]);
  });
});

describe('la réponse initiale, appli ouverte par une notification', () => {
  it('traite la touche qui a ouvert l’appli', async () => {
    serve(({ url }) => {
      const path = new URL(url).pathname;
      if (path === `/timers/${TIMER_ID}/cancel`) {
        return Promise.resolve(json({ ...timer, status: 'cancelled' }));
      }
      if (path === '/reminders') return Promise.resolve(json({ reminders: [] }));
      if (path === '/timers') return Promise.resolve(json({ timers: [] }));
      throw new Error(`route inattendue : ${url}`);
    });
    jest.spyOn(ExpoNotifications, 'getLastNotificationResponse').mockReturnValue({
      actionIdentifier: 'stop',
      notification: {
        request: {
          identifier: 'scheduled-1',
          content: { data: { murphy: 'timer', timerId: TIMER_ID } },
        },
      },
    } as never);
    handleInitialResponse();
    await flush();
    // L'arrêt, puis la synchronisation qu'il déclenche.
    expect(seen.map(pathOf)).toEqual([`/timers/${TIMER_ID}/cancel`, '/reminders', '/timers']);
    // Traité une fois : la réponse mémorisée est effacée après coup.
    expect(expoNotificationsMemory.clearedLastResponse).toBe(true);
  });

  it('sans réponse en mémoire, ne fait rien', () => {
    expect(() => {
      handleInitialResponse();
    }).not.toThrow();
    expect(seen).toEqual([]);
  });
});

describe('la synchronisation avalée par l’appli', () => {
  it('ne lève jamais, même quand le serveur est injoignable', async () => {
    await expect(syncAppReminders()).resolves.toBeUndefined();
  });

  it('après une réponse complète, relit le serveur et aligne les notifications', async () => {
    // L'horloge seule est figée avant le rappel et le minuteur : sans elle, le test casse dès que
    // l'heure réelle dépasse leurs dates.
    jest.useFakeTimers({
      now: new Date('2026-12-20T09:00:00.000Z'),
      doNotFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate',
        'nextTick',
        'queueMicrotask',
        'hrtime',
        'performance',
      ],
    });
    serve(({ url }) => {
      if (new URL(url).pathname === '/reminders') {
        return Promise.resolve(json({ reminders: [reminder] }));
      }
      if (new URL(url).pathname === '/timers') return Promise.resolve(json({ timers: [timer] }));
      throw new Error(`route inattendue : ${url}`);
    });
    await syncAppReminders();
    expect(seen.map(pathOf)).toEqual(['/reminders', '/timers']);
    expect(expoNotificationsMemory.scheduled.size).toBe(2);
    jest.useRealTimers();
  });
});

describe('les cartes des rappels dans la discussion (#283)', () => {
  it('se relisent après chaque synchronisation, même échouée', async () => {
    const refresh = jest.fn();
    reminderCardsStore.setState({ refresh });

    await syncAppReminders();

    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe('le câblage des alarmes exactes', () => {
  it('sur Android, passe par les fonctions d’alarme exacte du module, pas par celles des notifications', async () => {
    const deps = remindersSyncDeps('android');
    await deps.exactAlarm?.getPermissionsAsync();
    await deps.exactAlarm?.requestPermissionsAsync();
    // Les fonctions dédiées des alarmes exactes, pas un second passage par la boîte des
    // notifications.
    expect(expoNotificationsMemory.exactAlarmGets).toBe(1);
    expect(expoNotificationsMemory.exactAlarmRequests).toBe(1);
  });

  it('hors Android, aucune question d’alarme exacte : elles sont d’emblée accordées', () => {
    expect(remindersSyncDeps('ios').exactAlarm).toBeUndefined();
  });

  it('la demande explicite, notifications accordées, demande les alarmes exactes et dit l’état', async () => {
    // Android 14 : les notifications passent, les alarmes exactes sont refusées par défaut mais
    // la question reste possible — le bouton de la page Rappels la mène.
    jest
      .spyOn(ExpoNotifications, 'getPermissionsAsync')
      .mockResolvedValue({ granted: true, status: 'granted', canAskAgain: true } as never);
    jest
      .spyOn(ExpoNotifications, 'getExactAlarmPermissionsAsync')
      .mockResolvedValue({ granted: false, status: 'denied', canAskAgain: true } as never);
    const exactRequest = jest
      .spyOn(ExpoNotifications, 'requestExactAlarmPermissionsAsync')
      .mockResolvedValue({ granted: true, status: 'granted', canAskAgain: true } as never);
    await askReminderPermissions(remindersSyncDeps('android'), { explicit: true });
    expect(exactRequest).toHaveBeenCalledTimes(1);
    // La réponse de la demande est dite à qui suit l'état : la page retire sa ligne.
    expect(useRemindersPermission.getState().exactAlarm).toBe('granted');
  });
});

describe('les touches sur les notifications, via les dépendances de réponse', () => {
  it('« Arrêter » envoie l’arrêt du minuteur et referme la notification', async () => {
    serve(({ url }) => {
      const path = new URL(url).pathname;
      if (path === `/timers/${TIMER_ID}/cancel`) {
        return Promise.resolve(json({ ...timer, status: 'cancelled' }));
      }
      if (path === '/reminders') return Promise.resolve(json({ reminders: [] }));
      if (path === '/timers') return Promise.resolve(json({ timers: [] }));
      throw new Error(`route inattendue : ${url}`);
    });
    const deps = respondDeps();
    const dismissed: string[] = [];
    deps.dismiss = (id) => {
      dismissed.push(id);
      return Promise.resolve();
    };
    await respondToResponse(
      {
        actionIdentifier: 'stop',
        notification: {
          request: {
            identifier: 'scheduled-1',
            content: { data: { murphy: 'timer', timerId: TIMER_ID } },
          },
        },
      },
      deps,
    );
    await flush();
    // L'arrêt est envoyé, la notification refermée, puis la synchronisation suit.
    expect(seen.map(pathOf)).toEqual([`/timers/${TIMER_ID}/cancel`, '/reminders', '/timers']);
    expect(dismissed).toEqual(['scheduled-1']);
  });
});

/** Programme la sonnerie d'un minuteur, comme la synchronisation l'aurait fait. */
async function scheduleTimerRing(): Promise<void> {
  await ExpoNotifications.scheduleNotificationAsync({
    identifier: `timer:2:${TIMER_ID}`,
    content: {
      title: 'Pâtes',
      body: 'Minuteur terminé',
      data: { murphy: 'timer', timerId: TIMER_ID, v: '2' },
    },
    trigger: null,
  });
}

describe('« Arrêter » un minuteur depuis la page Rappels (#282)', () => {
  it('en ligne : l’arrêt part au serveur, la sonnerie est retirée, puis la synchronisation suit', async () => {
    serve(({ url }) => {
      const path = new URL(url).pathname;
      if (path === `/timers/${TIMER_ID}/cancel`) {
        return Promise.resolve(json({ ...timer, status: 'cancelled' }));
      }
      if (path === '/reminders') return Promise.resolve(json({ reminders: [] }));
      if (path === '/timers') return Promise.resolve(json({ timers: [] }));
      throw new Error(`route inattendue : ${url}`);
    });
    await scheduleTimerRing();

    await expect(stopTimer(TIMER_ID)).resolves.toBe('sent');
    await flush();

    expect(seen.map(pathOf)).toEqual([`/timers/${TIMER_ID}/cancel`, '/reminders', '/timers']);
    expect(expoNotificationsMemory.scheduled.size).toBe(0);
  });

  // Le serveur a pris l'arrêt : un téléphone qui refuse de lire ou de retirer ses sonneries (les
  // notifications refusées, par exemple) ne le fait pas passer pour un échec « hors ligne ».
  it.each([
    ['la lecture des sonneries', 'getAllScheduledNotificationsAsync'],
    ['le retrait de la sonnerie', 'cancelScheduledNotificationAsync'],
  ] as const)('%s échoue : l’arrêt reste envoyé, rien en file', async (_what, method) => {
    serve(({ url }) => {
      const path = new URL(url).pathname;
      if (path === `/timers/${TIMER_ID}/cancel`) {
        return Promise.resolve(json({ ...timer, status: 'cancelled' }));
      }
      if (path === '/reminders') return Promise.resolve(json({ reminders: [] }));
      if (path === '/timers') return Promise.resolve(json({ timers: [] }));
      throw new Error(`route inattendue : ${url}`);
    });
    await scheduleTimerRing();
    const spy = jest
      .spyOn(ExpoNotifications, method)
      .mockRejectedValueOnce(new Error('notifications refusées'));

    try {
      await expect(stopTimer(TIMER_ID)).resolves.toBe('sent');
      await flush();
    } finally {
      spy.mockRestore();
    }

    const queue = JSON.parse(secureStoreData.get('murphy.reminders.queue') ?? '[]') as unknown[];
    expect(queue).toEqual([]);
  });

  it('hors ligne : l’arrêt attend dans la file, et le téléphone ne sonne déjà plus', async () => {
    offline();
    await scheduleTimerRing();

    await expect(stopTimer(TIMER_ID)).resolves.toBe('queued');
    await flush();

    const queue = JSON.parse(secureStoreData.get('murphy.reminders.queue') ?? '[]') as unknown[];
    expect(queue).toEqual([expect.objectContaining({ kind: 'timer-cancel', timerId: TIMER_ID })]);
    expect(expoNotificationsMemory.scheduled.size).toBe(0);
  });
});

describe('la notification du lendemain matin (#335)', () => {
  const PAIN_ID = '77777777-7777-4777-8777-777777777777';
  const SESSION_ID = '44444444-4444-4444-8444-444444444444';
  const morning = (actionIdentifier: string) => ({
    actionIdentifier,
    notification: {
      request: {
        identifier: `scheduled-${actionIdentifier}`,
        content: { data: { murphy: 'training-morning', painId: PAIN_ID, sessionId: SESSION_ID } },
      },
    },
  });

  it('« Moins bien » hors ligne : la réponse attend dans la file, la notification se referme', async () => {
    const deps = respondDeps();
    const dismissed: string[] = [];
    deps.dismiss = (id) => {
      dismissed.push(id);
      return Promise.resolve();
    };
    await respondToResponse(morning('worse'), deps);
    const queue = JSON.parse(secureStoreData.get('murphy.reminders.queue') ?? '[]') as unknown[];
    expect(queue).toEqual([
      expect.objectContaining({
        kind: 'training-morning',
        painId: PAIN_ID,
        sessionId: SESSION_ID,
        value: 'worse',
      }),
    ]);
    expect(dismissed).toEqual(['scheduled-worse']);
  });

  afterEach(() => {
    setPainsMorningOpener(undefined);
  });

  it('le corps ouvre la discussion des douleurs avec Murphy, pas l’Entraînement (#528)', async () => {
    const opener = jest.fn(() =>
      Promise.resolve({
        ok: true as const,
        conversationId: '0b6c1a3e-5f2d-4c8a-9e7b-1d2f3a4b5c6d',
      }),
    );
    setPainsMorningOpener(opener);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await respondToResponse(morning(ExpoNotifications.DEFAULT_ACTION_IDENTIFIER), respondDeps());
    expect(opener).toHaveBeenCalledWith({
      reason: 'pains-morning',
      sessionId: SESSION_ID,
      painIds: [PAIN_ID],
    });
    expect(router.push).not.toHaveBeenCalledWith('/training');
    expect(alert).not.toHaveBeenCalled();
  });

  it('« Moins bien » met la réponse en file, puis ouvre la discussion qui le sait (#528)', async () => {
    const opener = jest.fn(() => Promise.resolve({ ok: false as const, message: 'x' }));
    setPainsMorningOpener(opener);
    jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const deps = respondDeps();
    deps.dismiss = () => Promise.resolve();
    await respondToResponse(morning('worse'), deps);
    expect(JSON.parse(secureStoreData.get('murphy.reminders.queue') ?? '[]')).toEqual([
      expect.objectContaining({ kind: 'training-morning', value: 'worse' }),
    ]);
    expect(opener).toHaveBeenCalledWith({
      reason: 'pains-morning',
      sessionId: SESSION_ID,
      painIds: [PAIN_ID],
      answer: 'worse',
    });
  });

  it.each([
    ['sans réseau', 'Murphy est injoignable.'],
    ['refusé par le serveur', 'Murphy a déjà répondu.'],
  ])('%s : le message est dit, rien ne plante (#528)', async (_case, message) => {
    setPainsMorningOpener(() => Promise.resolve({ ok: false, message }));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await expect(
      respondToResponse(morning(ExpoNotifications.DEFAULT_ACTION_IDENTIFIER), respondDeps()),
    ).resolves.toBe('opened');
    expect(alert).toHaveBeenCalledWith('Douleurs du matin', message);
  });

  it('une ouverture qui lève est dite aussi, sans planter (#528)', async () => {
    setPainsMorningOpener(() => Promise.reject(new Error('boum')));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await expect(
      respondToResponse(morning(ExpoNotifications.DEFAULT_ACTION_IDENTIFIER), respondDeps()),
    ).resolves.toBe('opened');
    expect(alert).toHaveBeenCalledWith(
      'Douleurs du matin',
      'Murphy n’a pas pu ouvrir la discussion.',
    );
  });

  describe('une seule notification pour toutes les douleurs de la séance (#435)', () => {
    const BACK_ID = '88888888-8888-4888-8888-888888888888';
    const grouped = (actionIdentifier: string) => ({
      actionIdentifier,
      notification: {
        request: {
          identifier: `next-morning:${SESSION_ID}`,
          content: {
            data: {
              murphy: 'training-morning',
              painIds: [PAIN_ID, BACK_ID],
              sessionId: SESSION_ID,
            },
          },
        },
      },
    });

    it('« Mieux » en ligne : une réponse par douleur, la même, puis une seule synchronisation', async () => {
      const bodies: unknown[] = [];
      serve(({ url, init }) => {
        const path = new URL(url).pathname;
        if (path === '/training/next-morning') {
          const body = JSON.parse(init.body as string) as { painId: string; at: string };
          bodies.push(body);
          return Promise.resolve(
            json({
              id: 'a1b2c3d4-0000-4000-b000-000000000009',
              painId: body.painId,
              at: body.at,
              moment: 'next_morning',
              value: 'better',
              sessionId: SESSION_ID,
            }),
          );
        }
        if (path === '/reminders') return Promise.resolve(json({ reminders: [] }));
        if (path === '/timers') return Promise.resolve(json({ timers: [] }));
        throw new Error(`route inattendue : ${url}`);
      });
      await respondToResponse(grouped('better'), respondDeps());
      expect(seen.map(pathOf)).toEqual([
        '/training/next-morning',
        '/training/next-morning',
        '/reminders',
        '/timers',
      ]);
      expect(bodies).toEqual([
        expect.objectContaining({ painId: PAIN_ID, sessionId: SESSION_ID, value: 'better' }),
        expect.objectContaining({ painId: BACK_ID, sessionId: SESSION_ID, value: 'better' }),
      ]);
      expect(JSON.parse(secureStoreData.get('murphy.reminders.queue') ?? '[]')).toEqual([]);
      expect(expoNotificationsMemory.responses).toContainEqual({
        dismissed: `next-morning:${SESSION_ID}`,
      });
    });

    it('« Pareil » hors ligne : toutes les réponses attendent dans la file, avec la même valeur', async () => {
      await respondToResponse(grouped('same'), respondDeps());
      const queue = JSON.parse(secureStoreData.get('murphy.reminders.queue') ?? '[]') as unknown[];
      expect(queue).toEqual([
        expect.objectContaining({ kind: 'training-morning', painId: PAIN_ID, value: 'same' }),
        expect.objectContaining({ kind: 'training-morning', painId: BACK_ID, value: 'same' }),
      ]);
    });

    it('toutes les réponses sont en file avant le premier envoi : une appli tuée n’en perd aucune', async () => {
      let queuedAtFirstSend: unknown[] = [];
      serve(({ url }) => {
        if (new URL(url).pathname === '/training/next-morning' && queuedAtFirstSend.length === 0) {
          queuedAtFirstSend = JSON.parse(
            secureStoreData.get('murphy.reminders.queue') ?? '[]',
          ) as unknown[];
        }
        return Promise.reject(new TypeError('Le serveur est injoignable'));
      });
      await respondToResponse(grouped('worse'), respondDeps());
      // L'ordre de la file importe peu : les deux réponses y sont, avec la même valeur.
      expect(queuedAtFirstSend).toHaveLength(2);
      expect(queuedAtFirstSend).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ painId: PAIN_ID, value: 'worse' }),
          expect.objectContaining({ painId: BACK_ID, value: 'worse' }),
        ]),
      );
    });
  });

  it('la programmation ne lève jamais : sans notification, le ressenti reste enregistré', async () => {
    const schedule = jest
      .spyOn(ExpoNotifications, 'scheduleNotificationAsync')
      .mockRejectedValueOnce(new Error('refusé'));
    await expect(
      scheduleTrainingNextMorning(
        { id: SESSION_ID, day: '2026-12-30', painsDuring: [{ painId: PAIN_ID, value: 3 }] },
        [{ id: PAIN_ID, zone: 'Genou droit' }],
      ),
    ).resolves.toBeUndefined();
    expect(schedule).toHaveBeenCalledTimes(1);
    schedule.mockRestore();
  });
});

describe('une même réponse n’est traitée qu’une fois', () => {
  it('vue par l’écouteur puis par la réponse initiale : l’action n’est envoyée qu’une fois', async () => {
    serve(({ url }) => {
      const path = new URL(url).pathname;
      if (path === `/timers/${TIMER_ID}/cancel`) {
        return Promise.resolve(json({ ...timer, status: 'cancelled' }));
      }
      if (path === '/reminders') return Promise.resolve(json({ reminders: [] }));
      if (path === '/timers') return Promise.resolve(json({ timers: [] }));
      throw new Error(`route inattendue : ${url}`);
    });
    const listener = responseListener;
    if (listener === undefined) throw new Error('écouteur manquant');
    Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
    const response = {
      actionIdentifier: 'stop',
      notification: {
        request: {
          identifier: 'scheduled-1',
          content: { data: { murphy: 'timer', timerId: TIMER_ID } },
        },
      },
    };
    listener(response);
    await flush();
    expect(seen.filter((call) => pathOf(call) === `/timers/${TIMER_ID}/cancel`)).toHaveLength(1);
    // La même réponse ressort par la réponse initiale (mémoire d'expo-notifications au
    // démarrage) : elle n'est pas traitée une seconde fois.
    const spy = jest
      .spyOn(ExpoNotifications, 'getLastNotificationResponse')
      .mockReturnValue(response as never);
    try {
      handleInitialResponse();
      await flush();
      expect(seen.filter((call) => pathOf(call) === `/timers/${TIMER_ID}/cancel`)).toHaveLength(1);
      expect(
        expoNotificationsMemory.responses.filter(
          (one) => (one as { dismissed?: string }).dismissed === 'scheduled-1',
        ),
      ).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('les boutons quand l’appli est tuée : la tâche d’arrière-plan', () => {
  it('est définie au simple chargement de l’entrée de l’appli', () => {
    expect(expoTaskManagerMemory.tasks.has('murphy-reminders-response')).toBe(true);
  });

  it('l’entrée charge la tâche avant le routeur, pour les lancements sans écran', () => {
    const entry = readFileSync(join(__dirname, '..', '..', 'index.ts'), 'utf8');
    const taskFirst = entry.indexOf('./src/reminders/task');
    const router = entry.indexOf('expo-router/entry');
    expect(taskFirst).toBeGreaterThanOrEqual(0);
    expect(router).toBeGreaterThan(taskFirst);
  });

  it('la tâche traite « Arrêter » d’un minuteur, et referme la notification', async () => {
    serve(({ url }) => {
      const path = new URL(url).pathname;
      if (path === `/timers/${TIMER_ID}/cancel`) {
        return Promise.resolve(json({ ...timer, status: 'cancelled' }));
      }
      if (path === '/reminders') return Promise.resolve(json({ reminders: [] }));
      if (path === '/timers') return Promise.resolve(json({ timers: [] }));
      throw new Error(`route inattendue : ${url}`);
    });
    const executor = expoTaskManagerMemory.tasks.get('murphy-reminders-response');
    // La vraie forme du paquet natif (`NotificationSerializer.toBundle`) : pour une notification
    // locale, les données arrivent en JSON texte dans `dataString`, sans objet `data`.
    await executor?.({
      data: {
        actionIdentifier: 'stop',
        notification: {
          request: {
            identifier: 'scheduled-1',
            content: { dataString: JSON.stringify({ murphy: 'timer', timerId: TIMER_ID }) },
          },
        },
      },
      executionInfo: {},
    });
    expect(seen.map(pathOf)).toContain(`/timers/${TIMER_ID}/cancel`);
    expect(expoNotificationsMemory.responses).toContainEqual({ dismissed: 'scheduled-1' });
  });

  it('la tâche charge les réglages elle-même : l’action part même sans qu’aucun écran les ait chargés', async () => {
    serve(({ url }) => {
      const path = new URL(url).pathname;
      if (path === `/timers/${TIMER_ID}/cancel`) {
        return Promise.resolve(json({ ...timer, status: 'cancelled' }));
      }
      if (path === '/reminders') return Promise.resolve(json({ reminders: [] }));
      if (path === '/timers') return Promise.resolve(json({ timers: [] }));
      throw new Error(`route inattendue : ${url}`);
    });
    // Appli tuée : aucun écran n'a encore chargé les réglages, le store est vide.
    useSettingsStore.setState({ settings: undefined });
    const executor = expoTaskManagerMemory.tasks.get('murphy-reminders-response');
    await executor?.({
      data: {
        actionIdentifier: 'stop',
        notification: {
          request: {
            identifier: 'scheduled-1',
            content: { dataString: JSON.stringify({ murphy: 'timer', timerId: TIMER_ID }) },
          },
        },
      },
      executionInfo: {},
    });
    // L'action n'est pas restée en file : la tâche a chargé les réglages avant d'agir.
    expect(seen.map(pathOf)).toContain(`/timers/${TIMER_ID}/cancel`);
    expect(JSON.parse(secureStoreData.get('murphy.reminders.queue') ?? '[]')).toEqual([]);
  });

  it('la tâche ne rend la main qu’après la synchronisation qui suit l’action', async () => {
    // Appli tuée, Android la détruit environ 2 s après la fin de la tâche : la synchronisation
    // qui programme la sonnerie du report doit être attendue, pas lancée et abandonnée.
    const reportée = { ...reminder, dueAt: '2026-12-20T17:40:00.000Z' };
    let lue = false;
    serve(({ url }) => {
      if (new URL(url).pathname === '/reminders') {
        lue = true;
        return Promise.resolve(json({ reminders: [reportée] }));
      }
      if (new URL(url).pathname === '/timers') return Promise.resolve(json({ timers: [] }));
      if (new URL(url).pathname.endsWith('/snooze')) return Promise.resolve(json(reportée));
      throw new Error(`route inattendue : ${url}`);
    });
    const executor = expoTaskManagerMemory.tasks.get('murphy-reminders-response');
    await executor?.({
      data: {
        actionIdentifier: 'snooze10',
        notification: {
          request: {
            identifier: 'scheduled-1',
            content: {
              dataString: JSON.stringify({
                murphy: 'reminder',
                reminderId: REMINDER_ID,
                dueAt: OCCURRENCE,
              }),
            },
          },
        },
      },
      executionInfo: {},
    });
    // Le report, puis la synchronisation complète — la lecture du serveur est faite avant que
    // la tâche ne rende la main.
    expect(seen.map(pathOf)).toEqual([`/reminders/${REMINDER_ID}/snooze`, '/reminders', '/timers']);
    expect(lue).toBe(true);
  });

  it('la tâche rend la main après le délai maximal, même quand le serveur ne répond plus', async () => {
    jest.useFakeTimers();
    // La lecture du serveur ne répond jamais : la synchronisation pend. Elle est débloquée à la
    // fin du test, pour ne pas laisser la chaîne des synchronisations bloquée derrière elle.
    let libèreLaLecture!: (réponse: Response) => void;
    try {
      serve(({ url }) => {
        if (new URL(url).pathname.endsWith('/snooze')) return Promise.resolve(json(reminder));
        if (new URL(url).pathname === '/timers') return Promise.resolve(json({ timers: [] }));
        if (new URL(url).pathname === '/reminders') {
          return new Promise<Response>((resolve) => {
            libèreLaLecture = resolve;
          });
        }
        throw new Error(`route inattendue : ${url}`);
      });
      const executor = expoTaskManagerMemory.tasks.get('murphy-reminders-response');
      const done = executor?.({
        data: {
          actionIdentifier: 'snooze10',
          notification: {
            request: {
              identifier: 'scheduled-1',
              content: {
                dataString: JSON.stringify({
                  murphy: 'reminder',
                  reminderId: REMINDER_ID,
                  dueAt: OCCURRENCE,
                }),
              },
            },
          },
        },
        executionInfo: {},
      });
      let rendu = false;
      void done?.then(() => {
        rendu = true;
      });
      // Laisse la chaîne de la tâche descendre jusqu'à la course de la synchronisation, pour que
      // le temporisateur du délai maximal soit posé (les microtâches ne sont pas factices).
      for (let index = 0; index < 50; index += 1) await Promise.resolve();
      // La synchronisation pend : la tâche ne rend pas la main pour autant.
      expect(rendu).toBe(false);
      jest.advanceTimersByTime(SYNC_WAIT_MS);
      await done;
      expect(rendu).toBe(true);
    } finally {
      libèreLaLecture(json({ reminders: [] }));
      jest.useRealTimers();
    }
    await flush();
  });

  it('la tâche attend la réponse du serveur, pas seulement un chronomètre', async () => {
    jest.useFakeTimers();
    // Le serveur met cinq secondes à répondre : bien moins que le délai maximal, mais pas une
    // microtâche — la tâche doit attendre la synchronisation jusqu'à la réponse, pas rendre la
    // main aussitôt.
    let lue = false;
    const reportée = { ...reminder, dueAt: '2026-12-20T17:40:00.000Z' };
    try {
      serve(async ({ url }) => {
        if (new URL(url).pathname.endsWith('/snooze')) {
          return Promise.resolve(json(reportée));
        }
        if (new URL(url).pathname === '/timers') return Promise.resolve(json({ timers: [] }));
        if (new URL(url).pathname === '/reminders') {
          await new Promise((resolve) => setTimeout(resolve, 5_000));
          lue = true;
          return json({ reminders: [reportée] });
        }
        throw new Error(`route inattendue : ${url}`);
      });
      const executor = expoTaskManagerMemory.tasks.get('murphy-reminders-response');
      const done = executor?.({
        data: {
          actionIdentifier: 'snooze10',
          notification: {
            request: {
              identifier: 'scheduled-1',
              content: {
                dataString: JSON.stringify({
                  murphy: 'reminder',
                  reminderId: REMINDER_ID,
                  dueAt: OCCURRENCE,
                }),
              },
            },
          },
        },
        executionInfo: {},
      });
      let rendu = false;
      void done?.then(() => {
        rendu = true;
      });
      // Laisse la chaîne de la tâche descendre jusqu'à la course de la synchronisation, pour que
      // le temporisateur du délai maximal soit posé (les microtâches ne sont pas factices).
      for (let index = 0; index < 50; index += 1) await Promise.resolve();
      // Le serveur n'a toujours pas répondu : la tâche ne rend pas la main pour autant.
      jest.advanceTimersByTime(1_000);
      for (let index = 0; index < 50; index += 1) await Promise.resolve();
      expect(rendu).toBe(false);
      expect(lue).toBe(false);
      // La réponse arrive (5 s) : la synchronisation finit, puis la tâche rend la main.
      jest.advanceTimersByTime(4_000);
      await done;
      expect(rendu).toBe(true);
      expect(lue).toBe(true);
      expect(seen.map(pathOf)).toEqual([
        `/reminders/${REMINDER_ID}/snooze`,
        '/reminders',
        '/timers',
      ]);
    } finally {
      jest.useRealTimers();
    }
    await flush();
  });

  it('la tâche ignore un `dataString` illisible, sans planter', async () => {
    const executor = expoTaskManagerMemory.tasks.get('murphy-reminders-response');
    const result = await executor?.({
      data: {
        actionIdentifier: 'stop',
        notification: {
          request: { identifier: 'scheduled-1', content: { dataString: 'pas du json' } },
        },
      },
      executionInfo: {},
    });
    expect(seen).toEqual([]);
    expect(expoNotificationsMemory.responses).not.toContainEqual({ dismissed: 'scheduled-1' });
    expect(result).toBe(ExpoNotifications.BackgroundNotificationTaskResult.NoData);
  });

  it('la tâche laisse le toucher du corps à la réponse initiale : rien n’est traité deux fois', async () => {
    const executor = expoTaskManagerMemory.tasks.get('murphy-reminders-response');
    await executor?.({
      data: {
        actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
        notification: {
          request: {
            identifier: 'scheduled-1',
            content: { dataString: JSON.stringify({ murphy: 'timer', timerId: TIMER_ID }) },
          },
        },
      },
      executionInfo: {},
    });
    // Rien n'est traité par la tâche : pas d'action envoyée, pas de fermeture, pas de page.
    expect(seen).toEqual([]);
    expect(expoNotificationsMemory.responses).toEqual([]);
    expect(router.push).not.toHaveBeenCalled();
    // Le toucher du corps est la réponse initiale : l'appli ouvre la page Rappels, une fois.
    const spy = jest.spyOn(ExpoNotifications, 'getLastNotificationResponse').mockReturnValue({
      actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
      notification: {
        request: {
          identifier: 'scheduled-1',
          content: { data: { murphy: 'timer', timerId: TIMER_ID } },
        },
      },
    } as never);
    try {
      handleInitialResponse();
      await flush();
      expect(router.push).toHaveBeenCalledTimes(1);
      expect(router.push).toHaveBeenCalledWith('/reminders');
      expect(expoNotificationsMemory.clearedLastResponse).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('l’écouteur ne sert qu’au premier plan : en arrière-plan, il ne traite pas la touche', async () => {
    serve(({ url }) => {
      const path = new URL(url).pathname;
      if (path === `/timers/${TIMER_ID}/cancel`) {
        return Promise.resolve(json({ ...timer, status: 'cancelled' }));
      }
      if (path === '/reminders') return Promise.resolve(json({ reminders: [] }));
      if (path === '/timers') return Promise.resolve(json({ timers: [] }));
      throw new Error(`route inattendue : ${url}`);
    });
    const listener = responseListener;
    if (listener === undefined) throw new Error('écouteur manquant');
    // En arrière-plan : la tâche s'en charge, l'écouteur ne fait rien.
    Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'background' });
    listener({
      actionIdentifier: 'stop',
      notification: {
        request: {
          identifier: 'scheduled-1',
          content: { data: { murphy: 'timer', timerId: TIMER_ID } },
        },
      },
    });
    await flush();
    expect(seen).toEqual([]);
    // Au premier plan : l'écouteur traite la touche.
    Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
    listener({
      actionIdentifier: 'stop',
      notification: {
        request: {
          identifier: 'scheduled-1',
          content: { data: { murphy: 'timer', timerId: TIMER_ID } },
        },
      },
    });
    await flush();
    expect(seen.map(pathOf)).toContain(`/timers/${TIMER_ID}/cancel`);
  });
});

describe('le bilan de la semaine (#336)', () => {
  const reviewResponse = {
    actionIdentifier: ExpoNotifications.DEFAULT_ACTION_IDENTIFIER,
    notification: {
      request: {
        identifier: 'week-review',
        content: { data: { murphy: 'training-review', weekday: 0, time: '19:00' } },
      },
    },
  };

  /** Le serveur simulé de l'entraînement : le programme et le profil donnés. */
  function serveTraining(active: unknown, withProfile: unknown): void {
    serve(({ url }) => {
      const path = new URL(url).pathname;
      if (path === '/training/program') return Promise.resolve(json(active));
      if (path === '/training/profile') return Promise.resolve(json({ profile: withProfile }));
      throw new Error(`route inattendue : ${url}`);
    });
  }

  /** Les notifications du bilan programmées sur la doublure. */
  function scheduledReviews(): { trigger: unknown }[] {
    return [...expoNotificationsMemory.scheduled.values()].filter(
      (request) =>
        (request.content as { data?: { murphy?: string } }).data?.murphy === 'training-review',
    );
  }

  afterEach(() => {
    setWeekReviewOpener(undefined);
    jest.restoreAllMocks();
  });

  it('programme le bilan au jour et à l’heure du profil, une seule fois', async () => {
    serveTraining(activeProgram, { ...profile, reviewWeekday: 6, reviewTime: '18:30' });
    await syncTrainingReview();
    await syncTrainingReview();
    expect(scheduledReviews()).toEqual([
      {
        identifier: 'week-review',
        content: expect.objectContaining({ title: 'Le bilan de ta semaine' }) as unknown,
        trigger: {
          type: 'weekly',
          weekday: 7,
          hour: 18,
          minute: 30,
          channelId: 'rappels',
        },
      },
    ]);
  });

  it('le programme archivé ou disparu annule le bilan', async () => {
    serveTraining(activeProgram, profile);
    await syncTrainingReview();
    expect(scheduledReviews()).toHaveLength(1);
    serveTraining(noProgram, profile);
    await syncTrainingReview();
    expect(scheduledReviews()).toEqual([]);
  });

  it('hors ligne, rien ne change et rien ne lève', async () => {
    serveTraining(activeProgram, profile);
    await syncTrainingReview();
    offline();
    await expect(syncTrainingReview()).resolves.toBeUndefined();
    expect(scheduledReviews()).toHaveLength(1);
  });

  it('le toucher lance le bilan de la semaine', async () => {
    const opener = jest.fn(() =>
      Promise.resolve({
        ok: true as const,
        conversationId: '0b6c1a3e-5f2d-4c8a-9e7b-1d2f3a4b5c6d',
      }),
    );
    setWeekReviewOpener(opener);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await respondToResponse(reviewResponse, respondDeps());
    expect(opener).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();
  });

  it.each([
    ['sans réseau', 'Murphy est injoignable.'],
    ['refusé par le serveur', 'Murphy a déjà répondu.'],
  ])('%s : le message est dit, rien ne plante', async (_case, message) => {
    setWeekReviewOpener(() => Promise.resolve({ ok: false, message }));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await expect(respondToResponse(reviewResponse, respondDeps())).resolves.toBe('opened');
    expect(alert).toHaveBeenCalledWith('Bilan de la semaine', message);
  });

  it('une ouverture qui lève est dite aussi, sans planter', async () => {
    setWeekReviewOpener(() => Promise.reject(new Error('boum')));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await expect(respondToResponse(reviewResponse, respondDeps())).resolves.toBe('opened');
    expect(alert).toHaveBeenCalledWith('Bilan de la semaine', 'Murphy n’a pas pu lancer le bilan.');
  });

  it('appli tuée : la touche qui l’a ouverte lance le bilan', async () => {
    const opener = jest.fn(() => Promise.resolve({ ok: false as const, message: 'x' }));
    setWeekReviewOpener(opener);
    jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    jest
      .spyOn(ExpoNotifications, 'getLastNotificationResponse')
      .mockReturnValue(reviewResponse as never);
    handleInitialResponse();
    await flush();
    expect(opener).toHaveBeenCalledTimes(1);
    expect(expoNotificationsMemory.clearedLastResponse).toBe(true);
  });
});

describe('le briefing du matin (#385)', () => {
  /** Le serveur simulé des réglages du briefing : la réponse donnée à `GET /briefing/settings`. */
  function serveBriefing(settings: unknown): void {
    serve(({ url }) => {
      if (new URL(url).pathname === '/briefing/settings') return Promise.resolve(json(settings));
      throw new Error(`route inattendue : ${url}`);
    });
  }

  /** Les notifications du briefing programmées sur la doublure. */
  function scheduledBriefings(): { content: unknown; trigger: unknown }[] {
    return [...expoNotificationsMemory.scheduled.values()].filter(
      (request) => (request.content as { data?: { murphy?: string } }).data?.murphy === 'briefing',
    );
  }

  it('programme le briefing chaque jour à l’heure des réglages, une seule fois', async () => {
    serveBriefing({ enabled: true, time: '06:45' });
    await syncBriefing();
    await syncBriefing();
    expect(scheduledBriefings()).toEqual([
      {
        identifier: 'morning-briefing',
        content: expect.objectContaining({
          title: 'Briefing du matin',
          body: 'Touche pour que Murphy prépare ta journée.',
          data: { murphy: 'briefing', time: '06:45' },
        }) as unknown,
        trigger: { type: 'daily', hour: 6, minute: 45, channelId: 'rappels' },
      },
    ]);
  });

  it('coupé dans les réglages, le briefing est annulé', async () => {
    serveBriefing({ enabled: true, time: '07:30' });
    await syncBriefing();
    expect(scheduledBriefings()).toHaveLength(1);
    serveBriefing({ enabled: false, time: '07:30' });
    await syncBriefing();
    expect(scheduledBriefings()).toEqual([]);
  });

  it('les réglages donnés après un changement sont appliqués sans relire le serveur', async () => {
    await syncBriefing({ enabled: true, time: '08:15' });
    expect(seen).toEqual([]);
    expect(scheduledBriefings()).toEqual([
      expect.objectContaining({
        trigger: expect.objectContaining({ hour: 8, minute: 15 }) as unknown,
      }),
    ]);
  });

  it('hors ligne ou réglages illisibles, rien ne change et rien ne lève', async () => {
    serveBriefing({ enabled: true, time: '07:30' });
    await syncBriefing();
    offline();
    await expect(syncBriefing()).resolves.toBeUndefined();
    serveBriefing({ enabled: 'oui', time: '7h30' });
    await expect(syncBriefing()).resolves.toBeUndefined();
    expect(scheduledBriefings()).toEqual([
      expect.objectContaining({
        trigger: expect.objectContaining({ hour: 7, minute: 30 }) as unknown,
      }),
    ]);
  });

  it('ne touche ni au bilan de la semaine ni aux rappels programmés', async () => {
    await ExpoNotifications.scheduleNotificationAsync({
      identifier: 'week-review',
      content: { data: { murphy: 'training-review', weekday: 0, time: '19:00' } },
      trigger: null,
    });
    await syncBriefing({ enabled: false, time: '07:30' });
    expect(expoNotificationsMemory.scheduled.size).toBe(1);
  });
});

describe('les notifications de la Cuisine (#602)', () => {
  /** Mardi 29 décembre 2026, 9:00, sur l'horloge du téléphone. */
  const NOW = new Date(2026, 11, 29, 9, 0).getTime();
  const CURRY = recipe(1, { title: 'Curry de poulet' });
  const BOTH: MealSettings = {
    ...DEFAULT_MEAL_SETTINGS,
    prepareWeek: { ...DEFAULT_MEAL_SETTINGS.prepareWeek, enabled: true },
    beforeCooking: { ...DEFAULT_MEAL_SETTINGS.beforeCooking, enabled: true },
  };
  const thisWeek = {
    start: '2026-12-28',
    slots: [recipeSlot(1, '2026-12-30', 'dinner', CURRY, 2, 2)],
  };

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** Le serveur simulé des repas : ses réglages, et des semaines vides sauf celle-ci. */
  function serveMeals(settings: MealSettings, filled: MealWeek = thisWeek): void {
    serve(({ url }) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === '/meals/settings') return Promise.resolve(json(settings));
      if (pathname === '/meals/week') {
        const start = searchParams.get('start');
        return Promise.resolve(json(start === filled.start ? filled : { start, slots: [] }));
      }
      throw new Error(`route inattendue : ${url}`);
    });
  }

  /** Les notifications de la Cuisine programmées sur la doublure, par identifiant. */
  function scheduledMeals(): string[] {
    return [...expoNotificationsMemory.scheduled.values()]
      .filter((request) =>
        String((request.content as { data?: { murphy?: string } }).data?.murphy).startsWith(
          'meals-',
        ),
      )
      .map((request) => (request as { identifier?: string }).identifier ?? '')
      .sort();
  }

  it('lit les réglages et les semaines utiles, puis programme « Je te prépare la semaine ? » et « Ce soir : … »', async () => {
    serveMeals(BOTH);
    await syncMeals();
    expect(scheduledMeals()).toEqual(['meals-prepare', 'meals-tonight:2026-12-30']);
    expect(seen.map((call) => new URL(call.url).search)).toEqual([
      '',
      '?start=2026-12-28',
      '?start=2027-01-04',
    ]);
  });

  it('la semaine et les réglages donnés ne sont pas relus', async () => {
    serveMeals(BOTH);
    await syncMeals({ settings: BOTH, week: thisWeek });
    expect(seen.map((call) => new URL(call.url).search)).toEqual(['?start=2027-01-04']);
    expect(scheduledMeals()).toEqual(['meals-prepare', 'meals-tonight:2026-12-30']);
  });

  it('les deux réglages coupés : tout part, sans lire de semaine', async () => {
    serveMeals(BOTH);
    await syncMeals();
    await syncMeals({ settings: DEFAULT_MEAL_SETTINGS });
    expect(scheduledMeals()).toEqual([]);
  });

  it('deux alignements entrelacés : le plus ancien ne l’emporte pas sur un réglage coupé depuis', async () => {
    let answerSettings: (response: Response) => void = () => undefined;
    serve(({ url }) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === '/meals/settings') {
        // Les anciens réglages, lus avant que le propriétaire coupe tout.
        return new Promise((resolve) => {
          answerSettings = resolve;
        });
      }
      if (pathname === '/meals/week') {
        const start = searchParams.get('start');
        return Promise.resolve(json(start === thisWeek.start ? thisWeek : { start, slots: [] }));
      }
      throw new Error(`route inattendue : ${url}`);
    });

    const older = syncMeals();
    await flush();
    const newer = syncMeals({ settings: DEFAULT_MEAL_SETTINGS });
    await flush();
    answerSettings(json(BOTH));
    await Promise.all([older, newer]);

    expect(scheduledMeals()).toEqual([]);
  });

  it('hors ligne : rien ne change et rien ne lève', async () => {
    serveMeals(BOTH);
    await syncMeals();
    offline();
    await expect(syncMeals()).resolves.toBeUndefined();
    expect(scheduledMeals()).toEqual(['meals-prepare', 'meals-tonight:2026-12-30']);
  });

  it('une semaine changée par Murphy (une case, une carte confirmée) réaligne les notifications', async () => {
    startReminders();
    serveMeals(BOTH);
    notifyMealsChanged();
    await flush();
    expect(scheduledMeals()).toEqual(['meals-prepare', 'meals-tonight:2026-12-30']);
  });

  /** Une touche sur une notification de la Cuisine. */
  function touch(actionIdentifier: string, data: Record<string, unknown>) {
    return {
      actionIdentifier,
      notification: { request: { identifier: 'meals-x', content: { data } } },
    };
  }

  const tonight = {
    murphy: 'meals-tonight',
    date: '2026-12-30',
    recipeId: CURRY.id,
    servings: 4,
    at: 1,
    title: 'Ce soir : Curry de poulet',
    body: '35 min, 4 parts.',
  };
  const prepare = {
    murphy: 'meals-prepare',
    start: '2027-01-04',
    at: 1,
    title: 'Je te prépare la semaine ?',
    body: 'Rien n’est prévu du 4 au 10 janvier.',
  };

  it('« Cuisiner » ouvre le mode cuisine avec les parts, « Voir la semaine » l’onglet Semaine', async () => {
    await respondToResponse(touch('meals-cook', tonight), respondDeps());
    await respondToResponse(touch('meals-week', tonight), respondDeps());
    expect((router.push as jest.Mock).mock.calls).toEqual([
      [{ pathname: '/recipes/[id]/cook', params: { id: CURRY.id, servings: '4' } }],
      [{ pathname: '/recipes', params: { tab: 'week' } }],
    ]);
  });

  it('« Proposer » prépare la demande dans une nouvelle discussion, sans l’envoyer', async () => {
    await respondToResponse(touch('meals-propose', prepare), respondDeps());
    expect(useSharedFilesStore.getState().take()).toEqual({
      files: [],
      text: 'Prépare-moi la semaine du lundi 4 janvier.',
    });
  });

  it('« Plus tard » la reprogramme 3 h plus tard', async () => {
    await respondToResponse(touch('meals-later', prepare), respondDeps());
    expect(scheduledMeals()).toEqual(['meals-prepare-later:2027-01-04']);
  });

  it('« Plus tard » après la sonnerie : sa semaine remplie depuis est relue, et il part', async () => {
    // Dimanche 3 janvier à 10:30 : la notification a sonné pour la semaine du 4, la suivante
    // parle de celle du 11.
    jest.spyOn(Date, 'now').mockReturnValue(new Date(2027, 0, 3, 10, 30).getTime());
    const prepareOnly: MealSettings = {
      ...BOTH,
      beforeCooking: DEFAULT_MEAL_SETTINGS.beforeCooking,
    };
    await respondToResponse(touch('meals-later', prepare), respondDeps());
    serveMeals(prepareOnly, {
      start: '2027-01-04',
      slots: [recipeSlot(1, '2027-01-05', 'dinner', CURRY, 2, 0)],
    });

    await syncMeals();

    expect(seen.map((call) => new URL(call.url).search)).toEqual([
      '',
      '?start=2027-01-11',
      '?start=2027-01-04',
    ]);
    expect(scheduledMeals()).toEqual(['meals-prepare']);
  });
});

describe('le toucher du briefing du matin (#386)', () => {
  const briefingResponse = {
    actionIdentifier: ExpoNotifications.DEFAULT_ACTION_IDENTIFIER,
    notification: {
      request: {
        identifier: 'morning-briefing',
        content: { data: { murphy: 'briefing', time: '07:30' } },
      },
    },
  };

  afterEach(() => {
    setBriefingOpener(undefined);
    jest.restoreAllMocks();
  });

  it('le toucher ouvre le briefing du jour', async () => {
    const opener = jest.fn(() => Promise.resolve());
    setBriefingOpener(opener);
    await expect(respondToResponse(briefingResponse, respondDeps())).resolves.toBe('opened');
    expect(opener).toHaveBeenCalledTimes(1);
  });

  it('avant que la racine ne branche l’ouverture, le toucher ne fait rien', async () => {
    await expect(respondToResponse(briefingResponse, respondDeps())).resolves.toBe('opened');
  });

  it('une ouverture qui lève est dite, sans planter', async () => {
    setBriefingOpener(() => Promise.reject(new Error('boum')));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await expect(respondToResponse(briefingResponse, respondDeps())).resolves.toBe('opened');
    expect(alert).toHaveBeenCalledWith(
      'Briefing du matin',
      'Murphy n’a pas pu préparer le briefing.',
    );
  });

  it('appli tuée : la touche qui l’a ouverte ouvre le briefing', async () => {
    const opener = jest.fn(() => Promise.resolve());
    setBriefingOpener(opener);
    jest
      .spyOn(ExpoNotifications, 'getLastNotificationResponse')
      .mockReturnValue(briefingResponse as never);
    handleInitialResponse();
    await flush();
    expect(opener).toHaveBeenCalledTimes(1);
    expect(expoNotificationsMemory.clearedLastResponse).toBe(true);
  });
});

describe('le toucher du corps, appli en arrière-plan sans être tuée (#434)', () => {
  const PAIN_ID = '77777777-7777-4777-8777-777777777777';
  const SESSION_ID = '44444444-4444-4444-8444-444444444444';
  const DELIVERED = 1_766_210_000_000;

  /** Le toucher du corps d'une notification livrée à `date`. */
  function bodyTouch(identifier: string, data: unknown, date = DELIVERED) {
    return {
      actionIdentifier: ExpoNotifications.DEFAULT_ACTION_IDENTIFIER,
      notification: { date, request: { identifier, content: { data } } },
    };
  }

  const briefingOpener = jest.fn(() => Promise.resolve());
  const reviewOpener = jest.fn(() => Promise.resolve({ ok: false as const, message: 'x' }));

  beforeEach(() => {
    briefingOpener.mockClear();
    reviewOpener.mockClear();
    setBriefingOpener(briefingOpener);
    setWeekReviewOpener(reviewOpener);
    jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    // Le téléphone ramène l'appli au premier plan : à l'arrivée du toucher, elle n'est pas
    // encore active.
    Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'background' });
  });

  afterEach(() => {
    setBriefingOpener(undefined);
    setWeekReviewOpener(undefined);
    setPainsMorningOpener(undefined);
    jest.restoreAllMocks();
  });

  function listener(): (response: unknown) => void {
    if (responseListener === undefined) throw new Error('écouteur manquant');
    return responseListener;
  }

  it('le briefing du matin ouvre le briefing, pas le dernier écran affiché', async () => {
    listener()(bodyTouch('morning-briefing', { murphy: 'briefing', time: '07:30' }));
    await flush();
    expect(briefingOpener).toHaveBeenCalledTimes(1);
  });

  it('le bilan de la semaine lance le bilan', async () => {
    listener()(bodyTouch('week-review', { murphy: 'training-review', weekday: 0, time: '19:00' }));
    await flush();
    expect(reviewOpener).toHaveBeenCalledTimes(1);
  });

  it('un rappel ouvre la page Rappels', async () => {
    listener()(
      bodyTouch('reminder-1', { murphy: 'reminder', reminderId: REMINDER_ID, dueAt: OCCURRENCE }),
    );
    await flush();
    expect(router.push).toHaveBeenCalledWith('/reminders');
  });

  it('la notification du lendemain ouvre la discussion des douleurs (#528)', async () => {
    const opener = jest.fn(() => Promise.resolve({ ok: false as const, message: 'x' }));
    setPainsMorningOpener(opener);
    listener()(
      bodyTouch('next-morning', {
        murphy: 'training-morning',
        painId: PAIN_ID,
        sessionId: SESSION_ID,
      }),
    );
    await flush();
    expect(opener).toHaveBeenCalledWith({
      reason: 'pains-morning',
      sessionId: SESSION_ID,
      painIds: [PAIN_ID],
    });
    expect(router.push).not.toHaveBeenCalledWith('/training');
  });

  it('au retour au premier plan, la dernière réponse est relue : le toucher n’est pas perdu', async () => {
    // L'événement de l'écouteur n'est pas arrivé ; la réponse est dans la mémoire du module.
    const touch = bodyTouch('morning-briefing', { murphy: 'briefing', time: '07:30' });
    jest.spyOn(ExpoNotifications, 'getLastNotificationResponse').mockReturnValue(touch as never);
    appStateBecomes('active');
    await flush();
    expect(briefingOpener).toHaveBeenCalledTimes(1);
    expect(expoNotificationsMemory.clearedLastResponse).toBe(true);
  });

  it('entendu par l’écouteur puis relu au retour au premier plan : traité une seule fois', async () => {
    const touch = bodyTouch('morning-briefing', { murphy: 'briefing', time: '07:30' });
    jest.spyOn(ExpoNotifications, 'getLastNotificationResponse').mockReturnValue(touch as never);
    listener()(touch);
    appStateBecomes('active');
    await flush();
    appStateBecomes('background');
    appStateBecomes('active');
    await flush();
    expect(briefingOpener).toHaveBeenCalledTimes(1);
  });

  it('le briefing du lendemain, même identifiant, n’est pas pris pour celui de la veille', async () => {
    listener()(bodyTouch('morning-briefing', { murphy: 'briefing', time: '07:30' }));
    await flush();
    listener()(
      bodyTouch('morning-briefing', { murphy: 'briefing', time: '07:30' }, DELIVERED + 86_400_000),
    );
    await flush();
    expect(briefingOpener).toHaveBeenCalledTimes(2);
  });

  it('un bouton pressé en arrière-plan, traité par la tâche, n’est pas rejoué au retour au premier plan', async () => {
    serve(({ url }) => {
      const path = new URL(url).pathname;
      if (path === `/timers/${TIMER_ID}/cancel`) {
        return Promise.resolve(json({ ...timer, status: 'cancelled' }));
      }
      if (path === '/reminders') return Promise.resolve(json({ reminders: [] }));
      if (path === '/timers') return Promise.resolve(json({ timers: [] }));
      throw new Error(`route inattendue : ${url}`);
    });
    const executor = expoTaskManagerMemory.tasks.get('murphy-reminders-response');
    await executor?.({
      data: {
        actionIdentifier: 'stop',
        notification: {
          date: DELIVERED,
          request: {
            identifier: 'scheduled-1',
            content: { dataString: JSON.stringify({ murphy: 'timer', timerId: TIMER_ID }) },
          },
        },
      },
      executionInfo: {},
    });
    // La même réponse, gardée par le module, ressort au retour au premier plan.
    jest.spyOn(ExpoNotifications, 'getLastNotificationResponse').mockReturnValue({
      actionIdentifier: 'stop',
      notification: {
        date: DELIVERED,
        request: {
          identifier: 'scheduled-1',
          content: { data: { murphy: 'timer', timerId: TIMER_ID } },
        },
      },
    } as never);
    appStateBecomes('active');
    await flush();
    expect(seen.filter((call) => pathOf(call) === `/timers/${TIMER_ID}/cancel`)).toHaveLength(1);
  });

  it('les écrans démontés, le toucher du corps attend qu’ils reviennent', async () => {
    // Android recrée parfois l'activité sans tuer le moteur JS : le routeur n'est plus monté.
    const leave = handleInitialResponse();
    leave();
    const touch = bodyTouch('morning-briefing', { murphy: 'briefing', time: '07:30' });
    listener()(touch);
    appStateBecomes('active');
    await flush();
    expect(briefingOpener).not.toHaveBeenCalled();
    // Remontés : la réponse initiale le traite, il n'a pas été pris pour déjà vu.
    jest.spyOn(ExpoNotifications, 'getLastNotificationResponse').mockReturnValue(touch as never);
    handleInitialResponse();
    await flush();
    expect(briefingOpener).toHaveBeenCalledTimes(1);
  });
});

describe('le ressenti et les séries hors connexion (#463)', () => {
  const SESSION_PATH = `/training/sessions/${wednesdayGym.id}`;
  const feeling = {
    kind: 'training-feedback' as const,
    sessionId: wednesdayGym.id,
    difficulty: 7,
    form: 'normal' as const,
    note: null,
    pains: [{ painId: knee.id, value: 3 }],
    at: '2026-12-30T18:40:00.000Z',
  };
  const done = {
    ...wednesdayGym,
    status: 'done' as const,
    painsDuring: [{ painId: knee.id, value: 3 }],
    feedback: {
      sessionId: wednesdayGym.id,
      difficulty: 7,
      form: 'normal' as const,
      note: null,
      at: feeling.at,
    },
  };

  /** The server back: it takes the feeling and the sets, and knows the knee. */
  function online(): void {
    serve(({ url, init }) => {
      const path = new URL(url).pathname;
      if (path === `${SESSION_PATH}/feedback`) return Promise.resolve(json(done));
      if (path === `${SESSION_PATH}/sets`) {
        const body = JSON.parse(init.body as string) as { setNumber: number };
        return Promise.resolve(json(squatSetDone(body.setNumber, 10, 16)));
      }
      if (path === '/training/pains') return Promise.resolve(json({ pains: [knee] }));
      if (path === '/reminders') return Promise.resolve(json({ reminders: [] }));
      if (path === '/timers') return Promise.resolve(json({ timers: [] }));
      return Promise.reject(new Error(`route inattendue : ${url}`));
    });
  }

  function nextMornings(): unknown[] {
    return [...expoNotificationsMemory.scheduled.values()].filter(
      (one) => (one.content as { data?: { murphy?: string } }).data?.murphy === 'training-morning',
    );
  }

  let leaveScreens: (() => void) | undefined;
  afterEach(() => {
    setSessionDoneOpener(undefined);
    leaveScreens?.();
    leaveScreens = undefined;
  });

  it('en ligne, le ressenti part et la séance répondue revient ; rien n’attend', async () => {
    online();
    await expect(sendTrainingFeedback(feeling)).resolves.toEqual({
      outcome: 'sent',
      session: done,
    });
    expect(queuedTrainingFeedback(wednesdayGym.id)).toBeNull();
  });

  it('sans réseau, il attend dans la file, avec l’heure où il a été donné', async () => {
    const before = useTrainingQueueStore.getState().version;
    await expect(sendTrainingFeedback(feeling)).resolves.toEqual({ outcome: 'queued' });
    expect(queuedTrainingFeedback(wednesdayGym.id)).toMatchObject({
      at: feeling.at,
      difficulty: 7,
    });
    // Les écrans l'apprennent : la file a changé.
    expect(useTrainingQueueStore.getState().version).toBeGreaterThan(before);
  });

  it('au retour du réseau, il part, la note du lendemain est programmée, puis Murphy est lancé', async () => {
    startReminders();
    const opener = jest.fn(() => Promise.resolve({ ok: true as const, conversationId: 'c' }));
    setSessionDoneOpener(opener);
    appStateBecomes('active');
    leaveScreens = handleInitialResponse();
    await sendTrainingFeedback(feeling);

    online();
    await syncAppReminders();
    await flush();

    expect(seen.map(pathOf)).toContain(`${SESSION_PATH}/feedback`);
    expect(
      JSON.parse(
        seen.find((call) => pathOf(call) === `${SESSION_PATH}/feedback`)?.init.body as string,
      ),
    ).toMatchObject({ at: feeling.at });
    expect(queuedTrainingFeedback(wednesdayGym.id)).toBeNull();
    expect(nextMornings()).toHaveLength(1);
    expect(opener).toHaveBeenCalledWith(wednesdayGym.id);
  });

  /** The server back, but its list of the pains does not answer. */
  function onlineWithoutPains(): void {
    serve(({ url, init }) => {
      const path = new URL(url).pathname;
      if (path === '/training/pains') return Promise.resolve(json({ error: 'panne' }, 500));
      if (path === `${SESSION_PATH}/feedback`) return Promise.resolve(json(done));
      if (path === '/reminders') return Promise.resolve(json({ reminders: [] }));
      if (path === '/timers') return Promise.resolve(json({ timers: [] }));
      return Promise.reject(new Error(`route inattendue : ${url} ${String(init.method)}`));
    });
  }

  it('sans la liste des douleurs ni la copie, la note du lendemain nomme celles du ressenti', async () => {
    await sendTrainingFeedback({ ...feeling, zones: { [knee.id]: knee.zone } });

    onlineWithoutPains();
    await syncAppReminders();
    await flush();

    expect(queuedTrainingFeedback(wednesdayGym.id)).toBeNull();
    expect(nextMornings()).toHaveLength(1);
    expect(JSON.stringify(nextMornings()[0])).toContain(knee.zone);
  });

  it('sans aucun nom pour les douleurs notées, la note du lendemain déjà là n’est pas annulée', async () => {
    await sendTrainingFeedback(feeling);
    // La note programmée quand le ressenti a été donné, avant la coupure.
    expoNotificationsMemory.scheduled.set('earlier', {
      content: { data: { murphy: 'training-morning', sessionId: wednesdayGym.id } },
      trigger: null,
    });

    onlineWithoutPains();
    await syncAppReminders();
    await flush();

    expect(queuedTrainingFeedback(wednesdayGym.id)).toBeNull();
    expect(nextMornings()).toHaveLength(1);
  });

  it('parti pendant que l’appli est en arrière-plan, Murphy est lancé au retour au premier plan', async () => {
    startReminders();
    const opener = jest.fn(() => Promise.resolve({ ok: true as const, conversationId: 'c' }));
    setSessionDoneOpener(opener);
    leaveScreens = handleInitialResponse();
    await sendTrainingFeedback(feeling);
    appStateBecomes('background');

    online();
    await syncAppReminders();
    await flush();
    expect(opener).not.toHaveBeenCalled();

    appStateBecomes('active');
    await flush();
    expect(opener).toHaveBeenCalledTimes(1);
  });

  it('une série prise par le serveur entre dans la copie de la semaine', async () => {
    await weekCopy.keepWeek(weekCopy.startRead(), activeProgram, profile);
    online();

    await expect(
      sendTrainingSet({
        kind: 'training-set',
        sessionId: wednesdayGym.id,
        sessionExerciseId: SQUAT_ROW_ID,
        setNumber: 1,
        reps: 10,
        loadKg: 16,
        durationSeconds: null,
        at: '2026-12-30T17:40:00.000Z',
      }),
    ).resolves.toEqual({ outcome: 'sent' });
    expect(queuedTrainingSets(wednesdayGym.id).size).toBe(0);

    await waitForCopy(async () => {
      const kept = await weekCopy.read();
      return kept?.active.sessions.find((one) => one.id === wednesdayGym.id)?.setLogs ?? [];
    }, [squatSetDone(1, 10, 16)]);
  });

  it('la file dit si de l’entraînement attend ; une synchronisation sans entraînement ne la touche pas', async () => {
    await sendTrainingFeedback(feeling);
    expect(useTrainingQueueStore.getState().waiting).toBe(true);
    online();
    await syncAppReminders();
    expect(useTrainingQueueStore.getState().waiting).toBe(false);

    // Rien de l'entraînement n'attend : les écrans ne sont pas redessinés pour rien.
    const before = useTrainingQueueStore.getState();
    await syncAppReminders();
    expect(useTrainingQueueStore.getState()).toBe(before);
  });

  it('pendant le rejeu, la file dit qu’elle envoie ; puis plus rien', async () => {
    await sendTrainingFeedback(feeling);
    online();
    const sending: boolean[] = [];
    const unsubscribe = useTrainingQueueStore.subscribe((state) => {
      sending.push(state.sending);
    });

    await syncAppReminders();
    unsubscribe();

    expect(sending).toContain(true);
    expect(useTrainingQueueStore.getState().sending).toBe(false);
  });
});

/** Waits for the copy to read `expected`: its writes follow one another. */
async function waitForCopy(read: () => Promise<unknown>, expected: unknown): Promise<void> {
  for (let tries = 0; tries < 20; tries += 1) {
    await flush();
    if (JSON.stringify(await read()) === JSON.stringify(expected)) return;
  }
  expect(await read()).toEqual(expected);
}
