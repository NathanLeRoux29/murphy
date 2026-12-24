import type { AppRelease } from '@murphy/shared';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet, type ViewStyle } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { AppUpdateBanner } from '../../src/components/AppUpdateBanner';
import { AppUpdateSection } from '../../src/components/AppUpdateSection';
import { AppUpdateSheet } from '../../src/components/AppUpdateSheet';
import { colors, MIN_TOUCH } from '../../src/theme';
import {
  answerUpdateExplanation,
  checkAppUpdateNow,
  hideAppUpdateBanner,
  installAppUpdate,
  useAppUpdateStore,
} from '../../src/updates/app';
import type { UpdateStatus } from '../../src/updates/check';

jest.mock('../../src/updates/app', () => {
  const { create } = jest.requireActual<typeof import('zustand')>('zustand');
  return {
    useAppUpdateStore: create(() => ({
      status: { kind: 'idle' },
      hidden: null,
      checking: false,
      explaining: false,
    })),
    installedVersion: () => ({ version: '0.1.254', versionCode: 254 }),
    checkAppUpdateNow: jest.fn(() => Promise.resolve()),
    installAppUpdate: jest.fn(() => Promise.resolve('launched')),
    hideAppUpdateBanner: jest.fn(() => Promise.resolve()),
    answerUpdateExplanation: jest.fn(),
  };
});

const MIB = 1024 * 1024;
const NEXT: AppRelease = {
  version: '0.1.262',
  versionCode: 262,
  size: 38 * MIB,
  sha256: 'a'.repeat(64),
};

async function show(
  status: UpdateStatus,
  more: { hidden?: number | null; checking?: boolean } = {},
): Promise<void> {
  await act(() => {
    useAppUpdateStore.setState({ status, hidden: null, checking: false, ...more });
  });
}

function minHeightOf(label: string): number {
  const button = screen.getByRole('button', { name: label });
  const style = StyleSheet.flatten(button.props['style'] as ViewStyle) ?? {};
  return typeof style.minHeight === 'number' ? style.minHeight : 0;
}

beforeEach(() => {
  jest.clearAllMocks();
  useAppUpdateStore.setState({
    status: { kind: 'idle' },
    hidden: null,
    checking: false,
    explaining: false,
  });
});

