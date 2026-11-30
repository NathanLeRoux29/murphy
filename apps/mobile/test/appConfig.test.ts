import appJson from '../app.json';
import { colors } from '../src/theme';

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

  it('peint la vue racine native en noir avant même le démarrage du JavaScript', () => {
    expect(expo).toHaveProperty('backgroundColor', colors.background);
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

  it('déclare expo-secure-store, sans demande d’accès à Face ID', () => {
    // Le greffon exclut le stockage chiffré des sauvegardes Android ; `false` retire de l'Info.plist
    // iOS le texte NSFaceIDUsageDescription, inutile : l'appli ne demande pas de biométrie.
    expect(expo.plugins).toContainEqual(['expo-secure-store', { faceIDPermission: false }]);
  });

  it('ne garde pas la prise en charge du web', () => {
    expect(expo).not.toHaveProperty('web');
  });

  it('porte l’identifiant du projet EAS, écrit par eas init', () => {
    // L'identifiant n'est pas secret et est nécessaire aux builds EAS. Le nom du compte Expo
    // (`owner`) ne doit jamais être committé : eas init peut l'écrire à côté de l'identifiant.
    expect(expo.extra.eas.projectId).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(expo.extra.eas).not.toHaveProperty('owner');
  });
});
