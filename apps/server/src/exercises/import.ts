import { createHash, timingSafeEqual } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Db } from '../db/client.js';
import type { ExerciseEntry } from '../db/exercises.js';
import { cleanJpeg } from '../photos/jpeg.js';
import type { FetchFile } from './download.js';
import {
  ImportError,
  buildCatalog,
  isSafeSvg,
  type CatalogLock,
  type ExerciseTranslations,
} from './everkinetic.js';
import { buildStretches, type StretchTranslations } from './freeExerciseDb.js';
import {
  DRAWINGS_FOLDER,
  DRAWING_PATH,
  MAX_DRAWING_BYTES,
  MAX_PHOTO_BYTES,
  MAX_PHOTO_SIDE,
  isRealFolder,
} from './images.js';

/** The largest catalog file accepted: Everkinetic's weighs about 350 KB, free-exercise-db's 1 MB. */
const MAX_CATALOG_BYTES = 2 * 1024 * 1024;

/** The catalog file of both sources, in their repository. */
const CATALOG_FILE = 'dist/exercises.json';

/** How many files are fetched at once. */
const CONCURRENCY = 8;

/** Written only, created anew, never through a link put in the place of the file. */
const WRITE_FLAGS =
  fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW;

const NOT_A_FOLDER = `Everkinetic : le dossier des dessins (${DRAWINGS_FOLDER}) n'est pas un vrai dossier : rien n'est importé.`;

/** A source of the catalog as the import fetches it: its name in the messages, lock and fetcher. */
interface PinnedSource {
  label: string;
  lock: CatalogLock;
  fetchFile: FetchFile;
}

/** The stretches of free-exercise-db: their lock, their French and their fetcher. */
export interface StretchSource {
  lock: CatalogLock;
  translations: StretchTranslations;
  fetchFile: FetchFile;
}

export interface ImportOptions {
  db: Db;
  /** The data folder of the server, the folder of the base: the images go to its `exercises/`. */
  dataDir: string;
  /** Everkinetic: its lock, its French and its fetcher. */
  lock: CatalogLock;
  translations: ExerciseTranslations;
  fetchFile: FetchFile;
  /** The stretches of free-exercise-db, imported with Everkinetic when given. */
  stretches?: StretchSource;
}

/**
 * What an import did: the entries saved, those in French among them, the drawings and the photos
 * copied.
 */
export interface ImportResult {
  exercises: number;
  translated: number;
  drawings: number;
  photos: number;
}

/** A file fetched, of the size allowed and of the sum the lock pins; an `ImportError` otherwise. */
async function fetchPinned(source: PinnedSource, file: string, maxBytes: number): Promise<Buffer> {
  const { label } = source;
  const expected = source.lock.files[file];
  if (expected === undefined) {
    throw new ImportError(`${label} : ${file} n'a pas de somme de contrôle épinglée.`);
  }
  const data = await source.fetchFile(file, maxBytes);
  if (data.length > maxBytes) {
    throw new ImportError(`${label} : ${file} dépasse la taille permise.`);
  }
  const actual = createHash('sha256').update(data).digest();
  if (!timingSafeEqual(actual, Buffer.from(expected, 'hex'))) {
    throw new ImportError(`${label} : somme de contrôle fausse pour ${file} : rien n'est importé.`);
  }
  return data;
}

/** The catalog file of a source, read as JSON; an `ImportError` otherwise. */
async function fetchCatalog(source: PinnedSource): Promise<unknown> {
  const raw = await fetchPinned(source, CATALOG_FILE, MAX_CATALOG_BYTES);
  try {
    return JSON.parse(raw.toString('utf8')) as unknown;
  } catch {
    throw new ImportError(`${source.label} : le fichier des exercices n'a pas la forme attendue.`);
  }
}

/** Refuses a target that is not one of the images the import writes. */
function requireImagePath(source: PinnedSource, target: string): void {
  if (!DRAWING_PATH.test(target)) {
    throw new ImportError(`${source.label} : destination d'image inattendue (${target}).`);
  }
}

/** An image written into the data: where it goes, what it holds. */
interface ImageFile {
  target: string;
  data: Buffer;
}

/** The entries of Everkinetic, and its drawings fetched and checked. */
async function fetchEverkinetic(
  options: ImportOptions,
): Promise<{ entries: ExerciseEntry[]; files: ImageFile[] }> {
  const source = { label: 'Everkinetic', lock: options.lock, fetchFile: options.fetchFile };
  const { entries, drawings } = buildCatalog(await fetchCatalog(source), options.translations);
  const files = await inPool(drawings, async (drawing) => {
    requireImagePath(source, drawing.target);
    const data = await fetchPinned(source, drawing.source, MAX_DRAWING_BYTES);
    if (!isSafeSvg(data)) {
      throw new ImportError(`Everkinetic : ${drawing.source} n'est pas un dessin SVG simple.`);
    }
    return { target: drawing.target, data };
  });
  return { entries, files };
}

/**
 * The stretches of free-exercise-db, and their photos fetched and checked: a well-formed JPEG of
 * `MAX_PHOTO_SIDE` pixels a side at most, copied without its metadata (`cleanJpeg`, as the photos
 * of the discussion).
 */
