import { renderRouter, screen } from 'expo-router/testing-library';

describe('écran racine', () => {
  it('affiche « Murphy » à la racine', async () => {
    await renderRouter('./src/app');

    expect(screen).toHavePathname('/');
    expect(screen.getByText('Murphy')).toBeOnTheScreen();
  });
});
