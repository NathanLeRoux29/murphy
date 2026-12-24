import type { Reminder, Timer } from '@murphy/shared';
import * as ExpoNotifications from 'expo-notifications';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { AccessibilityInfo, Alert, Linking } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import * as reminderFormat from '../../src/format/reminders';
import { setRemindersExactAlarm, useRemindersPermission } from '../../src/reminders/state';
import * as remindersApp from '../../src/reminders/app';
import { useConversationStore } from '../../src/state/conversations';
import { notifyRemindersChanged } from '../../src/state/remindersRefresh';
import { envelope, json, serve, type Request } from '../fakeServer';
import { mockGivenTime } from '../mockDateTimePicker';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
jest.mock('@react-native-community/datetimepicker', () => {
  const { MockDateTimePicker } =
    jest.requireActual<typeof import('../mockDateTimePicker')>('../mockDateTimePicker');
  return { __esModule: true, default: MockDateTimePicker };
});

const fetchMock = jest.mocked(appFetch);
const BASE = TEST_SETTINGS.serverUrl;

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  // Hors ligne par défaut : chaque test qui veut un serveur le règle.
  fetchMock.mockReset();
  fetchMock.mockImplementation(() => Promise.reject(new Error('offline')));
  useRemindersPermission.getState().update('unknown', true);
  setRemindersExactAlarm('unknown');
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('l’écran Rappels : les autorisations', () => {
  /**
   * Ouvre la page après que la synchronisation du montage a relu l'autorisation : poser l'état
   * du store avant aurait été écrasé par sa lecture (et, sous Jest, la plateforme est `ios`, la
   * synchronisation ne lit jamais les alarmes exactes elle-même).
   */
  async function openRemindersPage(): Promise<void> {
    await renderRouter('./src/app', { initialUrl: '/reminders' });
    await waitFor(() => {
      expect(useRemindersPermission.getState().state).toBe('granted');
    });
  }

  it('dit quand les notifications sont bloquées, et mène aux paramètres, comme la maquette', async () => {
    // La synchronisation du démarrage relit l'autorisation : Android répond qu'elle est refusée.
    jest
      .spyOn(ExpoNotifications, 'getPermissionsAsync')
      .mockResolvedValue({ granted: false, status: 'denied', canAskAgain: false } as never);
    await renderRouter('./src/app', { initialUrl: '/reminders' });
    await waitFor(() => {
      expect(screen.getByText('Les notifications sont bloquées')).toBeOnTheScreen();
    });
    expect(
      screen.getByText('Tes rappels sont enregistrés, mais le téléphone ne pourra pas sonner.'),
    ).toBeOnTheScreen();
    expect(screen.getByText('Ouvrir les paramètres')).toBeOnTheScreen();
  });

  it('quand le système peut encore être redemandé, le bouton redemande, après la phrase de l’appli', async () => {
    jest
      .spyOn(ExpoNotifications, 'getPermissionsAsync')
      .mockResolvedValue({ granted: false, status: 'denied', canAskAgain: true } as never);
    const request = jest
      .spyOn(ExpoNotifications, 'requestPermissionsAsync')
      .mockResolvedValue({ granted: true, status: 'granted', canAskAgain: true } as never);
    // La boîte de l'appli : l'utilisateur confirme, la boîte du système suit.
    jest.spyOn(Alert, 'alert').mockImplementation((_title, _body, buttons) => {
      buttons?.find((button) => button.text === 'Continuer')?.onPress?.();
    });
    await renderRouter('./src/app', { initialUrl: '/reminders' });
    await waitFor(() => {
      expect(screen.getByText('Redemander')).toBeOnTheScreen();
    });
    expect(screen.queryByText('Ouvrir les paramètres')).not.toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Redemander'));
    await waitFor(() => {
      expect(request).toHaveBeenCalled();
    });
  });

  it('dit quand les alarmes exactes sont refusées : les heures peuvent glisser', async () => {
    await renderRouter('./src/app', { initialUrl: '/reminders' });
    // La synchronisation du montage a fini de lire l'état ; le refus des alarmes exactes est dit.
    setRemindersExactAlarm('refused');
    await waitFor(() => {
      expect(
        screen.getByText('Sans alarme exacte, les rappels peuvent sonner avec un peu de retard.'),
      ).toBeOnTheScreen();
    });
  });

  it('propose d’autoriser les alarmes exactes quand les notifications passent mais rien ne les a demandées', async () => {
    await openRemindersPage();
    // Android 14 refuse les alarmes exactes par défaut, mais la question reste possible : la
    // synchronisation lit cet état (`askable`), la page le dit et mène la demande.
    useRemindersPermission.getState().update('granted', true);
    setRemindersExactAlarm('askable');
    await waitFor(() => {
      expect(
        screen.getByText(
          'Les minuteurs peuvent sonner en retard sans l’autorisation des alarmes exactes.',
        ),
      ).toBeOnTheScreen();
    });
    expect(screen.getByText('Autoriser les alarmes exactes')).toBeOnTheScreen();
  });

  it('le bouton des alarmes exactes lance la demande, et la ligne disparaît une fois accordée', async () => {
    await openRemindersPage();
    useRemindersPermission.getState().update('granted', true);
    setRemindersExactAlarm('askable');
    // Sous Jest la plateforme n'est pas Android : la demande des alarmes exactes est vérifiée
    // au câblage, dans les tests de l'appli. Ici, le bouton lance la demande explicite.
    const ask = jest.spyOn(remindersApp, 'askRemindersPermission');
    await waitFor(() => {
      expect(screen.getByText('Autoriser les alarmes exactes')).toBeOnTheScreen();
    });
    await fireEvent.press(screen.getByText('Autoriser les alarmes exactes'));
    await waitFor(() => {
      expect(ask).toHaveBeenCalled();
    });
    // La demande ouvre les paramètres d'Android : au retour au premier plan, la synchronisation
    // relit l'état — ici, accordé, la ligne et le bouton disparaissent.
    setRemindersExactAlarm('granted');
    await waitFor(() => {
      expect(screen.queryByText('Autoriser les alarmes exactes')).not.toBeOnTheScreen();
    });
  });

  it('ne propose pas les alarmes exactes hors du cas qui l’exige', async () => {
    await openRemindersPage();
    // La doublure répond accordées : aucune ligne, aucun bouton.
    expect(screen.queryByText('Autoriser les alarmes exactes')).not.toBeOnTheScreen();
    // Des notifications refusées : le bloc du refus seulement, pas la ligne des alarmes.
    useRemindersPermission.getState().update('denied', true);
    setRemindersExactAlarm('askable');
    await waitFor(() => {
      expect(screen.getByText('Les notifications sont bloquées')).toBeOnTheScreen();
    });
    expect(screen.queryByText('Autoriser les alarmes exactes')).not.toBeOnTheScreen();
    // Refusées pour de bon : la note des heures qui glissent, sans bouton de demande.
    useRemindersPermission.getState().update('granted', true);
    setRemindersExactAlarm('refused');
    await waitFor(() => {
      expect(
        screen.getByText('Sans alarme exacte, les rappels peuvent sonner avec un peu de retard.'),
      ).toBeOnTheScreen();
    });
    expect(screen.queryByText('Autoriser les alarmes exactes')).not.toBeOnTheScreen();
  });

  it('ouvre les paramètres quand le bouton le demande', async () => {
    const openSettings = jest
      .spyOn(Linking, 'openSettings')
      .mockImplementation(() => Promise.resolve());
    await renderRouter('./src/app', { initialUrl: '/reminders' });
    // Après la synchronisation du montage : le système ne peut plus rien redemander.
    useRemindersPermission.getState().update('denied', false);
    await waitFor(() => {
      expect(screen.getByText('Ouvrir les paramètres')).toBeOnTheScreen();
    });
    await fireEvent.press(screen.getByText('Ouvrir les paramètres'));
    await waitFor(() => {
      expect(openSettings).toHaveBeenCalled();
    });
  });
});

