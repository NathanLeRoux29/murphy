import * as ImagePicker from 'expo-image-picker';

/** What the camera or the gallery gave: photos (their files), nothing, or no access. */
export type PickResult =
  | { kind: 'picked'; uris: string[] }
  | { kind: 'cancelled' }
  /** The camera only: the owner refused it access. */
  | { kind: 'denied' };

/** The first `limit` photos of the result: a picker may give more than asked. */
function picked(result: ImagePicker.ImagePickerResult, limit: number): PickResult {
  const uris = (result.assets ?? []).slice(0, limit).map((asset) => asset.uri);
  return result.canceled || uris.length === 0 ? { kind: 'cancelled' } : { kind: 'picked', uris };
}

/** Takes one photo with the camera, after asking for access to it. */
export async function takePhoto(): Promise<PickResult> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) return { kind: 'denied' };
  const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], exif: false });
  return picked(result, 1);
}

/**
 * Picks up to `limit` photos in the phone's photo picker, in the order chosen. It needs no access:
 * the system shows the photos, and gives the app only those chosen.
 */
export async function pickFromGallery(limit: number): Promise<PickResult> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: true,
    selectionLimit: limit,
    orderedSelection: true,
    exif: false,
  });
  return picked(result, limit);
}
