import * as DocumentPicker from 'expo-document-picker';

import { DOCUMENT_PICKER_TYPES, type PickedFile } from './accepted';

/**
 * Opens Android's document picker on the formats Murphy reads, several at once. The files chosen
 * are copied to the app's cache, in the order chosen; `null` when nothing was chosen.
 */
export async function pickDocuments(): Promise<PickedFile[] | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: [...DOCUMENT_PICKER_TYPES],
    multiple: true,
    copyToCacheDirectory: true,
  });
  if (result.canceled || result.assets.length === 0) return null;
  return result.assets.map(({ uri, name, size, mimeType }) => ({
    uri,
    name,
    size: size ?? null,
    mimeType: mimeType ?? null,
  }));
}
