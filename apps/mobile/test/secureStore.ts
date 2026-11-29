/**
 * In-memory stand-in for the native module behind `expo-secure-store`. The mock that jest-expo
 * provides keeps nothing; this one keeps the values in a `Map` and answers `null` for a missing
 * key, like the real module. The JavaScript layer of `expo-secure-store` (key checks) stays real.
 *
 * Usage, at the top of a test file:
 * `jest.mock('expo-secure-store/build/ExpoSecureStore', () => jest.requireActual('./secureStore').nativeSecureStoreMock);`
 *
 * `expo-secure-store/build/ExpoSecureStore` is an internal path of the package (expo-secure-store
 * 58.0.3), not a public API: it may move with an SDK update. If these tests then fail to find it,
 * look for the file that calls `requireNativeModule('ExpoSecureStore')` in the new version.
 */
export const secureStoreData = new Map<string, string>();

const functions = {
  getValueWithKeySync: jest.fn((key: string) => secureStoreData.get(key) ?? null),
  getValueWithKeyAsync: jest.fn((key: string) => Promise.resolve(secureStoreData.get(key) ?? null)),
  setValueWithKeySync: jest.fn((value: string, key: string) => {
    secureStoreData.set(key, value);
  }),
  setValueWithKeyAsync: jest.fn((value: string, key: string) => {
    secureStoreData.set(key, value);
    return Promise.resolve();
  }),
  deleteValueWithKeyAsync: jest.fn((key: string) => {
    secureStoreData.delete(key);
    return Promise.resolve();
  }),
};

export const nativeSecureStoreMock = {
  __esModule: true,
  default: {
    ...functions,
    // Keychain accessibility constants, with the values of the jest-expo mock.
    AFTER_FIRST_UNLOCK: 0,
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
    ALWAYS: 2,
    WHEN_PASSCODE_SET_THIS_DEVICE_ONLY: 3,
    ALWAYS_THIS_DEVICE_ONLY: 4,
    WHEN_UNLOCKED: 5,
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  },
};

/** Empties the store and forgets the recorded calls. Override behaviours with `mockImplementationOnce`. */
export function resetSecureStore(): void {
  secureStoreData.clear();
  for (const fn of Object.values(functions)) fn.mockClear();
}

/** Valid settings, with obviously fake values. */
export const TEST_SETTINGS = Object.freeze({
  serverUrl: 'http://192.168.1.10:3000',
  accessToken: 'code-de-test-factice-0123456789',
});

/** Stores settings as the Settings screen would. */
export function seedSettings(
  settings: { serverUrl: string; accessToken: string } = TEST_SETTINGS,
): void {
  secureStoreData.set('murphy.serverUrl', settings.serverUrl);
  secureStoreData.set('murphy.accessToken', settings.accessToken);
}
