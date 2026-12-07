import * as ImagePicker from 'expo-image-picker';

import { pickFromGallery, takePhoto } from '../../src/photos/picker';

jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
}));

function assets(...uris: string[]) {
  return { canceled: false, assets: uris.map((uri) => ({ uri, width: 4000, height: 3000 })) };
}

const cancelled = { canceled: true, assets: null };

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(ImagePicker.requestCameraPermissionsAsync).mockResolvedValue({
    granted: true,
  } as never);
});

describe('appareil photo', () => {
  it('demande l’accès, puis prend une photo, sans ses métadonnées', async () => {
    jest.mocked(ImagePicker.launchCameraAsync).mockResolvedValue(assets('file:///a.jpg') as never);

    await expect(takePhoto()).resolves.toEqual({ kind: 'picked', uris: ['file:///a.jpg'] });
    expect(ImagePicker.launchCameraAsync).toHaveBeenCalledWith({
      mediaTypes: ['images'],
      exif: false,
    });
  });

  it('accès refusé : ne lance pas l’appareil photo', async () => {
    jest.mocked(ImagePicker.requestCameraPermissionsAsync).mockResolvedValue({
      granted: false,
    } as never);

    await expect(takePhoto()).resolves.toEqual({ kind: 'denied' });
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
  });

  it('prise de vue abandonnée', async () => {
    jest.mocked(ImagePicker.launchCameraAsync).mockResolvedValue(cancelled as never);

    await expect(takePhoto()).resolves.toEqual({ kind: 'cancelled' });
  });

  it('ne garde qu’une photo, même si l’appareil en rend plusieurs', async () => {
    jest
      .mocked(ImagePicker.launchCameraAsync)
      .mockResolvedValue(assets('file:///a.jpg', 'file:///b.jpg') as never);

    await expect(takePhoto()).resolves.toEqual({ kind: 'picked', uris: ['file:///a.jpg'] });
  });
});

describe('galerie', () => {
  it('ouvre le sélecteur des photos, limité aux places restantes, sans demander d’accès', async () => {
    jest
      .mocked(ImagePicker.launchImageLibraryAsync)
      .mockResolvedValue(assets('file:///a.jpg', 'file:///b.jpg') as never);

    await expect(pickFromGallery(2)).resolves.toEqual({
      kind: 'picked',
      uris: ['file:///a.jpg', 'file:///b.jpg'],
    });
    expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledWith({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: 2,
      orderedSelection: true,
      exif: false,
    });
    expect(ImagePicker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
  });

  it('garde les premières photos dans la limite, si le sélecteur l’ignore', async () => {
    jest
      .mocked(ImagePicker.launchImageLibraryAsync)
      .mockResolvedValue(assets('file:///a.jpg', 'file:///b.jpg', 'file:///c.jpg') as never);

    await expect(pickFromGallery(1)).resolves.toEqual({ kind: 'picked', uris: ['file:///a.jpg'] });
  });

  it('choix abandonné, ou sans aucune photo', async () => {
    jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce(cancelled as never);
    await expect(pickFromGallery(3)).resolves.toEqual({ kind: 'cancelled' });

    jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce(assets() as never);
    await expect(pickFromGallery(3)).resolves.toEqual({ kind: 'cancelled' });
  });
});
