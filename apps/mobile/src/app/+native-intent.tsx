/** Where Google's page sends the browser back once the server has the answer (`GET /google/callback`). */
const GOOGLE_RETURN = /^(?:murphy:\/\/|\/)google(?:[/?#]|$)/;

/**
 * The links the system hands to Expo Router. The return of Google's page
 * (`murphy://google?attempt=…`) belongs to the session the screen Réglages › Google opened
 * (`openAuthSessionAsync`), which reads it: never a navigation, or an unknown route would open over
 * the screen. When that return starts the app (closed meanwhile), the screen Réglages › Google
 * opens, and reads the new state. Every other link goes through as it is.
 */
export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}): string | null {
  if (!GOOGLE_RETURN.test(path)) return path;
  return initial ? '/google-settings' : null;
}
