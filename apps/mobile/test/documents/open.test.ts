import type { DocumentFile } from '@murphy/shared';

import { cachedFileName, openDocument } from '../../src/documents/open';

interface MockFile {
  uri: string;
  bytes: number;
}

/** The files of the cache, by address. */
const mockFiles = new Map<string, MockFile>();
const mockDirectories = new Set<string>();
const mockDownload = jest.fn<Promise<void>, [string, string, Record<string, unknown>]>();
const mockCanPreview = jest.fn<Promise<boolean>, [string, Record<string, unknown> | undefined]>();
const mockPreview = jest.fn<Promise<void>, [string, Record<string, unknown> | undefined]>();

jest.mock('expo-file-system', () => {
  function join(parts: unknown[]): string {
    return parts
      .map((part) => (typeof part === 'string' ? part : (part as { uri: string }).uri))
      .join('/');
  }
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    create(options: { intermediates?: boolean; idempotent?: boolean }) {
      if (options.intermediates !== true || options.idempotent !== true) throw new Error('options');
      mockDirectories.add(this.uri);
    }
  }
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return mockFiles.has(this.uri);
    }
    get size() {
      return mockFiles.get(this.uri)?.bytes ?? 0;
    }
    delete() {
      if (!mockFiles.delete(this.uri)) throw new Error('absent');
    }
    canPreview(options?: Record<string, unknown>) {
      return mockCanPreview(this.uri, options);
    }
    preview(options?: Record<string, unknown>) {
      return mockPreview(this.uri, options);
    }
    static async downloadFileAsync(
      url: string,
      destination: File,
      options: Record<string, unknown>,
    ) {
      await mockDownload(url, destination.uri, options);
      return destination;
    }
  }
  return { Paths: { cache: { uri: 'file:///cache' } }, Directory, File };
});

const SETTINGS = { serverUrl: 'http://192.168.1.20:3000', accessToken: 'code-de-test' };
const ID = '00000000-0000-4000-8000-000000000001';
const DOCUMENT: DocumentFile = {
  id: ID,
  name: 'contrat-location-2026.pdf',
  kind: 'pdf',
  bytes: 1200,
  pages: 12,
};
const PATH = `file:///cache/documents/${ID}/contrat-location-2026.pdf`;

beforeEach(() => {
  mockFiles.clear();
  mockDirectories.clear();
  mockDownload.mockReset();
  mockDownload.mockImplementation((_url, uri) => {
    mockFiles.set(uri, { uri, bytes: DOCUMENT.bytes });
    return Promise.resolve();
  });
  mockCanPreview.mockReset();
  mockCanPreview.mockResolvedValue(true);
  mockPreview.mockReset();
  mockPreview.mockResolvedValue(undefined);
});

describe('ouvrir un document', () => {
  it('le télécharge avec le code d’accès, puis le confie à une appli du téléphone', async () => {
    await expect(openDocument(SETTINGS, DOCUMENT)).resolves.toBe('opened');

    expect(mockDirectories).toEqual(new Set([`file:///cache/documents/${ID}`]));
    expect(mockDownload).toHaveBeenCalledWith(`http://192.168.1.20:3000/documents/${ID}`, PATH, {
      headers: { Authorization: 'Bearer code-de-test' },
      idempotent: true,
    });
    expect(mockCanPreview).toHaveBeenCalledWith(PATH, { mimeType: 'application/pdf' });
    expect(mockPreview).toHaveBeenCalledWith(PATH, { mimeType: 'application/pdf' });
  });

  it('ne le télécharge pas de nouveau s’il est déjà là, entier', async () => {
    mockFiles.set(PATH, { uri: PATH, bytes: DOCUMENT.bytes });

    await expect(openDocument(SETTINGS, DOCUMENT)).resolves.toBe('opened');

    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockPreview).toHaveBeenCalledTimes(1);
  });

  it('télécharge de nouveau une copie incomplète', async () => {
    mockFiles.set(PATH, { uri: PATH, bytes: 10 });

    await expect(openDocument(SETTINGS, DOCUMENT)).resolves.toBe('opened');

    expect(mockDownload).toHaveBeenCalledTimes(1);
  });

  it('aucune appli ne sait l’ouvrir : « no-app », rien n’est ouvert', async () => {
    mockCanPreview.mockResolvedValue(false);

    await expect(openDocument(SETTINGS, DOCUMENT)).resolves.toBe('no-app');

    expect(mockPreview).not.toHaveBeenCalled();
  });

  it('l’ouverture refusée par le système compte aussi comme aucune appli', async () => {
    mockPreview.mockRejectedValue(new Error('ERR_FILE_PREVIEW_UNSUPPORTED'));

    await expect(openDocument(SETTINGS, DOCUMENT)).resolves.toBe('no-app');
  });

  it('un téléchargement qui échoue : « failed », la copie partielle effacée', async () => {
    mockDownload.mockImplementation((_url, uri) => {
      mockFiles.set(uri, { uri, bytes: 3 });
      return Promise.reject(new Error('UnableToDownload: 404'));
    });

    await expect(openDocument(SETTINGS, DOCUMENT)).resolves.toBe('failed');

    expect(mockFiles.has(PATH)).toBe(false);
    expect(mockCanPreview).not.toHaveBeenCalled();
  });

  it('un téléchargement qui ne rend pas le document entier : « failed »', async () => {
    mockDownload.mockImplementation((_url, uri) => {
      mockFiles.set(uri, { uri, bytes: 3 });
      return Promise.resolve();
    });

    await expect(openDocument(SETTINGS, DOCUMENT)).resolves.toBe('failed');

    expect(mockFiles.has(PATH)).toBe(false);
    expect(mockPreview).not.toHaveBeenCalled();
  });

  it('donne le type d’un tableur d’après son extension', async () => {
    const sheet: DocumentFile = { ...DOCUMENT, name: 'comptes.csv', kind: 'sheet', sheets: 1 };

    await openDocument(SETTINGS, sheet);

    expect(mockPreview).toHaveBeenCalledWith(`file:///cache/documents/${ID}/comptes.csv`, {
      mimeType: 'text/csv',
    });
  });

  it('encode l’identifiant dans l’adresse', async () => {
    await openDocument(SETTINGS, { ...DOCUMENT, id: 'a/b' });

    expect(mockDownload.mock.calls[0]?.[0]).toBe('http://192.168.1.20:3000/documents/a%2Fb');
  });
});

describe('nom de la copie dans le cache', () => {
  it('garde un nom ordinaire, accents compris', () => {
    expect(cachedFileName('Relevé de comptes (2026).pdf')).toBe('Relevé de comptes (2026).pdf');
  });

  it('remplace ce qui ferait un chemin ou casserait une adresse', () => {
    expect(cachedFileName('a/b\\c:d*e?f"g<h>i|j#k%l.pdf')).toBe('a_b_c_d_e_f_g_h_i_j_k_l.pdf');
    expect(cachedFileName('ligne\u0000\u001f.txt')).toBe('ligne__.txt');
  });

  it('jamais un nom fait de points, ni caché', () => {
    expect(cachedFileName('..')).toBe('_.');
    expect(cachedFileName('.bashrc')).toBe('_bashrc');
    expect(cachedFileName('')).toBe('document');
  });

  it('coupe un nom trop long pour le système en gardant l’extension', () => {
    const name = `${'é'.repeat(150)}.docx`;
    const cut = cachedFileName(name);

    expect(cut.endsWith('.docx')).toBe(true);
    expect(new TextEncoder().encode(cut).length).toBeLessThanOrEqual(120);
    expect(cut.startsWith('éé')).toBe(true);
  });
});
