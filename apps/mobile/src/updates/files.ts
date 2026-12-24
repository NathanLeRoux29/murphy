import type { AppRelease } from '@murphy/shared';
import { Directory, File, Paths } from 'expo-file-system';

import type { UpdateFiles } from './check';

/**
 * The APKs downloaded (#509), in the cache of the app: `updates/murphy-0.1.N.apk`. One is kept,
 * the one of the version ready; the system may clear the cache, and the next check downloads it
 * again.
 */

/** The longest download: about 40 MB, on any network. */
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

function folder(): Directory {
  return new Directory(Paths.cache, 'updates');
}

/** The APK of a version in the cache: its `contentUri` goes to Android's installer. */
export function apkFile(release: AppRelease): File {
  return new File(folder(), `murphy-${release.version}.apk`);
}

/**
 * The cache of the APKs, downloaded from the server with the access code (`apk` gives the address
 * of a version and its header).
 */
export function createUpdateFiles(
  apk: (versionCode: number) => { url: string; headers: Record<string, string> },
): UpdateFiles {
  return {
    async isWhole(release) {
      const file = apkFile(release);
      if (!file.exists || file.size !== release.size) return false;
      try {
        return (await file.digest('SHA-256')) === release.sha256;
      } catch {
        return false;
      }
    },
    async download(release, onProgress) {
      folder().create({ intermediates: true, idempotent: true });
      const { url, headers } = apk(release.versionCode);
      // Un téléchargement qui ne finit pas s'arrête : la vérification suivante repart de zéro.
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
      }, DOWNLOAD_TIMEOUT_MS);
      try {
        await File.downloadFileAsync(url, apkFile(release), {
          headers,
          idempotent: true,
          signal: controller.signal,
          onProgress: ({ bytesWritten }) => {
            onProgress(bytesWritten);
          },
        });
      } finally {
        clearTimeout(timer);
      }
    },
    clear(keep) {
      const kept = keep === undefined ? undefined : apkFile(keep).uri;
      try {
        const directory = folder();
        if (!directory.exists) return;
        for (const entry of directory.list()) {
          if (entry.uri !== kept) entry.delete();
        }
      } catch {
        // Hors de portée : le système vide le cache d'une appli de toute façon.
      }
    },
  };
}
