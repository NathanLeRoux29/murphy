import { useFonts } from 'expo-font';
import { act, renderRouter, screen } from 'expo-router/testing-library';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { useState } from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { colors, fontFamily } from '../src/theme';

jest.mock('expo-font', () => ({
  ...jest.requireActual<object>('expo-font'),
  useFonts: jest.fn(),
}));
jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: jest.fn(() => Promise.resolve(true)),
  hide: jest.fn(),
}));
jest.mock('expo-system-ui', () => ({
  setBackgroundColorAsync: jest.fn(() => Promise.resolve()),
}));
jest.mock('expo-status-bar', () => ({
  StatusBar: jest.fn(() => null),
}));

const mockedUseFonts = jest.mocked(useFonts);

interface HostNode {
  type: string;
  props: Record<string, unknown>;
  children?: (HostNode | string)[] | null;
}

/** Props du premier élément natif de ce type dans l'arbre rendu. */
function findHostProps(tree: unknown, type: string): Record<string, unknown> {
  const pending = [tree];
  while (pending.length > 0) {
    const node = pending.shift();
    if (Array.isArray(node)) {
      pending.push(...(node as unknown[]));
    } else if (node !== null && typeof node === 'object') {
      const host = node as HostNode;
      if (host.type === type) return host.props;
      pending.push(...(host.children ?? []));
    }
  }
  throw new Error(`Aucun élément ${type} dans l’arbre rendu`);
}

describe('layout racine', () => {
  beforeEach(() => {
    mockedUseFonts.mockReset();
    jest.mocked(SplashScreen.hide).mockClear();
  });

  it('garde l’écran de démarrage dès le chargement du module', async () => {
    mockedUseFonts.mockReturnValue([true, null]);

    await renderRouter('./src/app');

    expect(SplashScreen.preventAutoHideAsync).toHaveBeenCalled();
  });

  it('charge Plus Jakarta Sans de 400 à 800 sous les noms du thème', async () => {
    mockedUseFonts.mockReturnValue([true, null]);

    await renderRouter('./src/app');

    const fontMap = mockedUseFonts.mock.calls[0]?.[0];
    expect(Object.keys(fontMap ?? {}).sort()).toEqual(Object.values(fontFamily).sort());
  });

  it('ne rend rien et garde l’écran de démarrage tant que la police n’est pas chargée', async () => {
    mockedUseFonts.mockReturnValue([false, null]);

    await renderRouter('./src/app');

    expect(screen.queryByText('Murphy')).toBeNull();
    expect(SplashScreen.hide).not.toHaveBeenCalled();
  });

  it('rend ses enfants et cache l’écran de démarrage une fois la police chargée', async () => {
    let finishLoading = (): void => {
      throw new Error('useFonts n’a pas été appelé');
    };
    mockedUseFonts.mockImplementation(() => {
      const [loaded, setLoaded] = useState(false);
      finishLoading = () => {
        setLoaded(true);
      };
      return [loaded, null];
    });
    await renderRouter('./src/app');
    expect(screen.queryByText('Murphy')).toBeNull();
    expect(SplashScreen.hide).not.toHaveBeenCalled();

    await act(() => {
      finishLoading();
    });

    expect(screen.getByText('Murphy')).toBeOnTheScreen();
    expect(SplashScreen.hide).toHaveBeenCalled();
  });

  it('rend quand même l’appli, avec la police du système, si la police ne se charge pas', async () => {
    mockedUseFonts.mockReturnValue([false, new Error('police introuvable')]);

    await renderRouter('./src/app');

    expect(screen.getByText('Murphy')).toBeOnTheScreen();
    expect(SplashScreen.hide).toHaveBeenCalled();
  });

  it('peint la pile d’écrans et ses en-têtes aux couleurs du thème sombre', async () => {
    mockedUseFonts.mockReturnValue([true, null]);

    await renderRouter('./src/app');

    const tree = screen.toJSON();
    expect(findHostProps(tree, 'RNSScreenStack')).toMatchObject({
      nativeContainerBackgroundColor: colors.background,
    });
    expect(findHostProps(tree, 'RNSScreenStackHeaderConfig')).toMatchObject({
      backgroundColor: colors.background,
      color: colors.textStrong,
      titleColor: colors.textStrong,
      titleFontFamily: fontFamily.semiBold,
    });
    expect(
      StyleSheet.flatten(
        findHostProps(tree, 'RNSScreenContentWrapper')['style'] as StyleProp<ViewStyle>,
      ),
    ).toMatchObject({ backgroundColor: colors.background });
  });

  it('passe le fond de la vue racine en noir et les icônes de la barre d’état en clair', async () => {
    mockedUseFonts.mockReturnValue([true, null]);

    await renderRouter('./src/app');

    expect(SystemUI.setBackgroundColorAsync).toHaveBeenCalledWith(colors.background);
    expect(StatusBar).toHaveBeenCalledWith(expect.objectContaining({ style: 'light' }), undefined);
  });
});
