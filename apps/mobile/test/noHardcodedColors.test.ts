// Ce test lit les sources sous Node : les types Node ne sont chargés qu'ici, pas dans l'appli.
/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const srcDir = path.join(__dirname, '..', 'src');
// Seul fichier autorisé à écrire des couleurs.
const themeFile = path.join(srcDir, 'theme.ts');

// Une couleur écrite comme chaîne : '#RGB', '#RGBA', '#RRGGBB', '#RRGGBBAA', 'white', 'black',
// 'transparent', ou le début d'un 'rgb(…)', 'rgba(…)', 'hsl(…)', 'hsla(…)'.
// Un « #104 » dans un commentaire n'est pas entre guillemets : il n'est pas signalé.
const COLOR_LITERAL =
  /(['"`])(?:#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\1|(?:white|black|transparent)\1|(?:rgba?|hsla?)\()/gi;

function findColorLiterals(source: string): string[] {
  return source.match(COLOR_LITERAL) ?? [];
}

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.(?:ts|tsx|js|jsx)$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

describe('couleurs écrites en dur', () => {
  it.each([
    "'#fff'",
    '"#FFFA"',
    '`#A78BFA`',
    "'#00000080'",
    "'white'",
    '"Black"',
    "'transparent'",
    "'rgb(0, 0, 0)'",
    "'rgba(0, 0, 0, 0.5)'",
    "'hsl(0, 0%, 0%)'",
  ])('repère %s', (literal) => {
    expect(findColorLiterals(`const style = { color: ${literal} };`)).toHaveLength(1);
  });

  it.each([
    '// voir l’issue #104',
    "const id = '#123456789';",
    "const notHex = '#ffg';",
    "const label = 'blanc et noir';",
    'const isWhite = whiteList.length > 0;',
  ])('ignore %s', (source) => {
    expect(findColorLiterals(source)).toEqual([]);
  });

  it('parcourt tout src/, y compris src/theme.ts qui est ensuite mis à part', () => {
    const files = listSourceFiles(srcDir);
    expect(files).toContain(path.join(srcDir, 'app', '_layout.tsx'));
    expect(files).toContain(themeFile);
  });

  it('n’en trouve aucune dans src/, en dehors de src/theme.ts', () => {
    const offenders = listSourceFiles(srcDir)
      .filter((file) => file !== themeFile)
      .flatMap((file) =>
        findColorLiterals(readFileSync(file, 'utf8')).map(
          (color) => `${path.relative(srcDir, file)} : ${color}`,
        ),
      );

    expect(offenders).toEqual([]);
  });
});
