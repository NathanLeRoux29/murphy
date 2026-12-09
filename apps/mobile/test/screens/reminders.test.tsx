import * as ExpoNotifications from 'expo-notifications';
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { Alert, Linking } from 'react-native';

import { setRemindersExactAlarm, useRemindersPermission } from '../../src/reminders/state';
import * as remindersApp from '../../src/reminders/app';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({
  fetch: jest.fn(() => Promise.reject(new Error('offline'))),
}));

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  useRemindersPermission.getState().update('unknown', true);
  setRemindersExactAlarm('unknown');
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('l’écran Rappels, minimal jusqu’à l’issue #282', () => {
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

  it('montre que les rappels s’afficheront ici', async () => {
    await renderRouter('./src/app', { initialUrl: '/reminders' });
    expect(screen.getByText('Les rappels s’afficheront ici.')).toBeOnTheScreen();
  });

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
