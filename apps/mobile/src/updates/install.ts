import type { AppRelease } from '@murphy/shared';

/**
 * The installation of a version ready (#509): Android's installer, opened on the APK of the cache.
 * Android installs an app it downloaded itself only with the permission « Installer des applis
 * inconnues », given once in its settings: when it is missing, the app explains why first (mockup,
 * part 2), then opens that setting; back with the permission, the installation goes on.
 */

export interface InstallDeps {
  /**
   * Whether the permission is given (`canRequestPackageInstalls`); `null` when the app cannot
   * tell (its native module missing): the explanation then comes at the first « Installer » only.
   */
  canRequestInstalls(): boolean | null;
  /** Whether the explanation was accepted once, for when the app cannot tell. */
  explained: { get(): boolean; set(): Promise<void> };
  /** The explanation: `true` for « Ouvrir le réglage », `false` for « Pas maintenant ». */
  explain(): Promise<boolean>;
  /** Android's setting « Installer des applis inconnues » for Murphy; resolves at the return. */
  openInstallSettings(): Promise<void>;
  /** Android's installer on the APK of `release`. */
  launchInstaller(release: AppRelease): Promise<void>;
}

/**
 * What became of « Installer »: the installer opened (`launched`), the explanation answered « Pas
 * maintenant » (`declined`), or the owner back from the setting without the permission (`refused`).
 */
export type InstallOutcome = 'launched' | 'declined' | 'refused';

export async function installUpdate(
  release: AppRelease,
  deps: InstallDeps,
): Promise<InstallOutcome> {
  const allowed = deps.canRequestInstalls();
  if (allowed === false || (allowed === null && !deps.explained.get())) {
    if (!(await deps.explain())) return 'declined';
    await deps.explained.set();
    await deps.openInstallSettings();
    if (deps.canRequestInstalls() === false) return 'refused';
  }
  await deps.launchInstaller(release);
  return 'launched';
}
