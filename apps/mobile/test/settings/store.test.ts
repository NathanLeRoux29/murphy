import { act, renderHook } from '@testing-library/react-native';

import { useSettingsStore } from '../../src/settings/store';
import { nativeSecureStoreMock, resetSecureStore, secureStoreData } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);

const SETTINGS = {
  serverUrl: 'http://192.168.1.10:3000',
  accessToken: 'code-de-test-factice-0123456789',
};

describe('état des réglages', () => {
  beforeEach(() => {
    resetSecureStore();
    useSettingsStore.setState({ settings: undefined });
  });

  it('ne connaît pas encore les réglages avant leur lecture', () => {
    jest.isolateModules(() => {
      const fresh = jest.requireActual<typeof import('../../src/settings/store')>(
        '../../src/settings/store',
      );
      expect(fresh.useSettingsStore.getState().settings).toBeUndefined();
    });
  });

  it('les lit comme absents au premier lancement', () => {
    useSettingsStore.getState().load();

    expect(useSettingsStore.getState().settings).toBeNull();
  });

  it('lit les réglages enregistrés', () => {
    secureStoreData.set('murphy.serverUrl', SETTINGS.serverUrl);
    secureStoreData.set('murphy.accessToken', SETTINGS.accessToken);

    useSettingsStore.getState().load();

    expect(useSettingsStore.getState().settings).toEqual(SETTINGS);
  });

  it('enregistre les réglages dans le stockage chiffré puis dans l’état', async () => {
    useSettingsStore.getState().load();

    await useSettingsStore.getState().save(SETTINGS);

    expect(useSettingsStore.getState().settings).toEqual(SETTINGS);
    expect(secureStoreData.get('murphy.accessToken')).toBe(SETTINGS.accessToken);
  });

  it('garde l’état inchangé et transmet l’échec si l’écriture échoue', async () => {
    useSettingsStore.getState().load();
    nativeSecureStoreMock.default.setValueWithKeyAsync.mockImplementationOnce(() =>
      Promise.reject(new Error('Keystore indisponible')),
    );

    await expect(useSettingsStore.getState().save(SETTINGS)).rejects.toThrow();
    expect(useSettingsStore.getState().settings).toBeNull();
  });

  it('prévient les composants abonnés', async () => {
    const { result } = await renderHook(() => useSettingsStore((state) => state.settings));
    expect(result.current).toBeUndefined();

    await act(async () => {
      await useSettingsStore.getState().save(SETTINGS);
    });

    expect(result.current).toEqual(SETTINGS);
  });
});
