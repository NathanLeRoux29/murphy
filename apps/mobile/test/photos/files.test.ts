import { deletePhotoFile, deletePickedCopy, readPhotoBytes } from '../../src/photos/files';

const mockFiles = new Map<string, Uint8Array>();

jest.mock('expo-file-system', () => ({
  Paths: { cache: { uri: 'file:///cache/' } },
  File: jest.fn().mockImplementation((uri: string) => ({
    get exists() {
      return mockFiles.has(uri);
    },
    bytes() {
      const data = mockFiles.get(uri);
      return data === undefined ? Promise.reject(new Error('absent')) : Promise.resolve(data);
    },
    delete() {
      if (!mockFiles.delete(uri)) throw new Error('absent');
    },
  })),
}));

const URI = 'file:///cache/ImageManipulator/a.jpg';

beforeEach(() => {
  mockFiles.clear();
});

describe('fichiers des photos préparées', () => {
  it('lit les octets d’une photo', async () => {
    const data = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    mockFiles.set(URI, data);

    await expect(readPhotoBytes(URI)).resolves.toBe(data);
  });

  it('échoue à lire une photo disparue', async () => {
    await expect(readPhotoBytes(URI)).rejects.toThrow();
  });

  it('efface une photo, et ne fait rien pour une photo déjà effacée', () => {
    mockFiles.set(URI, new Uint8Array([1]));

    deletePhotoFile(URI);
    expect(mockFiles.has(URI)).toBe(false);

    expect(() => {
      deletePhotoFile(URI);
    }).not.toThrow();
  });

  it('efface la copie que le sélecteur a laissée dans le cache, jamais un fichier hors du cache', () => {
    const copy = 'file:///cache/ImagePicker/origine.jpg';
    const outside = 'file:///storage/emulated/0/DCIM/photo.jpg';
    mockFiles.set(copy, new Uint8Array([1]));
    mockFiles.set(outside, new Uint8Array([2]));

    deletePickedCopy(copy);
    deletePickedCopy(outside);

    expect(mockFiles.has(copy)).toBe(false);
    expect(mockFiles.has(outside)).toBe(true);
  });
});
