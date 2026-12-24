import { appReleaseSchema, type AppRelease } from '@murphy/shared';

import { createRawRequester, validate, type ApiClientDeps } from './client';
import { ApiError, parseJsonBody } from './errors';

/**
 * The client of the versions of the app (#509): the last one built on the PC (`GET /app/latest`),
 * and where its APK is (`GET /app/apk/:versionCode`), which `expo-file-system` downloads itself.
 * Same rules as the API client (access code, no redirect, timeout).
 */
export interface AppUpdatesClient {
  /** The last version, or `null` when the server has none (404); throws when out of reach. */
  latest(): Promise<AppRelease | null>;
  /** The address of the APK of a version, and the header of the access code. */
  apk(versionCode: number): { url: string; headers: { Authorization: string } };
}

export function createAppUpdatesClient(deps: ApiClientDeps): AppUpdatesClient {
  const send = createRawRequester(deps);

  return {
    async latest() {
      const { response, text } = await send({
        method: 'GET',
        path: '/app/latest',
        statuses: [200, 404],
        conversationRoute: false,
      });
      if (response.status === 404) return null;
      const data = parseJsonBody(response, text);
      if (data === undefined) throw new ApiError({ kind: 'invalid-response' });
      return validate(appReleaseSchema, data);
    },
    apk(versionCode) {
      const settings = deps.getSettings();
      return {
        url: `${settings.serverUrl}/app/apk/${String(versionCode)}`,
        headers: { Authorization: `Bearer ${settings.accessToken}` },
      };
    },
  };
}
