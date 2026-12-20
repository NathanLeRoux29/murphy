import * as ExpoNotifications from 'expo-notifications';
import { router } from 'expo-router';
import { Alert, AppState } from 'react-native';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expoBackgroundTaskMemory, resetExpoBackgroundTask } from '../expoBackgroundTaskStandIn';
import { expoNotificationsMemory, resetExpoNotifications } from '../expoNotificationsStandIn';
import { expoTaskManagerMemory } from '../expoTaskManagerStandIn';

// La tâche de fond des mails est définie au chargement de l'entrée de l'appli (`index.ts` la
// charge avant le routeur) : le module est chargé ici, comme le ferait le point d'entrée.
import '../../src/mail/task';

import { MAIL_CHANNEL, MAIL_TASK } from '../../src/mail/alerts';
import { checkAppMailAlerts, syncMailAlerts } from '../../src/mail/app';
import { respondDeps, setMailAlertsOpener } from '../../src/reminders/app';
import { respondToResponse } from '../../src/reminders/respond';
import { useSettingsStore } from '../../src/settings/store';
import { resetSecureStore, seedSettings } from '../secureStore';

/**
 * Les mails importants reliés au vrai client et au vrai stockage : `expo-notifications` et
 * `expo-background-task` sont des doublures (ce que l'appli demande est enregistré), le client
 * des routes parle à un serveur simulé que chaque test règle.
 */