describe('Réglages › Application (#509)', () => {
  it('dit la version installée, et propose de vérifier avant toute vérification', async () => {
    await render(<AppUpdateSection />);
    expect(screen.getByRole('header', { name: 'Application' })).toBeOnTheScreen();
    expect(screen.getByText('Version 0.1.254')).toBeOnTheScreen();
    expect(screen.queryByTestId('app-update-state')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Vérifier maintenant' }));
    expect(checkAppUpdateNow).toHaveBeenCalledTimes(1);
    expect(minHeightOf('Vérifier maintenant')).toBeGreaterThanOrEqual(MIN_TOUCH);
  });

  it('à jour : l’heure de la vérification, et « Vérifier maintenant »', async () => {
    await render(<AppUpdateSection />);
    await show({ kind: 'up-to-date', checkedAt: new Date(2026, 11, 24, 10, 42).getTime() });
    expect(screen.getByText('À jour · vérifié à 10 h 42')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Vérifier maintenant' })).toBeOnTheScreen();
  });

  it('pendant une vérification à la main, le bouton attend', async () => {
    await render(<AppUpdateSection />);
    await show({ kind: 'idle' }, { checking: true });
    const button = screen.getByRole('button', { name: 'Vérifier maintenant' });
    expect(button).toBeDisabled();
    expect(button).toBeBusy();
  });

  it('en téléchargement : la taille, la barre, et aucun bouton', async () => {
    await render(<AppUpdateSection />);
    await show({ kind: 'downloading', release: NEXT, written: 19 * MIB });
    expect(screen.getByText('Version 0.1.262 en téléchargement · 19 Mo sur 38')).toBeOnTheScreen();
    expect(screen.getByRole('progressbar')).toHaveProp('accessibilityValue', {
      min: 0,
      max: 100,
      now: 50,
    });
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('prête : « Installer la version … » ouvre l’installation', async () => {
    await render(<AppUpdateSection />);
    await show({ kind: 'ready', release: NEXT });
    expect(screen.getByText('Version 0.1.262 prête')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Installer la version 0.1.262' }));
    expect(installAppUpdate).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Vérifier maintenant' })).toBeNull();
  });

  it('échec : l’explication, et « Réessayer »', async () => {
    await render(<AppUpdateSection />);
    await show({ kind: 'failed', release: NEXT });
    expect(
      screen.getByText(
        'Le téléchargement de la version 0.1.262 a échoué. Nouvel essai à la prochaine vérification.',
      ),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Réessayer' }));
    expect(checkAppUpdateNow).toHaveBeenCalledTimes(1);
  });
});

describe('le bandeau de l’accueil (#509)', () => {
  it('ne se montre que pour une version prête', async () => {
    await render(<AppUpdateBanner />);
    expect(screen.queryByTestId('update-banner')).toBeNull();
    await show({ kind: 'downloading', release: NEXT, written: 0 });
    expect(screen.queryByTestId('update-banner')).toBeNull();
    await show({ kind: 'ready', release: NEXT });
    expect(screen.getByTestId('update-banner')).toBeOnTheScreen();
    expect(screen.getByText('Version 0.1.262')).toBeOnTheScreen();
  });

  it('« Installer » ouvre l’installation, la croix le cache pour cette version', async () => {
    await render(<AppUpdateBanner />);
    await show({ kind: 'ready', release: NEXT });
    await fireEvent.press(screen.getByRole('button', { name: 'Installer la version 0.1.262' }));
    expect(installAppUpdate).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Cacher la mise à jour' }));
    expect(hideAppUpdateBanner).toHaveBeenCalledWith(262);
    expect(minHeightOf('Cacher la mise à jour')).toBeGreaterThanOrEqual(MIN_TOUCH);
    expect(minHeightOf('Installer la version 0.1.262')).toBeGreaterThanOrEqual(MIN_TOUCH);
  });

  it('a l’allure de la maquette : fond violet sombre, « Installer » en bouton plein', async () => {
    await render(<AppUpdateBanner />);
    await show({ kind: 'ready', release: NEXT });
    const banner = StyleSheet.flatten(
      screen.getByTestId('update-banner').props['style'] as ViewStyle,
    );
    expect(banner).toMatchObject({
      backgroundColor: colors.accentDim,
      borderColor: colors.accentBorder,
    });
    const pill = StyleSheet.flatten(
      screen.getByTestId('update-banner-install').props['style'] as ViewStyle,
    );
    expect(pill?.backgroundColor).toBe(colors.primaryButton);
  });

  it('reste caché pour la version cachée, et revient pour la suivante', async () => {
    await render(<AppUpdateBanner />);
    await show({ kind: 'ready', release: NEXT }, { hidden: 262 });
    expect(screen.queryByTestId('update-banner')).toBeNull();
    await show(
      { kind: 'ready', release: { ...NEXT, version: '0.1.263', versionCode: 263 } },
      {
        hidden: 262,
      },
    );
    expect(screen.getByTestId('update-banner')).toBeOnTheScreen();
  });
});

describe('l’explication de l’autorisation (#509)', () => {
  it('ne se montre que pendant que l’installation l’attend', async () => {
    await render(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 320, height: 640 },
          insets: { top: 24, bottom: 16, left: 0, right: 0 },
        }}
      >
        <AppUpdateSheet />
      </SafeAreaProvider>,
    );
    expect(screen.queryByTestId('update-permission')).toBeNull();
    await act(() => {
      useAppUpdateStore.setState({ explaining: true });
    });
    expect(screen.getByRole('header', { name: 'Autoriser les mises à jour' })).toBeOnTheScreen();
    expect(
      screen.getByText(
        'Pour installer ses nouvelles versions, Murphy a besoin d’une autorisation d’Android, à donner une seule fois : « Autoriser depuis cette source ».',
      ),
    ).toBeOnTheScreen();
  });

  it('« Ouvrir le réglage » et « Pas maintenant » répondent', async () => {
    await render(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 320, height: 640 },
          insets: { top: 24, bottom: 16, left: 0, right: 0 },
        }}
      >
        <AppUpdateSheet />
      </SafeAreaProvider>,
    );
    await act(() => {
      useAppUpdateStore.setState({ explaining: true });
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Ouvrir le réglage' }));
    expect(answerUpdateExplanation).toHaveBeenLastCalledWith(true);
    await fireEvent.press(screen.getByRole('button', { name: 'Pas maintenant' }));
    expect(answerUpdateExplanation).toHaveBeenLastCalledWith(false);
  });
});
