import easJson from '../eas.json';

const { build } = easJson;

describe('eas.json', () => {
  it('prépare les trois profils du plan : development, preview et production', () => {
    expect(Object.keys(build).sort()).toEqual(['development', 'preview', 'production']);
  });

  it('fait de preview un APK à installer soi-même (distribution interne)', () => {
    // L'APK de la tâche 15 remplace Expo Go : il s'installe à la main, sans magasin d'applications.
    expect(build.preview).toMatchObject({
      distribution: 'internal',
      android: { buildType: 'apk' },
    });
  });

  it('production produit un app-bundle, format demandé par les magasins d’applications', () => {
    expect(build.production).toMatchObject({ android: { buildType: 'app-bundle' } });
  });

  it('met development sur le téléphone, branché au serveur de développement', () => {
    expect(build.development).toMatchObject({
      developmentClient: true,
      distribution: 'internal',
    });
  });
});
