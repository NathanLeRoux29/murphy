import {
  ACCESS_TOKEN_KEY,
  SERVER_URL_KEY,
  loadSettings,
  saveSettings,
} from '../../src/settings/storage';
import { nativeSecureStoreMock, resetSecureStore, secureStoreData } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);

const native = nativeSecureStoreMock.default;
const URL = 'http://192.168.1.10:3000';
const TOKEN = 'code-de-test-factice-0123456789';

describe('stockage des réglages', () => {
  beforeEach(resetSecureStore);

  it('range l’adresse et le code sous les clés murphy.serverUrl et murphy.accessToken', () => {
    expect(SERVER_URL_KEY).toBe('murphy.serverUrl');
    expect(ACCESS_TOKEN_KEY).toBe('murphy.accessToken');
  });

  it('ne trouve rien au premier lancement', () => {
    expect(loadSettings()).toBeNull();
  });

  it('relit ce qui a été enregistré (aller-retour)', async () => {
    await saveSettings({ serverUrl: URL, accessToken: TOKEN });

    expect(secureStoreData).toEqual(
      new Map([
        ['murphy.serverUrl', URL],
        ['murphy.accessToken', TOKEN],
      ]),
    );
    expect(loadSettings()).toEqual({ serverUrl: URL, accessToken: TOKEN });
  });

  it('écrit avec l’API asynchrone du stockage chiffré', async () => {
    await saveSettings({ serverUrl: URL, accessToken: TOKEN });

    expect(native.setValueWithKeyAsync).toHaveBeenCalledTimes(2);
    expect(native.setValueWithKeySync).not.toHaveBeenCalled();
  });

  it.each([
    ['l’adresse', SERVER_URL_KEY],
    ['le code', ACCESS_TOKEN_KEY],
  ])('considère les réglages incomplets s’il manque %s', (_label, missingKey) => {
    secureStoreData.set(SERVER_URL_KEY, URL);
    secureStoreData.set(ACCESS_TOKEN_KEY, TOKEN);
    secureStoreData.delete(missingKey);

    expect(loadSettings()).toBeNull();
  });

  it.each([
    ['une adresse invalide', SERVER_URL_KEY, 'ftp://192.168.1.10'],
    ['un code invalide', ACCESS_TOKEN_KEY, 'trop-court'],
  ])('ignore des réglages enregistrés avec %s', (_label, key, value) => {
    secureStoreData.set(SERVER_URL_KEY, URL);
    secureStoreData.set(ACCESS_TOKEN_KEY, TOKEN);
    secureStoreData.set(key, value);

    expect(loadSettings()).toBeNull();
  });

  it('normalise une adresse enregistrée avec des « / » finaux et un code entouré d’espaces', () => {
    secureStoreData.set(SERVER_URL_KEY, `${URL}//`);
    secureStoreData.set(ACCESS_TOKEN_KEY, ` ${TOKEN} `);

    expect(loadSettings()).toEqual({ serverUrl: URL, accessToken: TOKEN });
  });

  it.each([undefined, {}])(
    'considère les réglages absents si le stockage rend autre chose que du texte (%p)',
    (value) => {
      native.getValueWithKeySync
        .mockImplementationOnce(() => value as never)
        .mockImplementationOnce(() => value as never);

      expect(loadSettings()).toBeNull();
    },
  );

  it('considère les réglages absents si le stockage chiffré est illisible', () => {
    secureStoreData.set(SERVER_URL_KEY, URL);
    secureStoreData.set(ACCESS_TOKEN_KEY, TOKEN);
    native.getValueWithKeySync.mockImplementationOnce(() => {
      throw new Error('Keystore indisponible');
    });

    expect(loadSettings()).toBeNull();
  });

  it('transmet l’échec de la première écriture', async () => {
    native.setValueWithKeyAsync.mockImplementationOnce(() =>
      Promise.reject(new Error('Keystore indisponible')),
    );

    await expect(saveSettings({ serverUrl: URL, accessToken: TOKEN })).rejects.toThrow(
      'Keystore indisponible',
    );
  });

  it('transmet l’échec de la seconde écriture', async () => {
    native.setValueWithKeyAsync
      .mockImplementationOnce(() => Promise.resolve())
      .mockImplementationOnce(() => Promise.reject(new Error('Keystore indisponible')));

    await expect(saveSettings({ serverUrl: URL, accessToken: TOKEN })).rejects.toThrow(
      'Keystore indisponible',
    );
  });
});
