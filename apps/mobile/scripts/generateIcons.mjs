// Génère les PNG de l'icône et de l'écran de démarrage depuis les sources SVG versionnées
// (assets/images/source/) : `pnpm icons`, ou `node scripts/generateIcons.mjs <dossier>` pour
// écrire ailleurs (le test vérifie ainsi que les PNG du dépôt sont régénérés à l'octet près).
// Le rendu de resvg est déterministe : même source et même version, mêmes octets.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourceDir = path.join(appDir, 'assets', 'images', 'source');
const outDir = path.resolve(process.argv[2] ?? path.join(appDir, 'assets', 'images'));

const TARGETS = [
  { source: 'icon.svg', output: 'icon.png', width: 1024 },
  { source: 'adaptive-foreground.svg', output: 'android-icon-foreground.png', width: 1024 },
  { source: 'adaptive-background.svg', output: 'android-icon-background.png', width: 1024 },
  { source: 'adaptive-monochrome.svg', output: 'android-icon-monochrome.png', width: 1024 },
  { source: 'splash.svg', output: 'splash-icon.png', width: 512 },
  { source: 'notification.svg', output: 'notification-icon.png', width: 96 },
];

mkdirSync(outDir, { recursive: true });
for (const { source, output, width } of TARGETS) {
  const svg = readFileSync(path.join(sourceDir, source), 'utf8');
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng();
  writeFileSync(path.join(outDir, output), png);
  process.stdout.write(`${output} : ${width} × ${width}\n`);
}
