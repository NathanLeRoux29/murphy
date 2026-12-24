import type { AppRelease } from '@murphy/shared';

import { apkFile, createUpdateFiles } from '../../src/updates/files';

/** The files of the fake cache: their content, and their digest. */
const mockFiles = new Map<string, { size: number; sha256: string }>();
const mockDirectories = new Set<string>();
const mockDownload = jest.fn<Promise<void>, [string, string, Record<string, unknown>]>();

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
    get exists() {
      return mockDirectories.has(this.uri);
    }
    create(options: { intermediates?: boolean; idempotent?: boolean }) {
      if (options.intermediates !== true || options.idempotent !== true) throw new Error('options');
      mockDirectories.add(this.uri);
    }
    list() {
      return [...mockFiles.keys()]
        .filter((uri) => uri.startsWith(`${this.uri}/`))
        .map((uri) => new File(uri));
    }
  }
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get name() {
      return this.uri.slice(this.uri.lastIndexOf('/') + 1);
    }
    get exists() {
      return mockFiles.has(this.uri);
    }
    get size() {
      return mockFiles.get(this.uri)?.size ?? 0;
    }
    get contentUri() {
      return this.uri.replace('file:///cache', 'content://murphy/cache');
    }
    digest(algorithm: string) {
      if (algorithm !== 'SHA-256') return Promise.reject(new Error('algorithme'));
      const file = mockFiles.get(this.uri);
      // « illisible » : un fichier que le système ne peut pas relire.
      return file === undefined || file.sha256 === 'illisible'
        ? Promise.reject(new Error('illisible'))
        : Promise.resolve(file.sha256);
    }
    delete() {
      if (!mockFiles.delete(this.uri)) throw new Error('absent');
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

function release(versionCode: number): AppRelease {
  return {
    version: `0.1.${String(versionCode)}`,
    versionCode,
    size: 1200,
    sha256: 'a'.repeat(64),
  };
}

const NEXT = release(262);
const PATH = 'file:///cache/updates/murphy-0.1.262.apk';
const APK = {
  url: 'http://192.168.1.20:3000/app/apk/262',
  headers: { Authorization: 'Bearer code-de-test' },
};

function files() {
  return createUpdateFiles((versionCode) => ({
    ...APK,
    url: `http://192.168.1.20:3000/app/apk/${String(versionCode)}`,
  }));
}

beforeEach(() => {
  mockFiles.clear();
  mockDirectories.clear();
  mockDownload.mockReset();
  mockDownload.mockImplementation((_url, uri, options) => {
    (options['onProgress'] as (data: { bytesWritten: number; totalBytes: number }) => void)({
      bytesWritten: 600,
      totalBytes: 1200,
    });
    mockFiles.set(uri, { size: 1200, sha256: 'a'.repeat(64) });
    return Promise.resolve();
  });
});

describe('the APKs of the cache', () => {
  it('downloads the APK of a version with the access code, from zero, saying its progress', async () => {
    const progress: number[] = [];
    await files().download(NEXT, (written) => progress.push(written));
    expect(mockDirectories).toEqual(new Set(['file:///cache/updates']));
    expect(mockDownload).toHaveBeenCalledWith(
      APK.url,
      PATH,
      expect.objectContaining({ headers: APK.headers, idempotent: true }),
    );
    expect(progress).toEqual([600]);
    expect(await files().isWhole(NEXT)).toBe(true);
  });

  it('rejects when the download is cut', async () => {
    mockDownload.mockRejectedValueOnce(new Error('coupure'));
    await expect(files().download(NEXT, () => undefined)).rejects.toThrow('coupure');
  });

  it('is not whole when absent, of another size or of another fingerprint', async () => {
    expect(await files().isWhole(NEXT)).toBe(false);
    mockFiles.set(PATH, { size: 1199, sha256: 'a'.repeat(64) });
    expect(await files().isWhole(NEXT)).toBe(false);
    mockFiles.set(PATH, { size: 1200, sha256: 'b'.repeat(64) });
    expect(await files().isWhole(NEXT)).toBe(false);
  });

  it('is not whole when its fingerprint cannot be read', async () => {
    mockFiles.set(PATH, { size: 1200, sha256: 'illisible' });
    expect(await files().isWhole(NEXT)).toBe(false);
  });

  it('erases every APK but the one kept', () => {
    mockDirectories.add('file:///cache/updates');
    for (const code of [261, 262, 263]) {
      mockFiles.set(`file:///cache/updates/murphy-0.1.${String(code)}.apk`, {
        size: 1,
        sha256: '',
      });
    }
    files().clear(NEXT);
    expect([...mockFiles.keys()]).toEqual([PATH]);
    files().clear();
    expect([...mockFiles.keys()]).toEqual([]);
  });

  it('erases nothing when the folder is not there', () => {
    expect(() => {
      files().clear();
    }).not.toThrow();
  });

  it('gives the content address of the APK of a version, for Android’s installer', () => {
    expect(apkFile(NEXT).contentUri).toBe('content://murphy/cache/updates/murphy-0.1.262.apk');
  });
});
