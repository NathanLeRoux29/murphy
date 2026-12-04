import { APP_VERSION_HEADER, MAX_CLIENT_INFO_LENGTH, PLATFORM_HEADER } from '@murphy/shared';

import { clientHeaders, clientInfoOf } from '../../src/api/clientInfo';

const ANDROID = { OS: 'android', Version: 35, constants: { Release: '15' } };
const IOS = { OS: 'ios', Version: '18.2', constants: {} };

describe('ce que l’appli dit d’elle-même', () => {
  it('sa version, et son système sous la forme « android 15 » (la version d’Android, pas l’API)', () => {
    expect(clientInfoOf({ version: '0.4.0' }, ANDROID)).toEqual({
      appVersion: '0.4.0',
      platform: 'android 15',
    });
  });

  it('sur iOS, la version du système', () => {
    expect(clientInfoOf({ version: '0.4.0' }, IOS)).toEqual({
      appVersion: '0.4.0',
      platform: 'ios 18.2',
    });
  });

  it('sans version connue, rien pour elle', () => {
    expect(clientInfoOf(null, ANDROID)).toEqual({ platform: 'android 15' });
    expect(clientInfoOf({}, ANDROID)).toEqual({ platform: 'android 15' });
  });

  it('un Android sans numéro de version lisible : le système seul', () => {
    expect(clientInfoOf({ version: '0.4.0' }, { ...ANDROID, constants: {} })).toEqual({
      appVersion: '0.4.0',
      platform: 'android',
    });
  });
});

describe('en-têtes envoyés avec un message', () => {
  it('seulement en ASCII imprimable : Android (OkHttp) refuserait d’envoyer le message', () => {
    expect(clientHeaders({ appVersion: '0.4.0-bêta', platform: 'android 15' })).toEqual({
      [PLATFORM_HEADER]: 'android 15',
    });
    expect(clientHeaders({ appVersion: '0.4.0', platform: 'android\u00a015' })).toEqual({
      [APP_VERSION_HEADER]: '0.4.0',
    });
    expect(clientHeaders({ platform: 'ios 18 🍏' })).toEqual({});
    expect(clientHeaders({ platform: ' !~' })).toEqual({ [PLATFORM_HEADER]: '!~' });
  });

  it('la version et le système, sous les noms partagés avec le serveur', () => {
    expect(clientHeaders({ appVersion: '0.4.0', platform: 'android 15' })).toEqual({
      [APP_VERSION_HEADER]: '0.4.0',
      [PLATFORM_HEADER]: 'android 15',
    });
  });

  it('une valeur sans espaces autour', () => {
    expect(clientHeaders({ appVersion: ' 0.4.0 ' })).toEqual({ [APP_VERSION_HEADER]: '0.4.0' });
  });

  it('n’envoie pas une valeur que le serveur refuserait : vide, trop longue, sur deux lignes', () => {
    const tooLong = 'x'.repeat(MAX_CLIENT_INFO_LENGTH + 1);

    expect(clientHeaders({})).toEqual({});
    expect(clientHeaders({ appVersion: '  ', platform: tooLong })).toEqual({});
    expect(clientHeaders({ appVersion: '0.4\n0', platform: 'android 15' })).toEqual({
      [PLATFORM_HEADER]: 'android 15',
    });
    expect(clientHeaders({ platform: 'x'.repeat(MAX_CLIENT_INFO_LENGTH) })).toEqual({
      [PLATFORM_HEADER]: 'x'.repeat(MAX_CLIENT_INFO_LENGTH),
    });
  });
});
