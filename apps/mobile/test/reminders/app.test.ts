import * as ExpoNotifications from 'expo-notifications';
import { expoNotificationsMemory, resetExpoNotifications } from '../expoNotificationsStandIn';
import { expoTaskManagerMemory } from '../expoTaskManagerStandIn';

import {
  handleInitialResponse,
  respondDeps,
  startReminders,
  syncAppReminders,
} from '../../src/reminders/app';
import { respondToResponse } from '../../src/reminders/respond';
import { AppState } from 'react-native';
import { resetSecureStore, secureStoreData } from '../secureStore';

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
  return {
    remindersApi: createRemindersClient({
      getSettings: () => ({ serverUrl: 'http://h:3000', accessToken: 'code-secret-de-test-0123' }),
      fetch: (input, init = {}) => mockRoute({ url: input as string, init }),
      timers: { setTimeout: () => 1, clearTimeout: () => undefined },
    }),
  };
});

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);

beforeEach(() => {
  resetExpoNotifications();
  resetSecureStore();
  seen.length = 0;
  offline();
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

describe('le démarrage des rappels', () => {
  it('crée les canaux et les catégories, et écoute les touches', async () => {
    startReminders();
    await flush();
    expect([...expoNotificationsMemory.channels.keys()]).toContain('rappels');
    expect(expoNotificationsMemory.categories.has('rappel')).toBe(true);
    expect(expoNotificationsMemory.categories.get('minuteur')).toEqual([
      { identifier: 'stop', buttonTitle: 'Arrêter', options: { opensAppToForeground: false } },
    ]);
    expect(expoNotificationsMemory.handler).not.toBeNull();
    expect(expoNotificationsMemory.responses.some((one) => 'listener' in (one as object))).toBe(
      true,
    );
    responseListener = (
      expoNotificationsMemory.responses.find((one) => 'listener' in (one as object)) as {
        listener: (response: unknown) => void;
      }
    ).listener;
    // Le démarrage est unique : un second appel ne redemande rien.
    startReminders();
    expect(expoNotificationsMemory.channels.size).toBeLessThanOrEqual(3);
  });
});

describe('un report pressé sur une notification', () => {
  it('en ligne : envoyé au serveur, puis la synchronisation programme la nouvelle occurrence', async () => {
    const reportée = { ...reminder, dueAt: '2026-12-20T17:40:00.000Z' };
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
    ).toEqual(['2026-12-20T17:40:00.000Z']);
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

  it('la synchronisation suivante remplace la sonnerie de secours par l’occurrence du serveur', async () => {
    // La sonnerie de secours d'un report hors ligne porte la clé de son occurrence.
    await respondDeps().act(
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 10, dueAt: OCCURRENCE },
      { title: 'Appeler le garage' },
    );
    // Le serveur redevient joignable, et place l'occurrence reportée ailleurs.
    const reportée = { ...reminder, dueAt: '2026-12-20T17:40:00.000Z' };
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
    expect(restantes).toEqual(['2026-12-20T17:40:00.000Z']);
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

describe('les boutons quand l’appli est tuée : la tâche d’arrière-plan', () => {
  it('est définie au niveau du module', () => {
    expect(expoTaskManagerMemory.tasks.has('murphy-reminders-response')).toBe(true);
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
    await executor?.({
      data: {
        actionIdentifier: 'stop',
        notification: {
          request: {
            identifier: 'scheduled-1',
            content: { data: { murphy: 'timer', timerId: TIMER_ID } },
          },
        },
      },
      executionInfo: {},
    });
    expect(seen.map(pathOf)).toContain(`/timers/${TIMER_ID}/cancel`);
    expect(expoNotificationsMemory.responses).toContainEqual({ dismissed: 'scheduled-1' });
  });

  it('la tâche laisse le toucher du corps à la réponse initiale, pour ne pas traiter deux fois', async () => {
    const executor = expoTaskManagerMemory.tasks.get('murphy-reminders-response');
    await executor?.({
      data: {
        actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
        notification: {
          request: {
            identifier: 'scheduled-1',
            content: { data: { murphy: 'timer', timerId: TIMER_ID } },
          },
        },
      },
      executionInfo: {},
    });
    expect(seen).toEqual([]);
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