async function fetchStretches(
  stretches: StretchSource,
): Promise<{ entries: ExerciseEntry[]; files: ImageFile[] }> {
  const source = { label: 'free-exercise-db', ...stretches };
  const { entries, photos } = buildStretches(await fetchCatalog(source), stretches.translations);
  const files = await inPool(photos, async (photo) => {
    requireImagePath(source, photo.target);
    const checked = cleanJpeg(
      await fetchPinned(source, photo.source, MAX_PHOTO_BYTES),
      MAX_PHOTO_SIDE,
    );
    if (!checked.ok) {
      throw new ImportError(
        checked.reason === 'too_large'
          ? `free-exercise-db : ${photo.source} dépasse la taille permise.`
          : `free-exercise-db : ${photo.source} n'est pas une photo JPEG valide.`,
      );
    }
    return { target: photo.target, data: checked.data };
  });
  return { entries, files };
}

/** Refuses an exercise both sources give: one would take the place of the other. */
function requireDistinctSlugs(entries: readonly ExerciseEntry[]): void {
  const seen = new Set<string>();
  for (const { exercise } of entries) {
    if (seen.has(exercise.slug)) {
      throw new ImportError(
        `Catalogue : l'exercice ${exercise.slug} vient de deux sources : rien n'est importé.`,
      );
    }
    seen.add(exercise.slug);
  }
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

/** Writes a new file whole, on the disk, readable by the server alone. */
async function writeNew(file: string, data: Buffer): Promise<void> {
  const handle = await fs.open(file, WRITE_FLAGS, 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Refuses a folder of the drawings that is there but is not a real folder (a link). */
async function requireRealFolder(folder: string): Promise<void> {
  if ((await isRealFolder(folder)) === false) throw new ImportError(NOT_A_FOLDER);
}

/**
 * Puts the drawings in place all at once: written into `exercises.new/`, which then takes the
 * place of `exercises/` by a rename, the previous folder kept as `exercises.old/` for that time
 * only. A drawing no longer imported goes with the previous folder. On a failure, the previous
 * drawings stay; the work folders, generated by the import alone, never stay.
 */
async function installDrawings(
  dataDir: string,
  files: readonly { target: string; data: Buffer }[],
): Promise<void> {
  const folder = path.join(dataDir, DRAWINGS_FOLDER);
  const staging = `${folder}.new`;
  const previous = `${folder}.old`;
  await requireRealFolder(folder);
  // What a run cut short left behind.
  await fs.rm(staging, { recursive: true, force: true });
  await fs.rm(previous, { recursive: true, force: true });
  try {
    await fs.mkdir(staging, { mode: 0o700 });
    // The mask of the process may have taken rights away from the mode given.
    await fs.chmod(staging, 0o700);
    for (const { target, data } of files) {
      await writeNew(path.join(staging, path.basename(target)), data);
    }
    const replacing = (await isRealFolder(folder)) === true;
    if (replacing) await fs.rename(folder, previous);
    try {
      await fs.rename(staging, folder);
    } catch (error) {
      if (replacing) await fs.rename(previous, folder);
      throw error;
    }
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  // The import succeeded: a previous folder that would not go is cleared by the next one.
  await fs.rm(previous, { recursive: true, force: true }).catch(() => undefined);
}

/**
 * A run cut short between the two renames of `installDrawings` left the drawings in
 * `exercises.old/` only, `exercises/` gone: that copy is put back first, before any cleaning.
 */
async function recoverDrawings(dataDir: string): Promise<void> {
  const folder = path.join(dataDir, DRAWINGS_FOLDER);
  if ((await isRealFolder(folder)) !== undefined) return;
  if ((await isRealFolder(`${folder}.old`)) === true) await fs.rename(`${folder}.old`, folder);
}

/**
 * Imports the catalog at the commits of the locks: Everkinetic (its catalog file, then every
 * drawing, each one checked: its sum, its size, a plain SVG), then the stretches of
 * free-exercise-db when given (its catalog file, then every photo: its sum, its size, a JPEG
 * copied without its metadata), all before anything is written; then the images put in place all
 * at once in `exercises/` of the data folder (`installDrawings`), and the entries saved in one
 * transaction.
 * An entry already there is replaced (its id comes from its slug); none is removed.
 */
export async function importCatalog(options: ImportOptions): Promise<ImportResult> {
  await recoverDrawings(options.dataDir);
  // Refused before anything is fetched, and checked again before the images are put in place.
  await requireRealFolder(path.join(options.dataDir, DRAWINGS_FOLDER));
  const everkinetic = await fetchEverkinetic(options);
  const stretches =
    options.stretches === undefined
      ? { entries: [], files: [] }
      : await fetchStretches(options.stretches);
  const entries = [...everkinetic.entries, ...stretches.entries];
  requireDistinctSlugs(entries);
  await installDrawings(options.dataDir, [...everkinetic.files, ...stretches.files]);
  options.db.exercises.save(entries);
  return {
    exercises: entries.length,
    translated: entries.filter((entry) => entry.exercise.translated).length,
    drawings: everkinetic.files.length,
    photos: stretches.files.length,
  };
}
