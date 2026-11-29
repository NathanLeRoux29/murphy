import { renderRouter, screen } from 'expo-router/testing-library';

import { useSettingsStore } from '../src/settings/store';
import { colors, fontFamily } from '../src/theme';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from './preloadRoutes';
import { resetSecureStore, seedSettings } from './secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('./secureStore')>('./secureStore').nativeSecureStoreMock,
);
// L'accueil lit la liste des conversations : aucune requête ne part vers un vrai serveur, elle reste en attente.
jest.mock('../src/api/fetch', () => ({ fetch: jest.fn(() => new Promise(() => undefined)) }));

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

describe('écran racine', () => {
  beforeEach(() => {
    // Réglages complets : l'appli s'ouvre sur l'accueil, pas sur les Réglages.
    resetSecureStore();
    seedSettings();
    useSettingsStore.setState({ settings: undefined });
  });

  it('affiche Nouvelle discussion à la racine', async () => {
    await renderRouter('./src/app');

    expect(screen).toHavePathname('/');
    expect(await screen.findByText('Salut, moi c’est Murphy.')).toBeOnTheScreen();
  });

  it('écrit le salut de Murphy en blanc, en Plus Jakarta Sans, sur le fond noir du thème', async () => {
    await renderRouter('./src/app');

    expect(await screen.findByText('Salut, moi c’est Murphy.')).toHaveStyle({
      color: colors.textStrong,
      fontFamily: fontFamily.extraBold,
    });
    expect(screen.getByTestId('home-screen')).toHaveStyle({ backgroundColor: colors.background });
  });
});
