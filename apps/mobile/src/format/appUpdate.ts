import type { UpdateStatus } from '../updates/check';
import { formatClock } from './training';

const MIB = 1024 * 1024;

/** An hour of the phone's clock, the French way: « 10 h 42 ». */
function clockOf(time: number): string {
  const date = new Date(time);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return formatClock(`${hours}:${minutes}`);
}

/**
 * The line of Réglages › Application under the installed version (mockup, part 4); `null` before
 * the first check.
 */
export function updateLine(status: UpdateStatus): string | null {
  switch (status.kind) {
    case 'idle':
      return null;
    case 'up-to-date':
      return `À jour · vérifié à ${clockOf(status.checkedAt)}`;
    case 'downloading': {
      const written = Math.floor(Math.max(0, status.written) / MIB);
      const total = Math.max(1, Math.round(status.release.size / MIB));
      return `Version ${status.release.version} en téléchargement · ${String(written)} Mo sur ${String(total)}`;
    }
    case 'ready':
      return `Version ${status.release.version} prête`;
    case 'failed':
      return `Le téléchargement de la version ${status.release.version} a échoué. Nouvel essai à la prochaine vérification.`;
  }
}

/** How far the download is, from 0 to 1; `null` outside a download. */
export function updateProgress(status: UpdateStatus): number | null {
  if (status.kind !== 'downloading') return null;
  return Math.min(1, Math.max(0, status.written / status.release.size));
}
