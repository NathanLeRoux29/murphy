import { deleteRecording, readRecording } from '../../src/voice/files';

const mockFiles = new Map<string, Uint8Array>();

jest.mock('expo-file-system', () => ({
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

const URI = 'file:///cache/Audio/recording-1.m4a';

beforeEach(() => {
  mockFiles.clear();
});

describe('fichier d’une dictée', () => {
  it('lit les octets de l’enregistrement', async () => {
    const data = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]);
    mockFiles.set(URI, data);

    await expect(readRecording(URI)).resolves.toBe(data);
  });

  it('échoue à lire un enregistrement disparu', async () => {
    await expect(readRecording(URI)).rejects.toThrow();
  });

  it('efface l’enregistrement, et ne fait rien pour un fichier déjà effacé', () => {
    mockFiles.set(URI, new Uint8Array([1]));

    deleteRecording(URI);
    expect(mockFiles.has(URI)).toBe(false);

    expect(() => {
      deleteRecording(URI);
    }).not.toThrow();
  });

  it('ne lève rien quand le fichier est hors d’atteinte', () => {
    mockFiles.set(URI, new Uint8Array([1]));
    const { File } = jest.requireMock<{ File: jest.Mock }>('expo-file-system');
    File.mockImplementationOnce(() => {
      throw new Error('adresse illisible');
    });

    expect(() => {
      deleteRecording(URI);
    }).not.toThrow();
  });
});
