import type { Settings } from './client';

/**
 * Where an image shows from: a photo of the server, with the headers that load it, or a file of
 * the phone (a photo not sent yet), without any.
 */
export interface PhotoSource {
  uri: string;
  headers?: Readonly<Record<string, string>>;
}

/**
 * A photo of the server (`GET /photos/:id`), as the `Image` of React Native loads it: the access
 * code in the `Authorization` header only, never in the address, which is built by concatenation
 * like every other request (`buildRequest`).
 */
export function photoSource(settings: Settings, id: string): PhotoSource {
  return {
    uri: `${settings.serverUrl}/photos/${encodeURIComponent(id)}`,
    headers: { Authorization: `Bearer ${settings.accessToken}` },
  };
}
