import { validateServerUrl } from './validation';

/**
 * The server address offered in the Settings while none is saved, or `''`. It comes from
 * `EXPO_PUBLIC_DEFAULT_SERVER_URL` in `apps/mobile/.env` (ignored by Git), which Expo writes into
 * the app when it is built: the address never appears in the repository. An address the Settings
 * would refuse is not offered.
 */
export function defaultServerUrl(
  // Written out in full: Expo only replaces `process.env.EXPO_PUBLIC_…` read this way.
  raw: string | undefined = process.env.EXPO_PUBLIC_DEFAULT_SERVER_URL,
): string {
  if (raw === undefined) return '';
  const result = validateServerUrl(raw);
  return result.ok ? result.value : '';
}
