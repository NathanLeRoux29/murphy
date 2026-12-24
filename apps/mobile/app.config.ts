import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { ConfigContext, ExpoConfig } from 'expo/config';

import packageJson from './package.json';
import withReleaseSigning from './plugins/withReleaseSigning.ts';

/** Android's `versionCode` of a version outside git (`0.1.0-dev`): any APK built after wins. */
const DEV_VERSION_CODE = 1;

/**
 * The version of the app, `0.1.N`, computed at build time by `scripts/version.sh` at the root of
 * the repository (N = the commits of HEAD). Without the script, or when it fails, the version of
 * the package.json followed by `-dev`.
 */
function appVersion(projectRoot: string): string {
  const script = path.join(projectRoot, '..', '..', 'scripts', 'version.sh');
  try {
    const version = execFileSync('bash', [script], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (version !== '') return version;
  } catch {
    // No git, no script, an unreadable package.json: the fallback below.
  }
  return `${packageJson.version}-dev`;
}

/** N of `0.1.N`: Android installs an APK over another only when its `versionCode` is higher. */
function versionCodeOf(version: string): number {
  const patch = /^\d+\.\d+\.(\d+)$/u.exec(version)?.[1];
  return patch === undefined ? DEV_VERSION_CODE : Number(patch);
}

/**
 * app.json, with the version computed at build time (#296) and Murphy's release signing (#507).
 * The plugin is imported with its extension: Expo loads it with Node, which strips its types.
 */
export default function appConfig({ projectRoot, config }: ConfigContext): ExpoConfig {
  const version = appVersion(projectRoot);
  return withReleaseSigning({
    ...config,
    name: config.name ?? 'Murphy',
    slug: config.slug ?? 'murphy',
    version,
    android: { ...config.android, versionCode: versionCodeOf(version) },
  });
}
