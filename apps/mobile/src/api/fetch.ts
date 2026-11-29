import { fetch as expoFetch } from 'expo/fetch';

/**
 * The `fetch` of the app: every call to the server goes through it.
 *
 * It is `expo/fetch`, imported explicitly rather than read from the global scope. React Native's
 * own `fetch` ignores `redirect: 'error'` (it follows redirects, which could send the access code
 * to another server), while `expo/fetch` honours it and streams the response body. Expo installs
 * it as the global `fetch` too, but `EXPO_PUBLIC_USE_RN_FETCH` turns that off: importing it here
 * keeps the app independent of that switch.
 *
 * The only type adapter: `expo/fetch` declares its own request and response types, which the
 * code uses as the standard ones.
 */
export const fetch = expoFetch as unknown as typeof globalThis.fetch;