const PARIS = 'Europe/Paris';
/** Le jeudi 10 décembre 2026, 14 h 23 à Paris. */
const NOW = new Date('2026-12-10T13:23:10.000Z');

let ids = 0;
function nextId(prefix: string): string {
  ids += 1;
  return `${prefix}-0000-4000-8000-${ids.toString(16).padStart(12, '0')}`;
}

function reminder(text: string, dueAt: string, overrides: Partial<Reminder> = {}): Reminder {
  return {
    id: nextId('00000000'),
    text,
    dueAt,
    timeZone: PARIS,
    repeat: { kind: 'none' },
    status: 'active',
    doneAt: null,
    seriesTime: '00:00',
    ...overrides,
  };
}

interface RemindersState {
  active: Reminder[];
  past: Reminder[];
  timers: Timer[];
  offline?: boolean;
}

function defaultState(): RemindersState {
  return {
    active: [
      reminder('Payer le loyer', '2027-01-01T09:00:00.000Z', {
        repeat: { kind: 'monthly', monthDay: 1 },
      }),
      reminder('Appeler le garage', '2026-12-10T17:30:00.000Z'),
      reminder('Sortir les poubelles', '2026-12-14T07:00:00.000Z', {
        repeat: { kind: 'weekly', weekdays: [1] },
      }),
      reminder('Prendre mes médocs', '2026-12-10T20:00:00.000Z', { repeat: { kind: 'daily' } }),
      reminder('Arroser les plantes', '2026-12-10T07:00:00.000Z'),
    ],
    past: [
      reminder('Réserver le restaurant', '2026-12-09T07:00:00.000Z', {
        status: 'done',
        doneAt: '2026-12-09T07:05:00.000Z',
      }),
      reminder('Rappel annulé', '2026-12-08T07:00:00.000Z', { status: 'cancelled' }),
    ],
    timers: [
      {
        id: nextId('11111111'),
        label: 'Pâtes',
        endsAt: new Date(NOW.getTime() + 522_000).toISOString(),
        status: 'running',
      },
    ],
  };
}

