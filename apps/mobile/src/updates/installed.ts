/**
 * The version of the app installed (#509), as `app.config.ts` wrote it at build time: `0.1.N`,
 * and Android's `versionCode` N. Outside git (`0.1.0-dev`), or without a config, the versionCode is
 * 1, as `app.config.ts` gives it: any version built after is higher.
 */

const DEV_VERSION_CODE = 1;

/** The part of the Expo config read here. */
interface VersionConfig {
  version?: string;
  android?: { versionCode?: number };
}

export function installedVersionOf(config: VersionConfig | null | undefined): {
  version: string;
  versionCode: number;
} {
  const version = config?.version ?? 'inconnue';
  const given = config?.android?.versionCode;
  if (typeof given === 'number' && Number.isInteger(given) && given > 0) {
    return { version, versionCode: given };
  }
  const patch = /^\d+\.\d+\.(\d+)$/u.exec(version)?.[1];
  const versionCode = patch === undefined ? DEV_VERSION_CODE : Number(patch);
  return { version, versionCode: versionCode > 0 ? versionCode : DEV_VERSION_CODE };
}
