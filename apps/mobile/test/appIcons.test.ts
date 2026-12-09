// Ce test lit les PNG et lance le script de génération sous Node : les types Node ne sont
// chargés qu'ici, pas dans l'appli.
/// <reference types="node" />
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';

import appJson from '../app.json';

const { expo } = appJson;
const imagesDir = path.join(__dirname, '..', 'assets', 'images');

/** The mascot grid (100 × 100) lives in the central 62 % of an adaptive icon of 108 × 108. */
const GRID = 108;
const SCALE = 0.62;
const OFFSET = 23;

/** Colors of the mascot, as drawn by src/components/Murphy.tsx (mood « content »). */
const BODY: RGB = [0xa7, 0x8b, 0xfa];
const FACE: RGB = [0x2e, 0x10, 0x65];
const CHEEK: RGB = [0xf9, 0xa8, 0xd4];

type RGB = [number, number, number];

function readPng(file: string): PNG {
  return PNG.sync.read(readFileSync(path.join(imagesDir, file)));
}

function pixelAt(png: PNG, x: number, y: number): [number, number, number, number] {
  const index = (png.width * y + x) << 2;
  return [
    png.data[index] ?? 0,
    png.data[index + 1] ?? 0,
    png.data[index + 2] ?? 0,
    png.data[index + 3] ?? 0,
  ];
}

/** The pixel under a point (gx, gy) of the mascot grid, in an adaptive icon rendered at any size. */
function iconPixel(png: PNG, gx: number, gy: number): [number, number, number, number] {
  const unit = png.width / GRID;
  return pixelAt(
    png,
    Math.round((OFFSET + gx * SCALE) * unit),
    Math.round((OFFSET + gy * SCALE) * unit),
  );
}

function expectColor(actual: [number, number, number, number], [r, g, b]: RGB, alpha = 255) {
  expect(actual).toEqual([r, g, b, alpha]);
}

function expectTransparent(actual: [number, number, number, number]) {
  expect(actual[3]).toBe(0);
}

/**
 * The PNG encoding of resvg may vary (another platform, another version: filters, chunks), the
 * drawn image must not: same dimensions, and each channel within `tolerance` levels.
 */
function expectSamePixels(actual: PNG, expected: PNG, tolerance = 2) {
  expect(actual.width).toBe(expected.width);
  expect(actual.height).toBe(expected.height);
  let worst = 0;
  for (let i = 0; i < expected.data.length; i++) {
    worst = Math.max(worst, Math.abs((actual.data[i] ?? 0) - (expected.data[i] ?? 0)));
  }
  expect(worst).toBeLessThanOrEqual(tolerance);
}

describe('icônes de l’appli', () => {
  it('sont annoncées par app.json, avec un fond d’icône adaptative noir', () => {
    expect(expo.icon).toBe('./assets/images/icon.png');
    expect(expo.android.adaptiveIcon).toEqual({
      backgroundColor: '#000000',
      foregroundImage: './assets/images/android-icon-foreground.png',
      backgroundImage: './assets/images/android-icon-background.png',
      monochromeImage: './assets/images/android-icon-monochrome.png',
    });
  });

  it('affiche la mascotte à une taille proche de la maquette au démarrage', () => {
    expect(expo.plugins).toContainEqual([
      'expo-splash-screen',
      expect.objectContaining({ imageWidth: 100 }),
    ]);
  });

  it('sont régénérées au pixel près par le script, depuis les sources SVG versionnées', () => {
    const outDir = mkdtempSync(path.join(tmpdir(), 'murphy-icons-'));
    try {
      execFileSync(process.execPath, ['scripts/generateIcons.mjs', outDir], {
        cwd: path.join(__dirname, '..'),
      });
      for (const file of [
        'icon.png',
        'android-icon-foreground.png',
        'android-icon-background.png',
        'android-icon-monochrome.png',
        'splash-icon.png',
        'notification-icon.png',
      ]) {
        expectSamePixels(PNG.sync.read(readFileSync(path.join(outDir, file))), readPng(file));
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('icon.png : 1024 × 1024, fond noir opaque, mascotte à l’échelle de la maquette', () => {
    const png = readPng('icon.png');
    expect([png.width, png.height]).toEqual([1024, 1024]);
    expectColor(pixelAt(png, 2, 2), [0, 0, 0]);
    expectColor(iconPixel(png, 50, 20), BODY);
    expectColor(iconPixel(png, 38, 38), FACE);
    expectColor(iconPixel(png, 25, 50), CHEEK);
  });

  it('android-icon-background.png : 1024 × 1024, noir uni opaque', () => {
    const png = readPng('android-icon-background.png');
    expect([png.width, png.height]).toEqual([1024, 1024]);
    expectColor(pixelAt(png, 2, 2), [0, 0, 0]);
    expectColor(pixelAt(png, 512, 512), [0, 0, 0]);
  });

  it('android-icon-foreground.png : 1024 × 1024, fond transparent, mascotte en zone sûre', () => {
    const png = readPng('android-icon-foreground.png');
    expect([png.width, png.height]).toEqual([1024, 1024]);
    expectTransparent(pixelAt(png, 2, 2));
    expectColor(iconPixel(png, 50, 20), BODY, 255);
    expectColor(iconPixel(png, 38, 38), FACE);
    expectColor(iconPixel(png, 25, 50), CHEEK);
  });

  it('android-icon-monochrome.png : silhouette blanche de la bulle, yeux et sourire évidés, sans joues', () => {
    const png = readPng('android-icon-monochrome.png');
    expect([png.width, png.height]).toEqual([1024, 1024]);
    expectTransparent(pixelAt(png, 2, 2));
    expectColor(iconPixel(png, 50, 20), [0xff, 0xff, 0xff]);
    expectTransparent(iconPixel(png, 38, 38));
    expectTransparent(iconPixel(png, 50, 55));
    // Sans les joues : là où elles se posent, il n'y a que la bulle, et pas de trou.
    expectColor(iconPixel(png, 25, 50), [0xff, 0xff, 0xff]);
  });

  it('notification-icon.png : silhouette blanche sur fond transparent, à la taille des petites icônes', () => {
    // L'icône de la barre d'état d'Android doit être blanche sur transparent : Android la colore
    // et la découpe lui-même. 96 px, la taille de la densité la plus haute (24 dp à xxxhdpi).
    const png = readPng('notification-icon.png');
    expect([png.width, png.height]).toEqual([96, 96]);
    expectTransparent(pixelAt(png, 2, 2));
    // Le centre de la bulle est blanc, les yeux sont évidés (transparents) : le glyphe entier,
    // sans la marge de zone sûre de l'icône adaptative.
    const unit = png.width / 88;
    const at = (gx: number, gy: number) =>
      pixelAt(png, Math.round(gx * unit), Math.round(gy * unit));
    expectColor(at(44, 26), [0xff, 0xff, 0xff]);
    expectTransparent(at(32, 32));
    expectTransparent(at(44, 50));
    // La queue de la bulle est là, en bas à gauche.
    expectColor(at(24, 74), [0xff, 0xff, 0xff]);
  });

  it('splash-icon.png : mascotte seule sur fond transparent', () => {
    const png = readPng('splash-icon.png');
    expect([png.width, png.height]).toEqual([512, 512]);
    expectTransparent(pixelAt(png, 2, 2));
    const unit = png.width / 100;
    expectColor(pixelAt(png, Math.round(50 * unit), Math.round(20 * unit)), BODY);
    expectColor(pixelAt(png, Math.round(38 * unit), Math.round(38 * unit)), FACE);
  });
});