/** Le faux serveur des rappels, sur l'état donné ; les requêtes reçues reviennent. */
function remindersServer(state: RemindersState): Request[] {
  return serve(fetchMock, BASE, (request) => {
    if (state.offline === true) throw new TypeError('Le serveur est injoignable');
    const { method, path } = request;
    if (method === 'GET' && path === '/reminders') return json({ reminders: state.active });
    if (method === 'GET' && path === '/reminders/past') return json({ reminders: state.past });
    if (method === 'GET' && path === '/timers') return json({ timers: state.timers });
    if (method === 'POST' && path === '/reminders') {
      const body = request.body as Pick<Reminder, 'text' | 'dueAt' | 'repeat'> & {
        timeZone: string;
      };
      const created = reminder(body.text, body.dueAt, {
        repeat: body.repeat,
        timeZone: body.timeZone,
      });
      state.active.push(created);
      return json(created, 201);
    }
    const match = /^\/reminders\/([^/]+)(\/cancel)?$/.exec(path);
    const found = state.active.find((one) => one.id === match?.[1]);
    if (match !== null && found !== undefined) {
      if (method === 'PATCH') {
        Object.assign(found, request.body);
        return json(found);
      }
      if (method === 'POST' && match[2] === '/cancel') {
        state.active = state.active.filter((one) => one !== found);
        return json({ ...found, status: 'cancelled' });
      }
    }
    return envelope(404, 'not_found', 'Introuvable.');
  });
}

async function openPage(state: RemindersState = defaultState()): Promise<Request[]> {
  const requests = remindersServer(state);
  // L'horloge du test, posée avant le premier rendu : le jour des rappels en dépend.
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  await renderRouter('./src/app', { initialUrl: '/reminders' });
  await screen.findByTestId('reminders-content');
  return requests;
}

/** Les textes des rappels d'une partie de la page, dans l'ordre. */
function textsIn(testID: string): string[] {
  return within(screen.getByTestId(testID))
    .getAllByTestId('reminder-row-text')
    .map((node) => String(node.props['children']));
}

