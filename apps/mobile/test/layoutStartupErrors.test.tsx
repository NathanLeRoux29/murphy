// Ce test écoute les rejets de promesse non gérés de Node.
/// <reference types="node" />
import { useFonts } from 'expo-font';
import { renderRouter, screen } from 'expo-router/testing-library';
import * as SplashScreen from 'expo-splash-screen';
import * as SystemUI from 'expo-system-ui';

import { useSettingsStore } from '../src/settings/store';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from './preloadRoutes';
import { resetSecureStore, seedSettings } from './secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('./secureStore')>('./secureStore').nativeSecureStoreMock,
);
// L'accueil ouvre une conversation : aucune requête ne part vers un vrai serveur, elle reste en attente.
jest.mock('../src/api/fetch', () => ({ fetch: jest.fn(() => new Promise(() => undefined)) }));

jest.mock('expo-font', () => ({
  ...jest.requireActual<object>('expo-font'),
  useFonts: jest.fn(() => [true, null]),
}));
jest.mock('expo-splash-screen', () => ({
  setOptions: jest.fn(),
  preventAutoHideAsync: jest.fn(() => Promise.reject(new Error('écran de démarrage absent'))),
  hide: jest.fn(),
}));
jest.mock('expo-system-ui', () => ({
  setBackgroundColorAsync: jest.fn(() => Promise.reject(new Error('fond indisponible'))),
}));

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

describe('layout racine, quand les appels de démarrage échouent', () => {
  beforeEach(() => {
    // Réglages complets : l'appli s'ouvre sur l'accueil, pas sur les Réglages.
    resetSecureStore();
    seedSettings();
    useSettingsStore.setState({ settings: undefined });
  });

  const unhandled: unknown[] = [];
  const recordUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
  };

  beforeAll(() => {
    process.on('unhandledRejection', recordUnhandled);
  });

  afterAll(() => {
    process.off('unhandledRejection', recordUnhandled);
  });

  it('rend quand même l’appli, sans rejet de promesse non géré', async () => {
    await renderRouter('./src/app');
    // Laisse Node signaler les rejets non gérés, émis après la file des microtâches. renderRouter
    // active les fausses minuteries : on revient aux vraies pour ce seul tour de boucle, sans attente.
    jest.useRealTimers();
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    expect(jest.mocked(useFonts)).toHaveBeenCalled();
    expect(SplashScreen.preventAutoHideAsync).toHaveBeenCalled();
    expect(SystemUI.setBackgroundColorAsync).toHaveBeenCalled();
    expect(screen.getByText('Salut, moi c’est Murphy.')).toBeOnTheScreen();
    expect(unhandled).toEqual([]);
  });
});
