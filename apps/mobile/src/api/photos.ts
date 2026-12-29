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

/**
 * The photo of a dish of the notebook (`GET /recipes/:id/photo`, #586), loaded the same way as a
 * photo of a message. It changes under the same address when the owner replaces it: `version`
 * (the recipe's `updatedAt`) goes in the address, so the image the phone keeps is not shown again
 * in place of the new one.
 */
export function recipePhotoSource(settings: Settings, id: string, version?: string): PhotoSource {
  const query = version === undefined ? '' : `?v=${encodeURIComponent(version)}`;
  return {
    uri: `${settings.serverUrl}/recipes/${encodeURIComponent(id)}/photo${query}`,
    headers: { Authorization: `Bearer ${settings.accessToken}` },
  };
}

/**
 * A photo of an exercise of the catalog (`GET /exercises/:id/images/:position`, a stretch of
 * free-exercise-db): the start (`0`) or the end (`1`), loaded the same way as a photo of a
 * message.
 */
export function exercisePhotoSource(settings: Settings, id: string, position: 0 | 1): PhotoSource {
  return {
    uri: `${settings.serverUrl}/exercises/${encodeURIComponent(id)}/images/${String(position)}`,
    headers: { Authorization: `Bearer ${settings.accessToken}` },
  };
}
