import { isSharedImage, readSharedAddress, readSharedFiles } from '../../src/share/received';

/** A file as the Android module of expo-share-intent describes it. */
function androidFile(overrides: Record<string, unknown> = {}) {
  return {
    contentUri: 'content://fichiers/document/42',
    filePath: '/storage/emulated/0/Download/Bilan.pdf',
    fileName: 'Bilan.pdf',
    fileSize: '1258291',
    mimeType: 'application/pdf',
    width: null,
    height: null,
    duration: null,
    ...overrides,
  };
}

describe('readSharedFiles', () => {
  it('rend chaque fichier partagé par son adresse content://, son nom, son type et son poids', () => {
    // Le chemin du stockage partagé n'est pas lisible par l'appli : seule l'adresse donnée par
    // l'appli qui partage l'est, le temps du partage.
    expect(readSharedFiles({ type: 'file', files: [androidFile()] })).toEqual([
      {
        uri: 'content://fichiers/document/42',
        name: 'Bilan.pdf',
        mimeType: 'application/pdf',
        size: 1258291,
      },
    ]);
  });

  it('garde l’ordre du partage', () => {
    const files = readSharedFiles({
      type: 'file',
      files: [
        androidFile({ contentUri: 'content://a', fileName: 'a.pdf' }),
        androidFile({ contentUri: 'content://b', fileName: 'b.docx' }),
      ],
    });
    expect(files.map(({ name }) => name)).toEqual(['a.pdf', 'b.docx']);
  });

  it('un poids ou un type inconnus valent null ; un nom absent devient « document »', () => {
    expect(
      readSharedFiles({
        files: [androidFile({ fileName: null, fileSize: null, mimeType: undefined })],
      }),
    ).toEqual([
      { uri: 'content://fichiers/document/42', name: 'document', mimeType: null, size: null },
    ]);
    expect(readSharedFiles({ files: [androidFile({ fileSize: 'beaucoup' })] })[0]?.size).toBeNull();
  });

  it('écarte ce qui n’est pas un fichier lisible : le module glisse parfois une paire en trop', () => {
    // Un seul fichier partagé : le module Android range `"type" to "file"` dans la liste.
    expect(
      readSharedFiles({
        files: [androidFile(), { first: 'type', second: 'file' }, ['type', 'file'], null, 'x'],
      }),
    ).toHaveLength(1);
    expect(readSharedFiles({ files: [androidFile({ contentUri: '' })] })).toEqual([]);
  });

  it('un texte partagé, ou une valeur inattendue, ne donnent aucun fichier', () => {
    expect(readSharedFiles({ type: 'text', text: 'Bonjour' })).toEqual([]);
    expect(readSharedFiles(null)).toEqual([]);
    expect(readSharedFiles('{"files":[]}')).toEqual([]);
    expect(readSharedFiles({ files: 'non' })).toEqual([]);
  });
});

describe('isSharedImage', () => {
  it('une image (par son type, ou par son extension sans type) devient une photo', () => {
    const base = { uri: 'content://a', size: null };
    expect(isSharedImage({ ...base, name: 'photo.jpg', mimeType: 'image/jpeg' })).toBe(true);
    expect(isSharedImage({ ...base, name: 'IMG_1.HEIC', mimeType: null })).toBe(true);
    expect(isSharedImage({ ...base, name: 'scan.png', mimeType: 'IMAGE/PNG' })).toBe(true);
    expect(isSharedImage({ ...base, name: 'Bilan.pdf', mimeType: 'application/pdf' })).toBe(false);
    expect(isSharedImage({ ...base, name: 'notes', mimeType: null })).toBe(false);
  });
});

describe('readSharedAddress (#587)', () => {
  it('l’adresse d’une page partagée depuis le navigateur, seule ou après son titre', () => {
    const url = 'https://exemple-recettes.fr/gratin-dauphinois';
    expect(readSharedAddress({ type: 'text', text: url })).toBe(url);
    expect(readSharedAddress({ type: 'text', text: `Gratin dauphinois\n${url}` })).toBe(url);
    expect(readSharedAddress({ type: 'text', text: `Gratin dauphinois ${url} via Exemple` })).toBe(
      url,
    );
  });

  it('la ponctuation qui suit l’adresse n’en fait pas partie', () => {
    expect(readSharedAddress({ type: 'text', text: 'Regarde https://exemple.fr/tarte.' })).toBe(
      'https://exemple.fr/tarte',
    );
    expect(readSharedAddress({ type: 'text', text: '(https://exemple.fr/tarte)' })).toBe(
      'https://exemple.fr/tarte',
    );
  });

  it('une parenthèse fermante qui répond à une ouvrante de l’adresse en fait partie', () => {
    const url = 'https://fr.wikipedia.org/wiki/Tarte_(dessert)';
    expect(readSharedAddress({ type: 'text', text: url })).toBe(url);
    expect(readSharedAddress({ type: 'text', text: `(${url})` })).toBe(url);
    expect(readSharedAddress({ type: 'text', text: `Voir ${url}.` })).toBe(url);
    expect(readSharedAddress({ type: 'text', text: 'https://exemple.fr/a[1]' })).toBe(
      'https://exemple.fr/a[1]',
    );
    expect(readSharedAddress({ type: 'text', text: 'https://exemple.fr/a{b}}' })).toBe(
      'https://exemple.fr/a{b}',
    );
  });

  it('les points de suspension, l’apostrophe et le tiret qui suivent l’adresse sont retirés', () => {
    expect(readSharedAddress({ type: 'text', text: 'https://exemple.fr/tarte…' })).toBe(
      'https://exemple.fr/tarte',
    );
    expect(readSharedAddress({ type: 'text', text: 'https://exemple.fr/tarte’' })).toBe(
      'https://exemple.fr/tarte',
    );
    expect(
      readSharedAddress({ type: 'text', text: 'https://exemple.fr/tarte— la meilleure' }),
    ).toBe('https://exemple.fr/tarte');
  });

  it('un texte sans adresse web, des fichiers, ou une valeur inattendue : rien', () => {
    expect(readSharedAddress({ type: 'text', text: 'Bonjour' })).toBeNull();
    expect(readSharedAddress({ type: 'text', text: 'ftp://exemple.fr/a' })).toBeNull();
    expect(readSharedAddress({ type: 'text', text: null })).toBeNull();
    expect(readSharedAddress({ type: 'file', files: [androidFile()] })).toBeNull();
    expect(readSharedAddress(null)).toBeNull();
    expect(readSharedAddress('https://exemple.fr')).toBeNull();
  });

  it('une adresse trop longue pour le carnet est laissée de côté', () => {
    const long = `https://exemple.fr/${'a'.repeat(2000)}`;
    expect(readSharedAddress({ type: 'text', text: long })).toBeNull();
  });
});
