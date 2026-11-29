import appJson from '../app.json';

const { expo } = appJson;

describe('app.json', () => {
  it('nomme l’appli Murphy, sans identifiant personnel', () => {
    expect(expo.name).toBe('Murphy');
    expect(expo.slug).toBe('murphy');
    expect(expo.android.package).toBe('dev.murphy.app');
    expect(expo).not.toHaveProperty('owner');
  });

  it('impose le thème sombre et désactive les mises à jour à distance', () => {
    expect(expo.userInterfaceStyle).toBe('dark');
    expect(expo.updates.enabled).toBe(false);
  });

  it('affiche l’écran de démarrage et le fond de l’icône Android sur du noir', () => {
    expect(expo.plugins).toContainEqual([
      'expo-splash-screen',
      expect.objectContaining({ backgroundColor: '#000000' }),
    ]);
    expect(expo.android.adaptiveIcon.backgroundColor).toBe('#000000');
  });

  it('autorise le HTTP en clair sur Android via expo-build-properties', () => {
    expect(expo.plugins).toContainEqual([
      'expo-build-properties',
      { android: { usesCleartextTraffic: true } },
    ]);
  });

  it('déclare expo-secure-store, qui exclut le stockage chiffré des sauvegardes Android', () => {
    expect(expo.plugins).toContain('expo-secure-store');
  });

  it('ne garde pas la prise en charge du web', () => {
    expect(expo).not.toHaveProperty('web');
  });
});
