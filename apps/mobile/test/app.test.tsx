import { renderRouter, screen } from 'expo-router/testing-library';

import { useSettingsStore } from '../src/settings/store';
import { colors, fontFamily } from '../src/theme';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from './preloadRoutes';
import { resetSecureStore, seedSettings } from './secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('./secureStore')>('./secureStore').nativeSecureStoreMock,
);
// L'accueil ouvre une conversation : aucune requête ne part vers un vrai serveur, elle reste en attente.
jest.mock('../src/api/fetch', () => ({ fetch: jest.fn(() => new Promise(() => undefined)) }));

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

describe('écran racine', () => {
  beforeEach(() => {
    // Réglages complets : l'appli s'ouvre sur l'accueil, pas sur les Réglages.
    resetSecureStore();
    seedSettings();
    useSettingsStore.setState({ settings: undefined });
  });

  it('affiche « Murphy » à la racine', async () => {
    await renderRouter('./src/app');

    expect(screen).toHavePathname('/');
    expect(await screen.findByText('Murphy')).toBeOnTheScreen();
  });

  it('écrit « Murphy » en blanc, en Plus Jakarta Sans, sur le fond noir du thème', async () => {
    await renderRouter('./src/app');

    expect(await screen.findByText('Murphy')).toHaveStyle({
      color: colors.textStrong,
      fontFamily: fontFamily.extraBold,
    });
    expect(screen.getByTestId('home-screen')).toHaveStyle({ backgroundColor: colors.background });
  });
});
