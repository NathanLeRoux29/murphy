import { createHash, timingSafeEqual } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Db } from '../db/client.js';
import type { FetchFile } from './download.js';
import {
  ImportError,
  buildCatalog,
  isSafeSvg,
  type EverkineticLock,
  type ExerciseTranslations,
} from './everkinetic.js';

/** The largest catalog file accepted: the real one weighs about 350 KB. */
const MAX_CATALOG_BYTES = 2 * 1024 * 1024;

/** The largest drawing accepted: the real ones weigh 32 KB at most. */
const MAX_DRAWING_BYTES = 256 * 1024;

/** How many files are fetched at once. */
const CONCURRENCY = 8;

/** Where a drawing goes, relative to the data folder: built by `buildCatalog`, checked again. */
const DRAWING_TARGET = /^exercises\/[a-z0-9]+(?:-[a-z0-9]+)*-(?:start|end)\.svg$/;

/** Written only, created or emptied, never through a link put in the place of the file. */
const WRITE_FLAGS =
  fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | fsConstants.O_NOFOLLOW;

export interface ImportOptions {
  db: Db;
  /** The data folder of the server, the folder of the base: the drawings go to its `exercises/`. */
  dataDir: string;
  lock: EverkineticLock;
  translations: ExerciseTranslations;
  fetchFile: FetchFile;
}

/** What an import did: the entries saved, those in French among them, the drawings copied. */
export interface ImportResult {
  exercises: number;
  translated: number;
  drawings: number;
}

/** A file fetched, of the size allowed and of the sum the lock pins; an `ImportError` otherwise. */
async function fetchPinned(
  options: ImportOptions,
  file: string,
  maxBytes: number,
): Promise<Buffer> {
  const expected = options.lock.files[file];
  if (expected === undefined) {
    throw new ImportError(`Everkinetic : ${file} n'a pas de somme de contrôle épinglée.`);
  }
  const data = await options.fetchFile(file, maxBytes);
  if (data.length > maxBytes) {
    throw new ImportError(`Everkinetic : ${file} dépasse la taille permise.`);
  }
  const actual = createHash('sha256').update(data).digest();
  if (!timingSafeEqual(actual, Buffer.from(expected, 'hex'))) {
    throw new ImportError(
      `Everkinetic : somme de contrôle fausse pour ${file} : rien n'est importé.`,
    );
  }
  return data;
}

/** `work` run on every item, `CONCURRENCY` at a time, the results in the order of the items. */
async function inPool<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    // Once one item failed, the others are not started: the whole import is refused.
    while (next < items.length && !failed) {
      const index = next++;
      try {
        results[index] = await work(items[index] as T);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
  return results;
}

/** Writes a file whole (a temporary file, then renamed), readable by the server alone. */
async function writeWhole(file: string, data: Buffer): Promise<void> {
  const temporary = `${file}.tmp`;
  const handle = await fs.open(temporary, WRITE_FLAGS, 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(temporary, file);
}

/**
 * Imports the catalog of Everkinetic at the commit of the lock: the catalog file, then every
 * drawing, each one checked (its sum, its size, a plain SVG) before anything is written; then the
 * drawings copied into `exercises/` of the data folder, and the entries saved in one transaction.
 * An entry already there is replaced (its id comes from its slug); none is removed.
 */
export async function importEverkinetic(options: ImportOptions): Promise<ImportResult> {
  const raw = await fetchPinned(options, 'dist/exercises.json', MAX_CATALOG_BYTES);
  let upstream: unknown;
  try {
    upstream = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new ImportError("Everkinetic : le fichier des exercices n'a pas la forme attendue.");
  }
  const { entries, drawings } = buildCatalog(upstream, options.translations);
  const files = await inPool(drawings, async (drawing) => {
    if (!DRAWING_TARGET.test(drawing.target)) {
      throw new ImportError(`Everkinetic : destination de dessin inattendue (${drawing.target}).`);
    }
    const data = await fetchPinned(options, drawing.source, MAX_DRAWING_BYTES);
    if (!isSafeSvg(data)) {
      throw new ImportError(`Everkinetic : ${drawing.source} n'est pas un dessin SVG simple.`);
    }
    return { target: drawing.target, data };
  });
  await fs.mkdir(path.join(options.dataDir, 'exercises'), { recursive: true, mode: 0o700 });
  for (const { target, data } of files) {
    await writeWhole(path.join(options.dataDir, target), data);
  }
  options.db.exercises.save(entries);
  return {
    exercises: entries.length,
    translated: entries.filter((entry) => entry.exercise.translated).length,
    drawings: files.length,
  };
}
