import * as ExpoNotifications from 'expo-notifications';
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { Alert, Linking } from 'react-native';

import { setRemindersExactAlarm, useRemindersPermission } from '../../src/reminders/state';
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
