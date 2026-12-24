import { type ConfigPlugin, withAppBuildGradle } from 'expo/config-plugins';

/**
 * The Gradle properties that give Murphy's own release key (issue #507): the path of the keystore,
 * its password, the alias of the key and its password. `deploy/murphy-apk` passes them through the
 * environment (`ORG_GRADLE_PROJECT_…`), read from a file outside the repository; without all four,
 * the release build keeps the debug key (CI, test builds).
 */
export const RELEASE_SIGNING_PROPERTIES = [
  'MURPHY_RELEASE_STORE_FILE',
  'MURPHY_RELEASE_STORE_PASSWORD',
  'MURPHY_RELEASE_KEY_ALIAS',
  'MURPHY_RELEASE_KEY_PASSWORD',
] as const;

const TAG = '@murphy-release-signing';
const BEGIN = `// ${TAG} begin`;
const END = `// ${TAG} end`;

/** The line of the template that signs the release build with the debug key. */
const DEBUG_SIGNING = 'signingConfig signingConfigs.debug';
const RELEASE_SIGNING = `signingConfig murphyReleaseSigning ? signingConfigs.release : signingConfigs.debug // ${TAG}`;

/** A block added by this plugin, markers included: removed before adding it again. */
const ADDED_BLOCK = new RegExp(
  String.raw`^[ \t]*// ${TAG} begin\n[\s\S]*?^[ \t]*// ${TAG} end\n`,
  'gm',
);

/** The line before `android {`: true when the four properties are given, and not empty. */
const READY = [
  BEGIN,
  "// Murphy's release key, given by deploy/murphy-apk; without it, release builds keep the debug key.",
  `def murphyReleaseSigning = [${RELEASE_SIGNING_PROPERTIES.map((name) => `'${name}'`).join(', ')}].every { (findProperty(it) ?: '').toString() != '' }`,
  END,
  '',
].join('\n');

/** The release signing config, declared only when the key is given, indented by `indent`. */
function releaseConfig(indent: string): string {
  const [storeFile, storePassword, keyAlias, keyPassword] = RELEASE_SIGNING_PROPERTIES;
  return [
    BEGIN,
    'if (murphyReleaseSigning) {',
    '    release {',
    `        storeFile file(findProperty('${storeFile}'))`,
    `        storePassword findProperty('${storePassword}')`,
    `        keyAlias findProperty('${keyAlias}')`,
    `        keyPassword findProperty('${keyPassword}')`,
    '    }',
    '}',
    END,
  ]
    .map((line) => `${indent}${line}\n`)
    .join('');
}

/** `android/app/build.gradle` without anything this plugin added: the template's form. */
function removeReleaseSigning(gradle: string): string {
  return gradle.replace(ADDED_BLOCK, '').replaceAll(RELEASE_SIGNING, DEBUG_SIGNING);
}

function shapeChanged(what: string): Error {
  return new Error(
    `withReleaseSigning : ${what} introuvable dans android/app/build.gradle (le gabarit d'Expo a changé) : ` +
      'adapter apps/mobile/plugins/withReleaseSigning.ts plutôt que de signer avec la clé de débogage.',
  );
}

/**
 * Adds Murphy's release signing to the `android/app/build.gradle` of Expo's template: a
 * `signingConfigs.release` read from the `MURPHY_RELEASE_*` Gradle properties, used by
 * `buildTypes.release` only when all of them are given. Idempotent: what a previous run added is
 * removed first, so that a prebuild run again over the same folder gives the same file. Throws when
 * the template no longer has the expected shape, rather than leaving the debug key in silence.
 */
export function applyReleaseSigning(gradle: string): string {
  const clean = removeReleaseSigning(gradle);

  const android = /^android \{/m.exec(clean);
  if (android === null) throw shapeChanged('le bloc android');

  // The debug config of `signingConfigs`, first in the block: the release config goes after it.
  const debugConfig = /^([ \t]*)signingConfigs \{\n([ \t]*)debug \{[^}]*\}\n/m.exec(clean);
  if (debugConfig === null) throw shapeChanged('le bloc signingConfigs (avec sa config debug)');

  // The signing line of `buildTypes.release`, before any closing brace of the block.
  const releaseType =
    /^[ \t]*buildTypes \{[\s\S]*?^[ \t]*release \{[^}]*?signingConfig signingConfigs\.debug/m.exec(
      clean,
    );
  if (releaseType === null) throw shapeChanged('la signature de buildTypes.release');

  const afterDebug = debugConfig.index + debugConfig[0].length;
  const releaseLine = releaseType.index + releaseType[0].length - DEBUG_SIGNING.length;
  // `murphyReleaseSigning`, then `signingConfigs.release`, are declared before they are read.
  if (!(android.index < debugConfig.index && afterDebug <= releaseType.index)) {
    throw shapeChanged('l’ordre android, signingConfigs, buildTypes');
  }
  const indent = debugConfig[2] ?? '';
  return (
    clean.slice(0, android.index) +
    READY +
    clean.slice(android.index, afterDebug) +
    releaseConfig(indent) +
    clean.slice(afterDebug, releaseLine) +
    RELEASE_SIGNING +
    clean.slice(releaseLine + DEBUG_SIGNING.length)
  );
}

/** The Expo config plugin: applies {@link applyReleaseSigning} at each prebuild. */
const withReleaseSigning: ConfigPlugin = (config) =>
  withAppBuildGradle(config, (gradleConfig) => {
    if (gradleConfig.modResults.language !== 'groovy') {
      throw new Error(
        'withReleaseSigning : android/app/build.gradle doit être en Groovy pour recevoir la clé de Murphy.',
      );
    }
    gradleConfig.modResults.contents = applyReleaseSigning(gradleConfig.modResults.contents);
    return gradleConfig;
  });

export default withReleaseSigning;
