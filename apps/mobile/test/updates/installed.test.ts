import { installedVersionOf } from '../../src/updates/installed';

describe('the version of the app installed', () => {
  it('reads the version and Android’s versionCode of the Expo config', () => {
    expect(installedVersionOf({ version: '0.1.254', android: { versionCode: 254 } })).toEqual({
      version: '0.1.254',
      versionCode: 254,
    });
  });

  it('takes N of 0.1.N when the versionCode is missing', () => {
    expect(installedVersionOf({ version: '0.1.254' })).toEqual({
      version: '0.1.254',
      versionCode: 254,
    });
  });

  it('counts a version outside git as the first one: any build after wins', () => {
    expect(installedVersionOf({ version: '0.1.0-dev' })).toEqual({
      version: '0.1.0-dev',
      versionCode: 1,
    });
  });

  it('says « inconnue » without a config', () => {
    expect(installedVersionOf(null)).toEqual({ version: 'inconnue', versionCode: 1 });
    expect(installedVersionOf(undefined)).toEqual({ version: 'inconnue', versionCode: 1 });
  });
});
