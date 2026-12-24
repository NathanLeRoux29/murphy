import type { AppRelease } from '@murphy/shared';

import { installUpdate, type InstallDeps } from '../../src/updates/install';

const RELEASE: AppRelease = {
  version: '0.1.262',
  versionCode: 262,
  size: 38_000_000,
  sha256: 'a'.repeat(64),
};

/**
 * An Android whose permission « Installer des applis inconnues » is `allowed` (`null`: the app
 * cannot tell), and whose owner answers the explanation with `accepts` and gives the permission in
 * the settings when `grants`.
 */
function setup({
  allowed = true,
  accepts = true,
  grants = true,
  explainedBefore = false,
}: {
  allowed?: boolean | null;
  accepts?: boolean;
  grants?: boolean;
  explainedBefore?: boolean;
} = {}) {
  const calls: string[] = [];
  let permission = allowed;
  let explained = explainedBefore;
  const deps: InstallDeps = {
    canRequestInstalls: () => permission,
    explained: {
      get: () => explained,
      set: () => {
        explained = true;
        return Promise.resolve();
      },
    },
    explain: () => {
      calls.push('explain');
      return Promise.resolve(accepts);
    },
    openInstallSettings: () => {
      calls.push('settings');
      if (grants && permission !== null) permission = true;
      return Promise.resolve();
    },
    launchInstaller: (release) => {
      calls.push(`installer ${release.version}`);
      return Promise.resolve();
    },
  };
  return { deps, calls };
}

describe('the installation of a version ready', () => {
  it('opens Android’s installer at once when the permission is given', async () => {
    const { deps, calls } = setup();
    expect(await installUpdate(RELEASE, deps)).toBe('launched');
    expect(calls).toEqual(['installer 0.1.262']);
  });

  it('explains first, opens the setting, then installs once back with the permission', async () => {
    const { deps, calls } = setup({ allowed: false });
    expect(await installUpdate(RELEASE, deps)).toBe('launched');
    expect(calls).toEqual(['explain', 'settings', 'installer 0.1.262']);
  });

  it('installs nothing when the owner answers « Pas maintenant »', async () => {
    const { deps, calls } = setup({ allowed: false, accepts: false });
    expect(await installUpdate(RELEASE, deps)).toBe('declined');
    expect(calls).toEqual(['explain']);
  });

  it('installs nothing when the owner came back without the permission', async () => {
    const { deps, calls } = setup({ allowed: false, grants: false });
    expect(await installUpdate(RELEASE, deps)).toBe('refused');
    expect(calls).toEqual(['explain', 'settings']);
  });

  it('explains every time the permission is missing', async () => {
    const { deps, calls } = setup({ allowed: false, accepts: false, explainedBefore: true });
    await installUpdate(RELEASE, deps);
    expect(calls).toEqual(['explain']);
  });

  describe('when the app cannot tell whether the permission is given', () => {
    it('explains at the first « Installer », then installs once back from the setting', async () => {
      const { deps, calls } = setup({ allowed: null });
      expect(await installUpdate(RELEASE, deps)).toBe('launched');
      expect(calls).toEqual(['explain', 'settings', 'installer 0.1.262']);
      expect(deps.explained.get()).toBe(true);
    });

    it('then opens the installer directly: Android says itself when it refuses', async () => {
      const { deps, calls } = setup({ allowed: null, explainedBefore: true });
      expect(await installUpdate(RELEASE, deps)).toBe('launched');
      expect(calls).toEqual(['installer 0.1.262']);
    });

    it('keeps explaining while the owner answers « Pas maintenant »', async () => {
      const { deps } = setup({ allowed: null, accepts: false });
      expect(await installUpdate(RELEASE, deps)).toBe('declined');
      expect(deps.explained.get()).toBe(false);
    });
  });
});
