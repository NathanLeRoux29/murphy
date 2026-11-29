// Ce test lit les sources sous Node : les types Node ne sont chargés qu'ici, pas dans l'appli.
/// <reference types="node" />
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const srcDir = path.join(__dirname, '..', 'src');
// Seul src/theme.ts définit des couleurs : il n'est pas dans ces dossiers.
const scannedDirs = ['app', 'components'].map((dir) => path.join(srcDir, dir));
const HEX_COLOR = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/gi;

function findHexColors(source: string): string[] {
  return source.match(HEX_COLOR) ?? [];
}

function listSourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.(?:ts|tsx|js|jsx)$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

describe('couleurs écrites en dur', () => {
  it('repère les couleurs #RGB, #RGBA, #RRGGBB et #RRGGBBAA', () => {
    expect(
      findHexColors("color: '#fff', a: '#FFFA', b: '#A78BFA', c: '#00000080', d: '#123456789'"),
    ).toEqual(['#fff', '#FFFA', '#A78BFA', '#00000080']);
    expect(findHexColors('const x = 1; // aucune couleur')).toEqual([]);
  });

  it('trouve bien les écrans à parcourir', () => {
    expect(listSourceFiles(path.join(srcDir, 'app'))).toContain(
      path.join(srcDir, 'app', '_layout.tsx'),
    );
  });

  it('n’en trouve aucune dans src/app/ ni src/components/ (seul src/theme.ts en définit)', () => {
    const offenders = scannedDirs
      .flatMap(listSourceFiles)
      .flatMap((file) =>
        findHexColors(readFileSync(file, 'utf8')).map(
          (color) => `${path.relative(srcDir, file)} : ${color}`,
        ),
      );

    expect(offenders).toEqual([]);
  });
});
