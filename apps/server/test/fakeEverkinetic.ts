import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EverkineticLock } from '../src/exercises/everkinetic.js';

/*
 * A small fake Everkinetic, in `fixtures/everkinetic/`: what the repository holds under `dist/`
 * (four exercises, one of them a slug given twice, one without translation and with one drawing
 * only), never downloaded.
 */
const root = fileURLToPath(new URL('fixtures/everkinetic', import.meta.url));

/** The files of the fake catalog the import fetches, as paths of the repository. */
const FILES = [
  'dist/exercises.json',
  'dist/svg/0001-relaxation.svg',
  'dist/svg/0001-tension.svg',
  'dist/svg/0002-relaxation.svg',
  'dist/svg/0002-tension.svg',
];

/** A file of the fake repository, by its path there (`dist/…`). */
export function fakeEverkineticFile(file: string): Buffer {
  if (!file.startsWith('dist/')) throw new Error(`Not a file of the fake catalog: ${file}`);
  return fs.readFileSync(path.join(root, file.slice('dist/'.length)));
}

/** The SHA-256 of `data`, in hexadecimal. */
export function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/** The lock of the fake catalog: the right sums of its files. */
export function fakeEverkineticLock(): EverkineticLock {
  return {
    repository: 'everkinetic/data',
    commit: '446bb9a3d0c3beb6b84f7c9d77dfc8af707a2ab6',
    files: Object.fromEntries(FILES.map((file) => [file, sha256(fakeEverkineticFile(file))])),
  };
}
