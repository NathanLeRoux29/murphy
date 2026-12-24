import type { AppRelease } from '@murphy/shared';

import { updateLine, updateProgress } from '../../src/format/appUpdate';

const MIB = 1024 * 1024;
const NEXT: AppRelease = {
  version: '0.1.262',
  versionCode: 262,
  size: 38 * MIB,
  sha256: 'a'.repeat(64),
};

describe('la ligne de la section Application', () => {
  it('ne dit rien avant la première vérification', () => {
    expect(updateLine({ kind: 'idle' })).toBeNull();
  });

  it('dit « À jour » et l’heure de la vérification, à la française', () => {
    expect(
      updateLine({ kind: 'up-to-date', checkedAt: new Date(2026, 11, 24, 10, 42).getTime() }),
    ).toBe('À jour · vérifié à 10 h 42');
    expect(
      updateLine({ kind: 'up-to-date', checkedAt: new Date(2026, 11, 24, 9, 0).getTime() }),
    ).toBe('À jour · vérifié à 9 h');
  });

  it('dit le téléchargement en Mo, sur la taille annoncée', () => {
    expect(updateLine({ kind: 'downloading', release: NEXT, written: 17.6 * MIB })).toBe(
      'Version 0.1.262 en téléchargement · 17 Mo sur 38',
    );
    expect(updateLine({ kind: 'downloading', release: { ...NEXT, size: 100 }, written: 0 })).toBe(
      'Version 0.1.262 en téléchargement · 0 Mo sur 1',
    );
  });

  it('dit la version prête, et l’échec', () => {
    expect(updateLine({ kind: 'ready', release: NEXT })).toBe('Version 0.1.262 prête');
    expect(updateLine({ kind: 'failed', release: NEXT })).toBe(
      'Le téléchargement de la version 0.1.262 a échoué. Nouvel essai à la prochaine vérification.',
    );
  });
});

describe('la barre du téléchargement', () => {
  it('va de 0 à 1, bornée', () => {
    expect(updateProgress({ kind: 'downloading', release: NEXT, written: 19 * MIB })).toBe(0.5);
    expect(updateProgress({ kind: 'downloading', release: NEXT, written: 40 * MIB })).toBe(1);
    expect(updateProgress({ kind: 'downloading', release: NEXT, written: -1 })).toBe(0);
    expect(updateProgress({ kind: 'ready', release: NEXT })).toBeNull();
  });
});
