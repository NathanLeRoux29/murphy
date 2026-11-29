import { renderRouter, screen } from 'expo-router/testing-library';

import { colors, fontFamily } from '../src/theme';

describe('écran racine', () => {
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