const BATCH_ID = '8c1d6e4f-3a2b-4d9c-8e7f-2b3c4d5e6f70';
const CLAIM_ID = '7b0c5d3e-2f1a-4c8b-9d6e-1a2b3c4d5e6f';
const ALERT = {
  sender: 'Banque Exemple',
  subject: 'Prélèvement rejeté',
  summary: 'Le loyer de décembre n’est pas passé.',
  receivedAt: '2026-12-20T09:07:00.000Z',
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

/** Le serveur simulé : `claim` rend `answer`, `/google/status` l'interrupteur donné. */
function serve(answer: unknown, alerts = true): void {
  mockRoute = (call) => {
    seen.push(call);
    const path = new URL(call.url).pathname;
    if (path === '/mail/alerts/claim') return Promise.resolve(json(answer));
    if (path === '/google/status') {
      return Promise.resolve(
        json({
          state: 'connected',
          connectedAt: '2026-12-20T09:30:00.000Z',
          calendar: true,
          gmail: true,
          mailAlerts: alerts,
        }),
      );
    }
    return Promise.reject(new TypeError('route inattendue'));
  };
}

function claims(): Call[] {
  return seen.filter((call) => new URL(call.url).pathname === '/mail/alerts/claim');
}

jest.mock('../../src/api', () => {
  const { createMailAlertsClient } = jest.requireActual<typeof import('../../src/api/mailAlerts')>(
    '../../src/api/mailAlerts',
  );
  const { createGoogleClient } =
    jest.requireActual<typeof import('../../src/api/google')>('../../src/api/google');
  const { useSettingsStore } = jest.requireActual<typeof import('../../src/settings/store')>(
    '../../src/settings/store',
  );
  const clientDeps = {
    getSettings: () => {
      const { settings } = useSettingsStore.getState();
      if (settings == null) throw new Error('Réglages absents.');
      return settings;
    },
    fetch: (input: unknown, init: RequestInit = {}) => mockRoute({ url: input as string, init }),
    timers: { setTimeout: () => 1, clearTimeout: () => undefined },
  };
  return {
    mailAlertsApi: createMailAlertsClient(clientDeps),
    googleApi: createGoogleClient(clientDeps),
  };
});

jest.mock('../../src/mail/claimId', () => ({
  newClaimId: () => '7b0c5d3e-2f1a-4c8b-9d6e-1a2b3c4d5e6f',
}));

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

/** Les notifications des mails montrées sur la doublure. */
function mailNotifications(): { identifier?: string; content: unknown; trigger: unknown }[] {
  return [...expoNotificationsMemory.scheduled.values()].filter(
    (request) => (request.trigger as { channelId?: string } | null)?.channelId === MAIL_CHANNEL,
  );
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
  jest.setSystemTime(new Date(2026, 11, 20, 10, 0, 0, 0));
  resetExpoNotifications();
  resetExpoBackgroundTask();
  resetSecureStore();
  seen.length = 0;
  mockRoute = () => Promise.reject(new TypeError('Le serveur est injoignable'));
  seedSettings();
  useSettingsStore.getState().load();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('la tâche de fond des mails importants (#443)', () => {
  it('est définie au chargement du point d’entrée', () => {
    expect(expoTaskManagerMemory.tasks.has(MAIL_TASK)).toBe(true);
  });

  it('l’entrée charge la tâche avant le routeur, pour les lancements sans écran', () => {
    const entry = readFileSync(join(__dirname, '..', '..', 'index.ts'), 'utf8');
    const taskFirst = entry.indexOf('./src/mail/task');
    expect(taskFirst).toBeGreaterThanOrEqual(0);
    expect(entry.indexOf('expo-router/entry')).toBeGreaterThan(taskFirst);
  });

  it('charge les réglages, relève le serveur et montre la notification du lot', async () => {
    useSettingsStore.setState({ settings: undefined });
    serve({ batch: { id: BATCH_ID, alerts: [ALERT] }, accessExpired: false });

    const task = expoTaskManagerMemory.tasks.get(MAIL_TASK);
    await expect(task?.({ executionInfo: {} })).resolves.toBe(1);

    expect(JSON.parse(claims()[0]?.init.body as string)).toEqual({ claimId: CLAIM_ID });
    expect(mailNotifications()).toEqual([
      {
        identifier: `mail-${BATCH_ID}`,
        content: {
          title: 'Murphy',
          body: 'Banque Exemple · Prélèvement rejeté\nLe loyer de décembre n’est pas passé.',
          data: { murphy: 'mail', batchId: BATCH_ID },
        },
        trigger: { channelId: MAIL_CHANNEL },
      },
    ]);
    expect(expoNotificationsMemory.channels.get(MAIL_CHANNEL)).toEqual(
      expect.objectContaining({ name: 'Mails importants' }),
    );
  });

  it('ne demande rien la nuit', async () => {
    jest.setSystemTime(new Date(2026, 11, 20, 23, 0, 0, 0));
    serve({ batch: { id: BATCH_ID, alerts: [ALERT] }, accessExpired: false });

    await checkAppMailAlerts();

    expect(claims()).toEqual([]);
    expect(mailNotifications()).toEqual([]);
  });

  it('hors ligne, ne lève pas et ne montre rien', async () => {
    await expect(checkAppMailAlerts()).resolves.toBe('failed');
    expect(mailNotifications()).toEqual([]);
  });

  it('sans la permission des notifications, ne réclame rien au serveur', async () => {
    serve({ batch: { id: BATCH_ID, alerts: [ALERT] }, accessExpired: false });
    const read = jest
      .spyOn(ExpoNotifications, 'getPermissionsAsync')
      .mockResolvedValue({ granted: false, status: 'denied', canAskAgain: true } as never);

    await expect(checkAppMailAlerts()).resolves.toBe('none');

    expect(claims()).toEqual([]);
    read.mockRestore();
  });
});

describe('l’alignement de la tâche sur l’interrupteur (#443)', () => {
  it('allumé : enregistre la tâche toutes les 15 minutes, demande la permission et relève', async () => {
    serve({ batch: { id: BATCH_ID, alerts: [ALERT] }, accessExpired: false });
    const ask = jest.spyOn(ExpoNotifications, 'getPermissionsAsync');

    await syncMailAlerts({ alerts: true });

    expect(expoBackgroundTaskMemory.registered.get(MAIL_TASK)).toEqual({ minimumInterval: 15 });
    expect(ask).toHaveBeenCalled();
    expect(claims()).toHaveLength(1);
    expect(mailNotifications()).toHaveLength(1);
    ask.mockRestore();
  });

  it('allumé : relève après la réponse à la question de la permission, pas avant', async () => {
    serve({ batch: { id: BATCH_ID, alerts: [ALERT] }, accessExpired: false });
    let granted = false;
    let answer: () => void = () => undefined;
    const read = jest.spyOn(ExpoNotifications, 'getPermissionsAsync').mockImplementation(() =>
      Promise.resolve({
        granted,
        status: granted ? 'granted' : 'undetermined',
        canAskAgain: true,
      } as never),
    );
    const request = jest.spyOn(ExpoNotifications, 'requestPermissionsAsync').mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () => {
            granted = true;
            resolve({ granted: true, status: 'granted', canAskAgain: true } as never);
          };
        }),
    );

    // Le mot de l'appli avant la question du système : le propriétaire touche « Continuer ».
    const explain = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
      buttons?.[0]?.onPress?.();
    });
    Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });

    const syncing = syncMailAlerts({ alerts: true });
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    // La tâche est rangée sans attendre la réponse ; la relève, elle, l'attend.
    expect(expoBackgroundTaskMemory.registered.has(MAIL_TASK)).toBe(true);
    expect(request).toHaveBeenCalled();
    expect(claims()).toEqual([]);

    answer();
    await syncing;

    expect(claims()).toHaveLength(1);
    expect(mailNotifications()).toHaveLength(1);
    expect(explain).toHaveBeenCalledTimes(1);
    // Le mot des mails, pas celui des rappels.
    expect(explain.mock.calls[0]?.[1]).toBe(
      'Murphy a besoin des notifications pour te prévenir de tes mails importants.',
    );
    read.mockRestore();
    request.mockRestore();
    explain.mockRestore();
  });

  it('allumé puis coupé aussitôt : la coupure passe après, la tâche ne reste pas', async () => {
    serve({ batch: null, accessExpired: false });

    await Promise.all([syncMailAlerts({ alerts: true }), syncMailAlerts({ alerts: false })]);

    expect(expoBackgroundTaskMemory.registered.has(MAIL_TASK)).toBe(false);
  });

  it('plusieurs changements en file : seul le dernier est appliqué', async () => {
    serve({ batch: null, accessExpired: false });
    await syncMailAlerts({ alerts: true });
    expoBackgroundTaskMemory.calls.length = 0;
    seen.length = 0;

    await Promise.all([
      syncMailAlerts({ alerts: true }),
      syncMailAlerts({ alerts: false }),
      syncMailAlerts({ alerts: true }),
    ]);

    // Les deux premiers sont dépassés avant d'avoir commencé : seul le dernier tourne.
    expect(expoBackgroundTaskMemory.calls).toEqual([]);
    expect(expoBackgroundTaskMemory.registered.has(MAIL_TASK)).toBe(true);
    expect(claims()).toHaveLength(1);
  });

  it('coupé : retire la tâche, sans relever', async () => {
    serve({ batch: { id: BATCH_ID, alerts: [ALERT] }, accessExpired: false }, false);
    await syncMailAlerts({ alerts: true });
    seen.length = 0;

    await syncMailAlerts({ alerts: false });

    expect(expoBackgroundTaskMemory.registered.has(MAIL_TASK)).toBe(false);
    expect(expoBackgroundTaskMemory.calls.at(-1)).toBe(`unregister:${MAIL_TASK}`);
    expect(claims()).toEqual([]);
  });

  it('sans réglage donné (démarrage, premier plan), lit l’interrupteur au serveur', async () => {
    serve({ batch: null, accessExpired: false }, true);

    await syncMailAlerts();

    expect(expoBackgroundTaskMemory.registered.has(MAIL_TASK)).toBe(true);
    expect(claims()).toHaveLength(1);
  });

  it('hors ligne, ne change rien et ne lève pas', async () => {
    await expect(syncMailAlerts()).resolves.toBeUndefined();
    expect(expoBackgroundTaskMemory.calls).toEqual([]);
  });
});

describe('le toucher des notifications des mails (#443)', () => {
  it('ouvre le lot par l’ouverture branchée par le layout', async () => {
    const opened: string[] = [];
    setMailAlertsOpener((batchId) => {
      opened.push(batchId);
      return Promise.resolve({ ok: true, conversationId: 'c' });
    });

    await respondToResponse(
      {
        actionIdentifier: ExpoNotifications.DEFAULT_ACTION_IDENTIFIER,
        notification: {
          date: 1,
          request: {
            identifier: `mail-${BATCH_ID}`,
            content: { data: { murphy: 'mail', batchId: BATCH_ID } },
          },
        },
      },
      respondDeps(),
    );

    expect(opened).toEqual([BATCH_ID]);
    setMailAlertsOpener(undefined);
  });

  it('l’accès expiré ouvre Réglages › Google', async () => {
    await respondToResponse(
      {
        actionIdentifier: ExpoNotifications.DEFAULT_ACTION_IDENTIFIER,
        notification: {
          date: 2,
          request: {
            identifier: 'google-expired',
            content: { data: { murphy: 'google-expired' } },
          },
        },
      },
      respondDeps(),
    );

    expect(router.push).toHaveBeenCalledWith('/google-settings');
  });
});
