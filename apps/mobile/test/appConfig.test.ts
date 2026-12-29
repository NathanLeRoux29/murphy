import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ConfigContext, ExpoConfig } from 'expo/config';

import appConfig from '../app.config';
import appJson from '../app.json';
import { applyReleaseSigning } from '../plugins/withReleaseSigning';
import { SPLASH_IMAGE_WIDTH } from '../src/components/StartupSplash';
import { colors } from '../src/theme';

const { expo } = appJson;

/** Ce que l'appli dit du micro (iOS), le même pour les deux greffons qui le déclarent. */
const MICROPHONE_TEXT = 'Murphy utilise le micro pour que tu lui dictes un message.';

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

  it('dessine au démarrage la mascotte à la taille de l’image native, pour un passage sans couture', () => {
    // L'écran dessiné par l'appli (StartupSplash) reprend `imageWidth` : la mascotte y a la même
    // taille et la même position (centrée) que sur l'écran natif.
    expect(expo.plugins).toContainEqual([
      'expo-splash-screen',
      expect.objectContaining({ imageWidth: SPLASH_IMAGE_WIDTH }),
    ]);
  });

  /** Les réglages d'Android donnés à expo-build-properties. */
  function buildProperties(): { usesCleartextTraffic?: boolean; extraProguardRules?: string } {
    const entry = expo.plugins.find(
      (plugin) => Array.isArray(plugin) && plugin[0] === 'expo-build-properties',
    ) as [string, { android: { usesCleartextTraffic?: boolean; extraProguardRules?: string } }];
    return entry[1].android;
  }

  it('autorise le HTTP en clair sur Android via expo-build-properties', () => {
    expect(buildProperties().usesCleartextTraffic).toBe(true);
  });

  it('garde pour R8 le constructeur des bases Room : sans lui, WorkManager (expo-background-task) plante l’APK au lancement', () => {
    expect(buildProperties().extraProguardRules).toContain(
      '-keep class * extends androidx.room.RoomDatabase { <init>(); }',
    );
  });

  it('déclare expo-secure-store, sans demande d’accès à Face ID', () => {
    // Le greffon exclut le stockage chiffré des sauvegardes Android ; `false` retire de l'Info.plist
    // iOS le texte NSFaceIDUsageDescription, inutile : l'appli ne demande pas de biométrie.
    expect(expo.plugins).toContainEqual(['expo-secure-store', { faceIDPermission: false }]);
  });

  it('déclare expo-image-picker : l’appareil photo avec un texte en français, sans bloquer le micro', () => {
    // `microphonePermission: false` ajouterait RECORD_AUDIO aux permissions bloquées d'Android : la
    // dictée (#413) ne pourrait plus demander le micro. Le texte est celui d'expo-audio.
    expect(expo.plugins).toContainEqual([
      'expo-image-picker',
      {
        cameraPermission: 'Murphy utilise l’appareil photo pour que tu lui envoies une photo.',
        photosPermission: false,
        microphonePermission: MICROPHONE_TEXT,
      },
    ]);
  });

  it('déclare expo-audio : le micro pour la dictée, sans lecture ni enregistrement en arrière-plan', () => {
    // Le greffon ajoute RECORD_AUDIO (demandée au premier micro touché) ; sans arrière-plan, il
    // n'ajoute ni service de premier plan ni sa permission.
    expect(expo.plugins).toContainEqual([
      'expo-audio',
      {
        microphonePermission: MICROPHONE_TEXT,
        recordAudioAndroid: true,
        enableBackgroundPlayback: false,
        enableBackgroundRecording: false,
      },
    ]);
  });

  it('déclare expo-notifications : la mascotte en icône, et la sonnerie du minuteur', () => {
    // La silhouette blanche de la mascotte (notification-icon.png), cadrée sur le glyphe ; le
    // son d'environ une minute, embarqué par le greffon dans les ressources brutes d'Android.
    expect(expo.plugins).toContainEqual([
      'expo-notifications',
      {
        icon: './assets/images/notification-icon.png',
        sounds: ['./assets/sounds/minuteur_alarme.wav'],
      },
    ]);
  });

  it('déclare expo-share-intent : « Partager vers Murphy » pour les documents lus, les images et les adresses, Android seul', () => {
    // Les formats que le serveur lit (sauf `text/plain`, que le module traite comme un texte
    // partagé, sans fichier) et les images, qui deviennent des photos en attente. Un seul fichier
    // comme plusieurs à la fois. Seul, `text/plain` : l'adresse d'une page partagée depuis le
    // navigateur (#587).
    const types = [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.oasis.opendocument.spreadsheet',
      'text/csv',
      'text/comma-separated-values',
      'text/tab-separated-values',
      'text/markdown',
      'text/x-markdown',
      'image/*',
    ];
    expect(expo.plugins).toContainEqual([
      'expo-share-intent',
      {
        androidIntentFilters: [...types, 'text/plain'],
        androidMultiIntentFilters: types,
        disableIOS: true,
      },
    ]);
  });

  it('demande sur Android les notifications, les alarmes exactes et l’installation des mises à jour', () => {
    // POST_NOTIFICATIONS est demandé à la première création d'un rappel. Les alarmes exactes
    // passent par SCHEDULE_EXACT_ALARM : USE_EXACT_ALARM est réservé par le Play Store aux
    // applis réveil ou agenda, et absent d'Android 12 et 12L. Le refus est demandé comme les
    // notifications, et la programmation continue sans (horaires alors approximatifs).
    // REQUEST_INSTALL_PACKAGES (#509) : sans elle, Android ne propose même pas « Autoriser depuis
    // cette source » et l'installateur refuse les nouvelles versions téléchargées par Murphy.
    expect(expo.android.permissions).toEqual([
      'android.permission.POST_NOTIFICATIONS',
      'android.permission.SCHEDULE_EXACT_ALARM',
      'android.permission.REQUEST_INSTALL_PACKAGES',
    ]);
  });

  it('ne demande sur Android aucun accès large au stockage : le sélecteur de photos s’en passe', () => {
    // expo-image-picker et expo-file-system déclarent la lecture et l'écriture du stockage
    // (Android 12 et avant) : le sélecteur de photos du système et le fournisseur de fichiers de
    // l'appareil photo n'en ont pas besoin. Seule CAMERA s'ajoute (le micro est bloqué par le greffon).
    expect(expo.android.blockedPermissions).toEqual([
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
    ]);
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

describe('app.config.ts', () => {
  const projectRoot = path.join(__dirname, '..');
  const roots: string[] = [];

  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  function context(root: string): ConfigContext {
    return {
      projectRoot: root,
      staticConfigPath: path.join(root, 'app.json'),
      packageJsonPath: path.join(root, 'package.json'),
      // app.json read as JSON: its strings are not narrowed to Expo's literal types.
      config: expo as Partial<ExpoConfig>,
    };
  }

  /** A project at `<tmp>/apps/mobile` whose `<tmp>/scripts/version.sh` is `script`, if given. */
  function fakeProject(script?: string): string {
    const root = mkdtempSync(path.join(tmpdir(), 'murphy-app-config-'));
    roots.push(root);
    const mobile = path.join(root, 'apps', 'mobile');
    mkdirSync(mobile, { recursive: true });
    if (script !== undefined) {
      mkdirSync(path.join(root, 'scripts'));
      writeFileSync(path.join(root, 'scripts', 'version.sh'), `#!/usr/bin/env bash\n${script}\n`);
    }
    return mobile;
  }

  it('reprend app.json tel quel, avec la version et le versionCode d’Android en plus', () => {
    const config = appConfig(context(fakeProject('echo 0.1.57')));
    // `mods` : les modifications des fichiers natifs, posées par le greffon de signature (test
    // suivant) ; toEqual tient une propriété `undefined` pour absente.
    expect({ ...config, mods: undefined }).toEqual({
      ...expo,
      version: '0.1.57',
      android: { ...expo.android, versionCode: 57 },
    });
  });

  it('branche la clé de publication de Murphy sur le build.gradle de l’appli (#507)', async () => {
    // Sans les propriétés MURPHY_RELEASE_*, le greffon laisse la clé de débogage (CI, essais).
    const config = appConfig(context(fakeProject('echo 0.1.57')));
    const { mods } = config as {
      mods?: { android?: { appBuildGradle?: (c: unknown) => Promise<{ modResults: unknown }> } };
    };
    const mod = mods?.android?.appBuildGradle;
    if (mod === undefined) throw new Error('mod appBuildGradle absent');
    const gradle = readFileSync(path.join(__dirname, 'plugins', 'appBuild.gradle'), 'utf8');
    const result = await mod({
      ...config,
      modResults: { contents: gradle, language: 'groovy', path: 'android/app/build.gradle' },
      modRequest: { platform: 'android', modName: 'appBuildGradle' },
    });
    expect((result.modResults as { contents: string }).contents).toBe(applyReleaseSigning(gradle));
  });

  it('n’écrit pas de version dans app.json : elle est calculée au build', () => {
    expect(expo).not.toHaveProperty('version');
    expect(expo.android).not.toHaveProperty('versionCode');
  });

  it('version 0.1.N et versionCode N : chaque APK est une mise à jour pour Android', () => {
    const config = appConfig(context(fakeProject('echo 0.1.193')));
    expect(config.version).toBe('0.1.193');
    expect(config.android?.versionCode).toBe(193);
  });

  it('garde la version « dev » de scripts/version.sh, avec le versionCode 1', () => {
    const config = appConfig(context(fakeProject('echo 0.1.0-dev')));
    expect(config.version).toBe('0.1.0-dev');
    expect(config.android?.versionCode).toBe(1);
  });

  it('retombe sur la version du package.json + « dev » quand le script manque ou échoue', () => {
    for (const mobile of [fakeProject(), fakeProject('echo 0.1.12\nexit 1')]) {
      const config = appConfig(context(mobile));
      expect(config.version).toBe('0.1.0-dev');
      expect(config.android?.versionCode).toBe(1);
    }
  });

  it('dans ce dépôt, rend ce que calcule scripts/version.sh', () => {
    const script = path.join(projectRoot, '..', '..', 'scripts', 'version.sh');
    const expected = execFileSync('bash', [script], { encoding: 'utf8' }).trim();
    expect(expected).toMatch(/^0\.1\.(?:[1-9]\d*|0-dev)$/);
    expect(appConfig(context(projectRoot)).version).toBe(expected);
  });
});
