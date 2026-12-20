import { api } from '../../src/api';
import { uploadPickedDocument } from '../../src/documents/upload';
import { deletePickedCopy } from '../../src/photos/files';

const mockBytes = jest.fn<Promise<Uint8Array>, [string]>();
const mockUpload = jest.fn<
  ReturnType<typeof api.uploadDocument>,
  Parameters<typeof api.uploadDocument>
>();

jest.mock('expo-file-system', () => ({
  File: jest.fn().mockImplementation((uri: string) => ({ bytes: () => mockBytes(uri) })),
}));
jest.mock('../../src/api', () => ({
  api: { uploadDocument: (...args: Parameters<typeof mockUpload>) => mockUpload(...args) },
}));
jest.mock('../../src/photos/files', () => ({ deletePickedCopy: jest.fn() }));

const FILE = {
  uri: 'file:///cache/DocumentPicker/a.pdf',
  name: 'contrat.pdf',
  mimeType: 'application/pdf',
  size: 5,
};
const STORED = {
  id: '6e2f9d3b-4c5f-4a7b-9c8d-0e1f2a3b4c5d',
  name: 'contrat.pdf',
  kind: 'pdf' as const,
  bytes: 5,
  pages: 1,
};

beforeEach(() => {
  jest.clearAllMocks();
  mockBytes.mockResolvedValue(new Uint8Array([1, 2, 3, 4, 5]));
  mockUpload.mockResolvedValue(STORED);
});

describe('envoi d’un document choisi', () => {
  it('lit la copie, l’efface, puis l’envoie avec son nom', async () => {
    const signal = new AbortController().signal;

    await expect(uploadPickedDocument(FILE, signal)).resolves.toEqual(STORED);

    expect(mockBytes).toHaveBeenCalledWith(FILE.uri);
    expect(deletePickedCopy).toHaveBeenCalledWith(FILE.uri);
    expect(mockUpload).toHaveBeenCalledWith(new Uint8Array([1, 2, 3, 4, 5]), 'contrat.pdf', signal);
  });

  it('une copie illisible : échoue, et l’efface quand même', async () => {
    mockBytes.mockRejectedValue(new Error('absent'));

    await expect(uploadPickedDocument(FILE, new AbortController().signal)).rejects.toThrow();

    expect(deletePickedCopy).toHaveBeenCalledWith(FILE.uri);
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('un refus du serveur remonte tel quel', async () => {
    const refusal = new Error('refus');
    mockUpload.mockRejectedValue(refusal);

    await expect(uploadPickedDocument(FILE, new AbortController().signal)).rejects.toBe(refusal);
  });
});