describe('l’écran Rappels', () => {
  beforeEach(() => {
    // La page est au-dessus du menu : la liste des conversations n'y est pas relue.
    jest
      .spyOn(useConversationStore.getState(), 'refreshList')
      .mockResolvedValue({ ok: true, value: [] });
  });

  it('s’intitule « Rappels » dans son en-tête, avec un retour et « Nouveau rappel »', async () => {
    await openPage();
    expect(screen.getByTestId('reminders-title')).toHaveTextContent('Rappels');
    expect(screen.getByRole('button', { name: 'Retour' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Nouveau rappel' })).toBeOnTheScreen();
  });

  it('se relit quand une réponse de Murphy a touché aux rappels, la page restée ouverte (#283)', async () => {
    const state = defaultState();
    const requests = await openPage(state);
    const reads = () =>
      requests.filter((one) => one.method === 'GET' && one.path === '/reminders/past').length;
    const before = reads();

    state.active.push(reminder('Sortir les poubelles', '2026-12-14T07:00:00.000Z'));
    await act(async () => {
      notifyRemindersChanged();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(textsIn('reminders-upcoming')).toContain('Sortir les poubelles');
    });
    expect(reads()).toBe(before + 1);
  });

  it('montre les minuteurs en cours en haut, avec leur compte à rebours et « Arrêter »', async () => {
    await openPage();
    expect(screen.getByTestId('timer-countdown')).toHaveTextContent('08:42');
    expect(screen.getByText('Pâtes')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Arrêter le minuteur Pâtes' })).toBeOnTheScreen();

    await act(() => {
      jest.advanceTimersByTime(1_000);
    });
    expect(screen.getByTestId('timer-countdown')).toHaveTextContent('08:41');
  });

  it('n’annonce pas le compte à rebours en boucle : le minuteur se dit par son heure de fin', async () => {
    await openPage();
    const countdown = screen.getByTestId('timer-countdown');
    expect(countdown.props['accessibilityLiveRegion']).toBeUndefined();
    expect(screen.getByTestId('timer-row').props).toMatchObject({
      accessible: true,
      accessibilityLabel: 'Minuteur Pâtes, sonne à 03:31',
    });
  });

  it('retire le minuteur une fois sonné', async () => {
    await openPage();
    await act(() => {
      jest.advanceTimersByTime(523_000);
    });
    expect(screen.queryByTestId('timer-row')).not.toBeOnTheScreen();
  });

  it('range les rappels à venir par date, avec leur heure, leur jour et leur répétition', async () => {
    await openPage();
    expect(textsIn('reminders-upcoming')).toEqual([
      'Appeler le garage',
      'Prendre mes médocs',
      'Sortir les poubelles',
      'Payer le loyer',
    ]);
    const rows = within(screen.getByTestId('reminders-upcoming')).getAllByRole('button');
    expect(rows.map((row) => row.props['accessibilityLabel'] as unknown)).toEqual([
      'Appeler le garage, aujourd’hui à 18:30',
      'Prendre mes médocs, aujourd’hui à 21:00, tous les jours',
      'Sortir les poubelles, lun. 14 déc. à 08:00, chaque lundi',
      'Payer le loyer, 1ᵉʳ janv. à 10:00, chaque mois, le 1ᵉʳ',
    ]);
    expect(screen.getByText('tous les jours')).toBeOnTheScreen();
  });

  it('fait passer un rappel dans « Passés et faits » quand son heure passe, sans minuteur', async () => {
    const soon = reminder('Sortir le chien', new Date(NOW.getTime() + 30_000).toISOString());
    await openPage({ active: [soon], past: [], timers: [] });
    expect(textsIn('reminders-upcoming')).toEqual(['Sortir le chien']);

    await act(() => {
      jest.advanceTimersByTime(60_000);
    });

    expect(screen.queryByTestId('reminders-upcoming')).not.toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Passés et faits (1)' })).toBeOnTheScreen();
  });

  it('replie les passés et les faits, et les déplie au toucher', async () => {
    await openPage();
    const fold = screen.getByRole('button', { name: 'Passés et faits (2)' });
    expect(fold).toBeCollapsed();
    expect(screen.queryByTestId('reminders-past')).not.toBeOnTheScreen();

    await fireEvent.press(fold);

    expect(fold).toBeExpanded();
    expect(textsIn('reminders-past')).toEqual(['Arroser les plantes', 'Réserver le restaurant']);
    // Un rappel fait ne se modifie plus : sa ligne n'est pas un bouton.
    expect(screen.getByLabelText('Réserver le restaurant, hier à 08:00, fait')).toBeOnTheScreen();
    expect(within(screen.getByTestId('reminders-past')).getAllByRole('button').length).toBe(1);
  });

  it('sans rien à venir, invite à créer un rappel ou à demander à Murphy', async () => {
    await openPage({ active: [], past: [], timers: [] });
    expect(
      screen.getByText(
        'Aucun rappel à venir. Crée-en un avec +, ou demande à Murphy : « Rappelle-moi d’appeler le garage demain à 18 h ».',
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByText(/Passés et faits/)).not.toBeOnTheScreen();
  });

  it('dit l’échec de la lecture et propose de réessayer', async () => {
    const state = { ...defaultState(), offline: true };
    remindersServer(state);
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    await renderRouter('./src/app', { initialUrl: '/reminders' });
    await screen.findByTestId('reminders-failed');

    state.offline = false;
    await fireEvent.press(screen.getByRole('button', { name: 'Réessayer' }));
    await screen.findByTestId('reminders-content');
    expect(textsIn('reminders-upcoming')).toHaveLength(4);
  });

  it('une relecture qui échoue garde les rappels affichés, avec « Pas pu actualiser · Réessayer » (#520)', async () => {
    const state = defaultState();
    await openPage(state);

    state.offline = true;
    await act(async () => {
      notifyRemindersChanged();
      await Promise.resolve();
    });

    const banner = await screen.findByRole('button', { name: 'Pas pu actualiser. Réessayer' });
    expect(within(banner).getByText('Pas pu actualiser · Réessayer')).toBeOnTheScreen();
    expect(textsIn('reminders-upcoming')).toHaveLength(4);
    expect(screen.queryByTestId('reminders-failed')).not.toBeOnTheScreen();

    state.offline = false;
    state.active.push(reminder('Sortir les poubelles', '2026-12-14T07:00:00.000Z'));
    await fireEvent.press(banner);

    await waitFor(() => {
      expect(textsIn('reminders-upcoming')).toHaveLength(5);
    });
    expect(screen.queryByRole('button', { name: 'Pas pu actualiser. Réessayer' })).toBeNull();
  });

  it('crée un rappel par « + », puis relit la page et resynchronise les notifications', async () => {
    const sync = jest.spyOn(remindersApp, 'syncAppReminders');
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const requests = await openPage();
    sync.mockClear();

    await fireEvent.press(screen.getByRole('button', { name: 'Nouveau rappel' }));
    expect(screen.getByText('Nouveau rappel')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId('reminder-text'), 'Acheter du pain');
    await fireEvent.press(screen.getByTestId('reminder-save'));

    await waitFor(() => {
      expect(textsIn('reminders-upcoming')).toContain('Acheter du pain');
    });
    expect(screen.queryByTestId('reminder-panel')).not.toBeOnTheScreen();
    expect(
      requests.find((one) => one.method === 'POST' && one.path === '/reminders')?.body,
    ).toEqual(expect.objectContaining({ text: 'Acheter du pain', repeat: { kind: 'none' } }));
    expect(sync).toHaveBeenCalled();
    expect(announce).toHaveBeenCalledWith('Rappel créé : Acheter du pain');
  });

  it('modifie un rappel touché, avec les sélecteurs du téléphone', async () => {
    mockGivenTime.current = new Date(2026, 11, 8, 19, 45, 0, 0);
    const sync = jest.spyOn(remindersApp, 'syncAppReminders');
    const requests = await openPage();
    sync.mockClear();

    await fireEvent.press(screen.getByRole('button', { name: /^Appeler le garage/ }));
    expect(screen.getByText('Modifier le rappel')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('reminder-time'));
    await fireEvent.press(screen.getByTestId('reminder-picker-set'));
    await fireEvent.press(screen.getByTestId('reminder-save'));

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Appeler le garage, aujourd’hui à 19:45' }),
      ).toBeOnTheScreen();
    });
    expect(requests.some((one) => one.method === 'PATCH')).toBe(true);
    expect(sync).toHaveBeenCalled();
  });

  it('annule un rappel après confirmation', async () => {
    const sync = jest.spyOn(remindersApp, 'syncAppReminders');
    await openPage();
    sync.mockClear();

    await fireEvent.press(screen.getByRole('button', { name: /^Appeler le garage/ }));
    await fireEvent.press(screen.getByTestId('reminder-cancel'));
    await fireEvent.press(screen.getByTestId('reminder-cancel-confirm'));

    await waitFor(() => {
      expect(textsIn('reminders-upcoming')).not.toContain('Appeler le garage');
    });
    expect(sync).toHaveBeenCalled();
  });

  it('dit l’échec d’une création dans le panneau, qui reste ouvert', async () => {
    const state = defaultState();
    await openPage(state);
    await fireEvent.press(screen.getByRole('button', { name: 'Nouveau rappel' }));
    await fireEvent.changeText(screen.getByTestId('reminder-text'), 'Acheter du pain');
    state.offline = true;
    await fireEvent.press(screen.getByTestId('reminder-save'));

    await screen.findByText('Murphy fait dodo : impossible de joindre le serveur.');
    expect(screen.getByTestId('reminder-panel')).toBeOnTheScreen();
  });

  it('« Arrêter » passe par la file des actions, et retire le minuteur', async () => {
    const stop = jest.spyOn(remindersApp, 'stopTimer').mockResolvedValue('sent');
    const state = defaultState();
    const timerId = state.timers[0]?.id;
    await openPage(state);

    state.timers = [];
    await fireEvent.press(screen.getByRole('button', { name: 'Arrêter le minuteur Pâtes' }));

    expect(stop).toHaveBeenCalledWith(timerId);
    await waitFor(() => {
      expect(screen.queryByTestId('timer-row')).not.toBeOnTheScreen();
    });
  });

  it('hors ligne, « Arrêter » retire le minuteur et dit que l’arrêt partira plus tard', async () => {
    jest.spyOn(remindersApp, 'stopTimer').mockResolvedValue('queued');
    await openPage();

    await fireEvent.press(screen.getByRole('button', { name: 'Arrêter le minuteur Pâtes' }));

    await screen.findByText(
      'Minuteur arrêté sur le téléphone. Le serveur le saura dès qu’il sera joignable.',
    );
    expect(screen.queryByTestId('timer-row')).not.toBeOnTheScreen();
  });

  it('le message de l’arrêt en attente s’efface quand une relecture réussie ne montre plus le minuteur (#520)', async () => {
    jest.spyOn(remindersApp, 'stopTimer').mockResolvedValue('queued');
    const state = defaultState();
    await openPage(state);
    await fireEvent.press(screen.getByRole('button', { name: 'Arrêter le minuteur Pâtes' }));
    const notice =
      'Minuteur arrêté sur le téléphone. Le serveur le saura dès qu’il sera joignable.';
    await screen.findByText(notice);

    // Une relecture qui échoue ne dit rien de l'arrêt : le message reste.
    state.offline = true;
    await act(async () => {
      notifyRemindersChanged();
      await Promise.resolve();
    });
    await screen.findByRole('button', { name: 'Pas pu actualiser. Réessayer' });
    expect(screen.getByText(notice)).toBeOnTheScreen();

    // Relu avec succès, le serveur montre encore le minuteur en marche : l'arrêt n'est pas
    // arrivé, le message reste.
    state.offline = false;
    await act(async () => {
      notifyRemindersChanged();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Pas pu actualiser. Réessayer' })).toBeNull();
    });
    expect(screen.getByText(notice)).toBeOnTheScreen();

    state.timers = [];
    await act(async () => {
      notifyRemindersChanged();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.queryByText(notice)).toBeNull();
    });
  });

  it('un minuteur fait avancer sa seule ligne chaque seconde, pas toute la page (#520)', async () => {
    const sections = jest.spyOn(reminderFormat, 'reminderSections');
    await openPage();
    expect(screen.getByTestId('timer-countdown')).toHaveTextContent('08:42');
    const before = sections.mock.calls.length;

    await act(() => {
      jest.advanceTimersByTime(5_000);
    });

    expect(screen.getByTestId('timer-countdown')).toHaveTextContent('08:37');
    expect(sections.mock.calls.length).toBe(before);
  });

  it('le retour ramène à l’écran d’avant, ou à l’accueil quand la page a ouvert l’appli', async () => {
    await openPage();
    const back = jest.spyOn(router, 'canGoBack').mockReturnValue(false);
    const replace = jest.spyOn(router, 'replace').mockImplementation(() => undefined);
    await fireEvent.press(screen.getByRole('button', { name: 'Retour' }));
    expect(back).toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith('/');
  });
});
