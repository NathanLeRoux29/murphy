import * as ExpoNotifications from 'expo-notifications';
import { renderRouter, screen, waitFor } from 'expo-router/testing-library';

import { useRemindersPermission } from '../../src/reminders/state';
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
  useRemindersPermission.getState().update('unknown');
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
});
