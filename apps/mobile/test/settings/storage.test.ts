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
const OLD_URL = 'http://192.168.1.20:3000';
const TOKEN = 'code-de-test-factice-0123456789';
const OLD_TOKEN = 'ancien-code-factice-0123456789';
const THIS_DEVICE_ONLY = { keychainAccessible: native.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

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

  it('lit et écrit dans le trousseau iOS réservé à cet appareil, une fois déverrouillé', async () => {
    await saveSettings({ serverUrl: URL, accessToken: TOKEN });
    loadSettings();

    expect(native.setValueWithKeyAsync).toHaveBeenCalledWith(URL, SERVER_URL_KEY, THIS_DEVICE_ONLY);
    expect(native.setValueWithKeyAsync).toHaveBeenCalledWith(
      TOKEN,
      ACCESS_TOKEN_KEY,
      THIS_DEVICE_ONLY,
    );
    expect(native.getValueWithKeySync).toHaveBeenCalledWith(SERVER_URL_KEY, THIS_DEVICE_ONLY);
    expect(native.getValueWithKeySync).toHaveBeenCalledWith(ACCESS_TOKEN_KEY, THIS_DEVICE_ONLY);
    // Chaque lecture, y compris celle de l'ancienne adresse avant l'écriture.
    for (const call of native.getValueWithKeySync.mock.calls as unknown[][]) {
      expect(call[1]).toEqual(THIS_DEVICE_ONLY);
    }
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

  it('ne touche à rien d’autre si la première écriture échoue', async () => {
    secureStoreData.set(SERVER_URL_KEY, OLD_URL);
    secureStoreData.set(ACCESS_TOKEN_KEY, OLD_TOKEN);
    native.setValueWithKeyAsync.mockImplementationOnce(() =>
      Promise.reject(new Error('Keystore indisponible')),
    );

    await expect(saveSettings({ serverUrl: URL, accessToken: TOKEN })).rejects.toThrow();

    expect(native.setValueWithKeyAsync).toHaveBeenCalledTimes(1);
    expect(native.deleteValueWithKeyAsync).not.toHaveBeenCalled();
    expect(loadSettings()).toEqual({ serverUrl: OLD_URL, accessToken: OLD_TOKEN });
  });

  it('remet l’ancienne adresse si l’écriture du code échoue, pour garder une paire cohérente', async () => {
    secureStoreData.set(SERVER_URL_KEY, OLD_URL);
    secureStoreData.set(ACCESS_TOKEN_KEY, OLD_TOKEN);
    native.setValueWithKeyAsync
      .mockImplementationOnce((value: string, key: string) => {
        secureStoreData.set(key, value);
        return Promise.resolve();
      })
      .mockImplementationOnce(() => Promise.reject(new Error('Keystore indisponible')));

    await expect(saveSettings({ serverUrl: URL, accessToken: TOKEN })).rejects.toThrow(
      'Keystore indisponible',
    );

    expect(native.setValueWithKeyAsync).toHaveBeenLastCalledWith(
      OLD_URL,
      SERVER_URL_KEY,
      THIS_DEVICE_ONLY,
    );
    expect(loadSettings()).toEqual({ serverUrl: OLD_URL, accessToken: OLD_TOKEN });
  });

  it('retire l’adresse si elle n’existait pas avant et que l’écriture du code échoue', async () => {
    native.setValueWithKeyAsync
      .mockImplementationOnce((value: string, key: string) => {
        secureStoreData.set(key, value);
        return Promise.resolve();
      })
      .mockImplementationOnce(() => Promise.reject(new Error('Keystore indisponible')));

    await expect(saveSettings({ serverUrl: URL, accessToken: TOKEN })).rejects.toThrow(
      'Keystore indisponible',
    );

    expect(native.deleteValueWithKeyAsync).toHaveBeenCalledWith(SERVER_URL_KEY, THIS_DEVICE_ONLY);
    expect(secureStoreData.size).toBe(0);
  });

  it('attend la fin de la remise en état avant de renvoyer l’échec', async () => {
    let finishRollback: () => void = () => undefined;
    native.setValueWithKeyAsync
      .mockImplementationOnce(() => Promise.resolve())
      .mockImplementationOnce(() => Promise.reject(new Error('Keystore indisponible')));
    native.deleteValueWithKeyAsync.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishRollback = resolve;
        }),
    );
    let settled = false;
    const saving = saveSettings({ serverUrl: URL, accessToken: TOKEN }).catch(() => {
      settled = true;
    });

    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(native.deleteValueWithKeyAsync).toHaveBeenCalled();
    expect(settled).toBe(false);

    finishRollback();
    await saving;
    expect(settled).toBe(true);
  });

  it('transmet l’échec d’origine même si la remise en état échoue aussi', async () => {
    native.setValueWithKeyAsync
      .mockImplementationOnce(() => Promise.resolve())
      .mockImplementationOnce(() => Promise.reject(new Error('Keystore indisponible')));
    native.deleteValueWithKeyAsync.mockImplementationOnce(() =>
      Promise.reject(new Error('remise en état impossible')),
    );

    await expect(saveSettings({ serverUrl: URL, accessToken: TOKEN })).rejects.toThrow(
      'Keystore indisponible',
    );
  });

  it('retire l’adresse si l’écriture du code échoue et que l’ancienne adresse était illisible', async () => {
    secureStoreData.set(SERVER_URL_KEY, OLD_URL);
    native.getValueWithKeySync.mockImplementationOnce(() => {
      throw new Error('Keystore indisponible');
    });
    native.setValueWithKeyAsync
      .mockImplementationOnce((value: string, key: string) => {
        secureStoreData.set(key, value);
        return Promise.resolve();
      })
      .mockImplementationOnce(() => Promise.reject(new Error('Keystore indisponible')));

    await expect(saveSettings({ serverUrl: URL, accessToken: TOKEN })).rejects.toThrow(
      'Keystore indisponible',
    );

    expect(secureStoreData.has(SERVER_URL_KEY)).toBe(false);
  });
});
