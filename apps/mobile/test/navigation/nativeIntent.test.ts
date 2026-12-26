import { redirectSystemPath } from '../../src/app/+native-intent';

/**
 * Le retour de la page de Google (`murphy://google?attempt=…`) appartient à la session ouverte par
 * l'écran Réglages › Google : Expo Router ne doit pas en faire une navigation (une route inconnue
 * s'ouvrirait par-dessus l'écran). Appli fermée entre-temps, il ouvre l'écran Réglages › Google.
 */
describe('+native-intent', () => {
  it.each(['murphy://google?attempt=abc', 'murphy://google', '/google?attempt=abc'])(
    'laisse %s à la session de connexion, appli ouverte',
    (path) => {
      expect(redirectSystemPath({ path, initial: false })).toBeNull();
    },
  );

  it('ouvre Réglages › Google quand le retour lance l’appli', () => {
    expect(redirectSystemPath({ path: 'murphy://google?attempt=abc', initial: true })).toBe(
      '/google-settings',
    );
  });

  it.each([
    'murphy://google-settings',
    'murphy://googleplus',
    'murphy://lists/12',
    '/briefing-settings',
    'https://exemple.test/google',
  ])('laisse passer les autres liens tels quels (%s)', (path) => {
    expect(redirectSystemPath({ path, initial: false })).toBe(path);
    expect(redirectSystemPath({ path, initial: true })).toBe(path);
  });
});
