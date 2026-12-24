import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ExpoConfig } from 'expo/config';

import withReleaseSigning, {
  applyReleaseSigning,
  RELEASE_SIGNING_PROPERTIES,
} from '../../plugins/withReleaseSigning';

// Le build.gradle de l'appli tel qu'`expo prebuild` l'écrit (gabarit d'Expo) : le plugin y
// branche la clé de publication de Murphy, lue dans des propriétés Gradle (deploy/murphy-apk).
const TEMPLATE = readFileSync(path.join(__dirname, 'appBuild.gradle'), 'utf8');

/** Le bloc `{ … }` qui suit `header` dans `gradle`, accolades équilibrées. */
function block(gradle: string, header: RegExp): string {
  const match = header.exec(gradle);
  if (match === null) throw new Error(`bloc introuvable : ${header.source}`);
  let depth = 0;
  for (let i = match.index; i < gradle.length; i += 1) {
    if (gradle[i] === '{') depth += 1;
    if (gradle[i] === '}') {
      depth -= 1;
      if (depth === 0) return gradle.slice(match.index, i + 1);
    }
  }
  throw new Error(`bloc non refermé : ${header.source}`);
}

describe('applyReleaseSigning', () => {
  const signed = applyReleaseSigning(TEMPLATE);

  it('lit les quatre propriétés Gradle MURPHY_RELEASE_*', () => {
    expect(RELEASE_SIGNING_PROPERTIES).toEqual([
      'MURPHY_RELEASE_STORE_FILE',
      'MURPHY_RELEASE_STORE_PASSWORD',
      'MURPHY_RELEASE_KEY_ALIAS',
      'MURPHY_RELEASE_KEY_PASSWORD',
    ]);
    for (const name of RELEASE_SIGNING_PROPERTIES) {
      expect(signed).toContain(`'${name}'`);
    }
  });

  it('ajoute une signingConfigs.release, seulement quand toutes les propriétés sont là', () => {
    const signingConfigs = block(signed, /^ {4}signingConfigs \{/m);
    expect(signingConfigs).toMatch(/if \(murphyReleaseSigning\) \{\s*release \{/);
    const release = block(signingConfigs, /release \{/);
    expect(release).toContain("storeFile file(findProperty('MURPHY_RELEASE_STORE_FILE'))");
    expect(release).toContain("storePassword findProperty('MURPHY_RELEASE_STORE_PASSWORD')");
    expect(release).toContain("keyAlias findProperty('MURPHY_RELEASE_KEY_ALIAS')");
    expect(release).toContain("keyPassword findProperty('MURPHY_RELEASE_KEY_PASSWORD')");
    // La clé de débogage reste déclarée : la construction debug et le repli de release s'en servent.
    expect(signingConfigs).toContain("storeFile file('debug.keystore')");
  });

  it('ne déclare la clé prête que si chacune des quatre propriétés est donnée et non vide', () => {
    const declaration = signed
      .split('\n')
      .find((line) => line.startsWith('def murphyReleaseSigning'));
    expect(declaration).toBe(
      `def murphyReleaseSigning = [${RELEASE_SIGNING_PROPERTIES.map((name) => `'${name}'`).join(', ')}].every { (findProperty(it) ?: '').toString() != '' }`,
    );
    // Déclarée avant le bloc android, qui la lit.
    expect(signed.indexOf('def murphyReleaseSigning')).toBeLessThan(signed.search(/^android \{/m));
  });

  it('fait signer la construction release par la clé de Murphy, sinon par la clé de débogage', () => {
    const buildTypes = block(signed, /^ {4}buildTypes \{/m);
    const release = block(buildTypes, /release \{/);
    expect(release).toMatch(
      /^\s*signingConfig murphyReleaseSigning \? signingConfigs\.release : signingConfigs\.debug\b/m,
    );
    expect(release).not.toMatch(/^\s*signingConfig signingConfigs\.debug\s*$/m);
    // La construction debug ne change pas.
    const debug = block(buildTypes, /debug \{/);
    expect(debug).toMatch(/^\s*signingConfig signingConfigs\.debug\s*$/m);
  });

  it('ne change rien d’autre au fichier', () => {
    // Retirer les lignes ajoutées et la ligne remplacée redonne le gabarit.
    const back = signed
      .replace(
        /^[ \t]*\/\/ @murphy-release-signing begin\n[\s\S]*?\/\/ @murphy-release-signing end\n/gm,
        '',
      )
      .replace(
        /signingConfig murphyReleaseSigning \? signingConfigs\.release : signingConfigs\.debug \/\/ @murphy-release-signing/,
        'signingConfig signingConfigs.debug',
      );
    expect(back).toBe(TEMPLATE);
  });

  it('n’écrit ni mot de passe, ni chemin, ni alias : seulement des noms de propriétés', () => {
    const added = signed.split('\n').filter((line) => !TEMPLATE.split('\n').includes(line));
    for (const line of added) {
      // Chaque chaîne entre apostrophes ajoutée est un nom de propriété MURPHY_RELEASE_*.
      for (const literal of line.match(/'[^']*'/g) ?? []) {
        expect([...RELEASE_SIGNING_PROPERTIES.map((name) => `'${name}'`), "''"]).toContain(literal);
      }
      expect(line).not.toMatch(/"/);
    }
  });

  it('est idempotent : un prebuild relancé sur le même dossier donne le même fichier', () => {
    expect(applyReleaseSigning(signed)).toBe(signed);
    expect(applyReleaseSigning(applyReleaseSigning(signed))).toBe(signed);
  });

  it('remplace un bloc d’une version précédente du plugin au lieu de l’empiler', () => {
    const stale = signed.replace(
      "storeFile file(findProperty('MURPHY_RELEASE_STORE_FILE'))",
      'storeFile file(ancienneVersion)',
    );
    expect(applyReleaseSigning(stale)).toBe(signed);
  });

  it('refuse un build.gradle dont la forme a changé, plutôt que de signer en silence avec la clé de débogage', () => {
    expect(() => applyReleaseSigning(TEMPLATE.replace(/signingConfigs \{/, 'signing {'))).toThrow(
      /signingConfigs/,
    );
    expect(() =>
      applyReleaseSigning(
        TEMPLATE.replace(
          /(release \{[^}]*?)signingConfig signingConfigs\.debug/,
          '$1signingConfig autreChose',
        ),
      ),
    ).toThrow(/buildTypes\.release/);
    // buildTypes avant signingConfigs : la config release serait lue avant d'être déclarée.
    const signingConfigs = block(TEMPLATE, /^ {4}signingConfigs \{/m);
    const buildTypes = block(TEMPLATE, /^ {4}buildTypes \{/m);
    const swapped = TEMPLATE.replace(signingConfigs, '@@SC@@')
      .replace(buildTypes, signingConfigs)
      .replace('@@SC@@', buildTypes);
    expect(() => applyReleaseSigning(swapped)).toThrow(/ordre/);
    expect(() => applyReleaseSigning(TEMPLATE.replace(/^android \{/m, 'androidx {'))).toThrow(
      /android/,
    );
  });
});

describe('withReleaseSigning', () => {
  const base: ExpoConfig = { name: 'Murphy', slug: 'murphy' };

  /** Lance le mod `appBuildGradle` posé par le plugin sur `contents`. */
  async function runMod(contents: string, language: string): Promise<string> {
    const config = withReleaseSigning({ ...base });
    const mod = (
      config as {
        mods?: { android?: { appBuildGradle?: (c: unknown) => Promise<{ modResults: unknown }> } };
      }
    ).mods?.android?.appBuildGradle;
    if (mod === undefined) throw new Error('mod appBuildGradle absent');
    const result = await mod({
      ...config,
      modResults: { contents, language, path: 'android/app/build.gradle' },
      modRequest: { platform: 'android', modName: 'appBuildGradle' },
    });
    return (result.modResults as { contents: string }).contents;
  }

  it('modifie le build.gradle de l’appli au prebuild', async () => {
    await expect(runMod(TEMPLATE, 'groovy')).resolves.toBe(applyReleaseSigning(TEMPLATE));
  });

  it('refuse un build.gradle en Kotlin (build.gradle.kts), qu’il ne sait pas modifier', async () => {
    await expect(runMod('android {}', 'kt')).rejects.toThrow(/Groovy/);
  });
});
