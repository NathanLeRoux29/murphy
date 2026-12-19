import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { z } from 'zod';
import { DEFAULT_DB_PATH } from '../config.js';
import { createDb, type Db } from '../db/client.js';
import { MIGRATIONS_FOLDER } from '../migrations.js';
import { FREE_EXERCISE_DB_FILES, rawGithubFetcher, type FetchFile } from './download.js';
import {
  ImportError,
  catalogLockSchema,
  everkineticLockSchema,
  exerciseTranslationsSchema,
} from './everkinetic.js';
import { stretchTranslationsSchema } from './freeExerciseDb.js';
import { importCatalog } from './import.js';

/** The data of the two sources, in `data/` of the server's package: their French, their lock. */
const dataFile = (name: string) => fileURLToPath(new URL(`../../data/${name}`, import.meta.url));
const TRANSLATIONS_FILE = dataFile('exercises.fr.json');
const LOCK_FILE = dataFile('everkinetic.lock.json');
const STRETCH_TRANSLATIONS_FILE = dataFile('free-exercise-db.fr.json');
const STRETCH_LOCK_FILE = dataFile('free-exercise-db.lock.json');

/** A file of the data folder the command may not write or remove; never its path. */
const RIGHTS_REFUSED =
  "Accès refusé à un fichier : vérifie les droits sur le dossier de DB_PATH ; rien n'est importé.";

/** A JSON file of `data/` read through its schema; `undefined` when it does not read. */
function readDataFile<T>(file: string, schema: z.ZodType<T>): T | undefined {
  try {
    const parsed = schema.safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** What the tests put in the place of the network and of the files of `data/`. */
interface ImportSeams {
  fetchFile?: FetchFile;
  lockFile?: string;
  translationsFile?: string;
  fetchStretchFile?: FetchFile;
  stretchLockFile?: string;
  stretchTranslationsFile?: string;
}

/**
 * Runs `exercises:import`: the catalog of Everkinetic and the stretches of free-exercise-db, each
 * at its pinned commit, into the base of `DB_PATH`, opened beside the server, which may be
 * running; the drawings and the photos into `exercises/` next to the base. Resolves with the exit
 * code. Never prints a path of the machine.
 */
export async function runExerciseImport(
  env: NodeJS.ProcessEnv,
  print: (line: string) => void,
  seams: ImportSeams = {},
): Promise<number> {
  const lock = readDataFile(seams.lockFile ?? LOCK_FILE, everkineticLockSchema);
  if (lock === undefined) {
    print("Le fichier data/everkinetic.lock.json est invalide : rien n'est importé.");
    return 1;
  }
  const translations = readDataFile(
    seams.translationsFile ?? TRANSLATIONS_FILE,
    exerciseTranslationsSchema,
  );
  if (translations === undefined) {
    print("Le fichier data/exercises.fr.json est invalide : rien n'est importé.");
    return 1;
  }
  const stretchLock = readDataFile(seams.stretchLockFile ?? STRETCH_LOCK_FILE, catalogLockSchema);
  if (stretchLock === undefined) {
    print("Le fichier data/free-exercise-db.lock.json est invalide : rien n'est importé.");
    return 1;
  }
  const stretchTranslations = readDataFile(
    seams.stretchTranslationsFile ?? STRETCH_TRANSLATIONS_FILE,
    stretchTranslationsSchema,
  );
  if (stretchTranslations === undefined) {
    print("Le fichier data/free-exercise-db.fr.json est invalide : rien n'est importé.");
    return 1;
  }
  // A blank DB_PATH counts as unset, as in the configuration of the server.
  const given = env['DB_PATH']?.trim();
  const dbPath = given === undefined || given === '' ? DEFAULT_DB_PATH : given;
  let db: Db;
  try {
    db = createDb(dbPath, { migrationsFolder: MIGRATIONS_FOLDER, recoverInterrupted: false });
  } catch {
    print('La base ne peut pas être ouverte : vérifie DB_PATH.');
    return 1;
  }
  try {
    const result = await importCatalog({
      db,
      dataDir: path.dirname(dbPath),
      lock,
      translations,
      fetchFile: seams.fetchFile ?? rawGithubFetcher(lock),
      stretches: {
        lock: stretchLock,
        translations: stretchTranslations,
        fetchFile:
          seams.fetchStretchFile ??
          rawGithubFetcher(stretchLock, { files: FREE_EXERCISE_DB_FILES }),
      },
    });
    print(
      `Catalogue importé : ${String(result.exercises)} exercices (${String(result.translated)} en français), ${String(result.drawings)} dessins et ${String(result.photos)} photos dans le dossier des données.`,
    );
    return 0;
  } catch (error) {
    if (error instanceof ImportError) {
      print(error.message);
      return 1;
    }
    const { code } = error as { code?: unknown };
    if (code === 'EACCES' || code === 'EPERM') {
      print(RIGHTS_REFUSED);
      return 1;
    }
    throw error;
  } finally {
    db.close();
  }
}
