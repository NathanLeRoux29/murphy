import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../db/client';
import type { FetchFile } from './download';
import {
  ImportError,
  exerciseIdFor,
  type EverkineticLock,
  type ExerciseTranslations,
} from './everkinetic';
import { fakeEverkineticFile, fakeEverkineticLock, sha256 } from '../../test/fakeEverkinetic.js';
import { fakeFreeExerciseDbFile, fakeFreeExerciseDbLock } from '../../test/fakeFreeExerciseDb.js';
import { FAKE_GPS, buildJpeg, jpegOfSize } from '../../test/jpeg.js';
import type { StretchTranslations } from './freeExerciseDb';
import { importCatalog } from './import';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

const fixture = fakeEverkineticFile;
const fixtureLock = fakeEverkineticLock;

/** A fetcher of the fake Everkinetic; `replace` swaps the content of some files. */
function fixtureFetcher(replace: Record<string, Buffer> = {}) {
  const asked: string[] = [];
  const fetchFile: FetchFile = (file) => {
    asked.push(file);
    return Promise.resolve(replace[file] ?? fixture(file));
  };
  return { fetchFile, asked };
}

const translations: ExerciseTranslations = {
  license: 'CC BY-SA 4.0',
  muscles: { 'pectoralis major': 'pectoraux', quadriceps: 'quadriceps' },
  equipment: { barbell: 'barre' },
  exercises: {
    'bench-press': {
      name: 'Développé couché à la barre',
      steps: ['Allonge-toi sur un banc plat.'],
      mistakes: [],
    },
    'barbell-squat': {
      name: 'Squat à la barre',
      steps: ['Place la barre sur tes épaules.'],
      mistakes: [],
      startDrawing: 'tension',
    },
  },
};

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ImportError) return error.message;
    throw error;
  }
  throw new Error('Not refused.');
}

describe('importCatalog', () => {
  let db: Db;
  let dataDir: string;

  beforeEach(() => {
    db = createDb(':memory:', { migrationsFolder });
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-exercises-'));
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  function run(overrides: { lock?: EverkineticLock; fetchFile?: FetchFile } = {}) {
    return importCatalog({
      db,
      dataDir,
      lock: overrides.lock ?? fixtureLock(),
      translations,
      fetchFile: overrides.fetchFile ?? fixtureFetcher().fetchFile,
    });
  }

  function writtenFiles(): string[] {
    const dir = path.join(dataDir, 'exercises');
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  }

  it('fills the catalog and copies the drawings, start and end, into the data', async () => {
    expect(await run()).toEqual({ exercises: 3, translated: 2, drawings: 4, photos: 0 });
    expect(db.exercises.count()).toBe(3);
    expect(db.exercises.get(exerciseIdFor('bench-press'))?.name).toBe(
      'Développé couché à la barre',
    );
    expect(db.exercises.get(exerciseIdFor('seated-curl'))?.translated).toBe(false);
    expect(writtenFiles()).toEqual([
      'barbell-squat-end.svg',
      'barbell-squat-start.svg',
      'bench-press-end.svg',
      'bench-press-start.svg',
    ]);
    const read = (name: string) => fs.readFileSync(path.join(dataDir, 'exercises', name));
    expect(read('bench-press-start.svg')).toEqual(fixture('dist/svg/0001-relaxation.svg'));
    expect(read('barbell-squat-start.svg')).toEqual(fixture('dist/svg/0002-tension.svg'));
    expect(read('barbell-squat-end.svg')).toEqual(fixture('dist/svg/0002-relaxation.svg'));
  });

  it('keeps the folder and the drawings for the server alone', async () => {
    await run();
    const mode = (file: string) => fs.statSync(path.join(dataDir, file)).mode & 0o777;
    expect(mode('exercises')).toBe(0o700);
    expect(mode('exercises/bench-press-start.svg')).toBe(0o600);
  });

  it('sets the folder back to 700 when it was there already', async () => {
    fs.mkdirSync(path.join(dataDir, 'exercises'), { mode: 0o755 });
    fs.chmodSync(path.join(dataDir, 'exercises'), 0o755);
    await run();
    expect(fs.statSync(path.join(dataDir, 'exercises')).mode & 0o777).toBe(0o700);
  });

  it('replaces the drawings of a previous import whole, leaving no work folder', async () => {
    fs.mkdirSync(path.join(dataDir, 'exercises'));
    fs.writeFileSync(path.join(dataDir, 'exercises', 'gone-start.svg'), '<svg></svg>');
    // A work folder a run cut short left behind.
    fs.mkdirSync(path.join(dataDir, 'exercises.new'));
    fs.writeFileSync(path.join(dataDir, 'exercises.new', 'half.svg.tmp'), '<sv');
    await run();
    expect(writtenFiles()).toHaveLength(4);
    expect(fs.readdirSync(dataDir).sort()).toEqual(['exercises']);
  });

  it('puts back the drawings a run cut short left in the old folder, even when refused', async () => {
    // Cut between the two renames: `exercises.old/` holds the only copy of the drawings.
    fs.mkdirSync(path.join(dataDir, 'exercises.old'));
    fs.writeFileSync(path.join(dataDir, 'exercises.old', 'bench-press-start.svg'), '<svg></svg>');
    const lock = fixtureLock();
    lock.files['dist/exercises.json'] = '0'.repeat(64);
    await refusal(run({ lock }));
    expect(fs.readdirSync(dataDir).sort()).toEqual(['exercises']);
    expect(writtenFiles()).toEqual(['bench-press-start.svg']);
  });

  it('keeps the previous drawings when the next import is refused', async () => {
    await run();
    const lock = fixtureLock();
    lock.files['dist/svg/0001-tension.svg'] = '0'.repeat(64);
    await refusal(run({ lock }));
    expect(writtenFiles()).toHaveLength(4);
    expect(fs.readdirSync(dataDir).sort()).toEqual(['exercises']);
  });

  it('refuses a link put in the place of the folder of the drawings, nothing written', async () => {
    const elsewhere = path.join(dataDir, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(dataDir, 'exercises'));
    expect(await refusal(run())).toBe(
      "Everkinetic : le dossier des dessins (exercises) n'est pas un vrai dossier : rien n'est importé.",
    );
    expect(fs.readdirSync(elsewhere)).toEqual([]);
    expect(db.exercises.count()).toBe(0);
  });

  it('gives the same ids when run again, the entries replaced', async () => {
    await run();
    await run();
    expect(db.exercises.count()).toBe(3);
    expect(writtenFiles()).toHaveLength(4);
    expect(fs.readdirSync(path.join(dataDir, 'exercises')).some((f) => f.endsWith('.tmp'))).toBe(
      false,
    );
  });

  it('refuses a drawing whose sum is wrong, nothing written', async () => {
    const lock = fixtureLock();
    lock.files['dist/svg/0002-tension.svg'] = '0'.repeat(64);
    expect(await refusal(run({ lock }))).toBe(
      "Everkinetic : somme de contrôle fausse pour dist/svg/0002-tension.svg : rien n'est importé.",
    );
    expect(db.exercises.count()).toBe(0);
    expect(writtenFiles()).toEqual([]);
  });

  it('refuses a catalog whose sum is wrong, before any drawing is fetched', async () => {
    const tampered = Buffer.from(fixture('dist/exercises.json').toString().replace('Lie', 'Sit'));
    const { fetchFile, asked } = fixtureFetcher({ 'dist/exercises.json': tampered });
    expect(await refusal(run({ fetchFile }))).toBe(
      "Everkinetic : somme de contrôle fausse pour dist/exercises.json : rien n'est importé.",
    );
    expect(asked).toEqual(['dist/exercises.json']);
    expect(db.exercises.count()).toBe(0);
  });

  it('refuses a file the lock has no sum for', async () => {
    const lock = fixtureLock();
    delete lock.files['dist/svg/0001-tension.svg'];
    expect(await refusal(run({ lock }))).toBe(
      "Everkinetic : dist/svg/0001-tension.svg n'a pas de somme de contrôle épinglée.",
    );
    expect(writtenFiles()).toEqual([]);
  });

  it('refuses a drawing that is not a plain SVG, even with its right sum', async () => {
    const script = Buffer.from('<svg><script>alert(1)</script></svg>');
    const lock = fixtureLock();
    lock.files['dist/svg/0001-tension.svg'] = sha256(script);
    const { fetchFile } = fixtureFetcher({ 'dist/svg/0001-tension.svg': script });
    expect(await refusal(run({ lock, fetchFile }))).toBe(
      "Everkinetic : dist/svg/0001-tension.svg n'est pas un dessin SVG simple.",
    );
    expect(writtenFiles()).toEqual([]);
  });

  it('refuses a drawing larger than its limit, whatever the fetcher let through', async () => {
    const huge = Buffer.from(`<svg>${' '.repeat(300 * 1024)}</svg>`);
    const lock = fixtureLock();
    lock.files['dist/svg/0001-tension.svg'] = sha256(huge);
    const { fetchFile } = fixtureFetcher({ 'dist/svg/0001-tension.svg': huge });
    expect(await refusal(run({ lock, fetchFile }))).toBe(
      'Everkinetic : dist/svg/0001-tension.svg dépasse la taille permise.',
    );
  });

  it('refuses a catalog that does not read as JSON', async () => {
    const broken = Buffer.from('[{');
    const lock = fixtureLock();
    lock.files['dist/exercises.json'] = sha256(broken);
    const { fetchFile } = fixtureFetcher({ 'dist/exercises.json': broken });
    expect(await refusal(run({ lock, fetchFile }))).toBe(
      "Everkinetic : le fichier des exercices n'a pas la forme attendue.",
    );
  });

  describe('with the stretches of free-exercise-db', () => {
    const stretchTranslations: StretchTranslations = {
      license: 'Unlicense',
      muscles: { 'lower back': 'bas du dos (lombaires)' },
      equipment: { 'body only': 'poids du corps' },
      exercises: {
        Cat_Stretch: { name: 'Étirement du chat', steps: ['Mets-toi à quatre pattes.'] },
      },
    };

    /** A fetcher of the fake free-exercise-db; `replace` swaps the content of some files. */
    function stretchFetcher(replace: Record<string, Buffer> = {}) {
      const asked: string[] = [];
      const fetchFile: FetchFile = (file) => {
        asked.push(file);
        return Promise.resolve(replace[file] ?? fakeFreeExerciseDbFile(file));
      };
      return { fetchFile, asked };
    }

    function runBoth(
      overrides: {
        lock?: EverkineticLock;
        fetchFile?: FetchFile;
        stretchLock?: EverkineticLock;
        stretchFetch?: FetchFile;
      } = {},
    ) {
      return importCatalog({
        db,
        dataDir,
        lock: overrides.lock ?? fixtureLock(),
        translations,
        fetchFile: overrides.fetchFile ?? fixtureFetcher().fetchFile,
        stretches: {
          lock: overrides.stretchLock ?? fakeFreeExerciseDbLock(),
          translations: stretchTranslations,
          fetchFile: overrides.stretchFetch ?? stretchFetcher().fetchFile,
        },
      });
    }

    /** A photo of the fake catalog with its right sum in the lock, in the place of `file`. */
    function swapPhoto(file: string, data: Buffer) {
      const stretchLock = fakeFreeExerciseDbLock();
      stretchLock.files[file] = sha256(data);
      return { stretchLock, stretchFetch: stretchFetcher({ [file]: data }).fetchFile };
    }

    it('imports the stretches beside Everkinetic, their photos next to the drawings', async () => {
      expect(await runBoth()).toEqual({ exercises: 5, translated: 3, drawings: 4, photos: 4 });
      expect(db.exercises.count()).toBe(5);
      const cat = db.exercises.get(exerciseIdFor('fedb-cat-stretch'));
      expect(cat?.name).toBe('Étirement du chat');
      expect(cat?.source).toBe('free-exercise-db');
      expect(writtenFiles()).toEqual([
        'barbell-squat-end.svg',
        'barbell-squat-start.svg',
        'bench-press-end.svg',
        'bench-press-start.svg',
        'fedb-cat-stretch-end.jpg',
        'fedb-cat-stretch-start.jpg',
        'fedb-overhead-lat-end.jpg',
        'fedb-overhead-lat-start.jpg',
      ]);
    });

    it('writes each photo without its metadata, the start from 0 and the end from 1', async () => {
      await runBoth();
      const read = (name: string) => fs.readFileSync(path.join(dataDir, 'exercises', name));
      const start = read('fedb-cat-stretch-start.jpg');
      expect(start.includes(Buffer.from(FAKE_GPS, 'latin1'))).toBe(false);
      expect(start.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
      // Each fake photo has its own width (850 + its rank): 0 is the start, 1 the end.
      const width = (data: Buffer) =>
        data.readUInt16BE(data.indexOf(Buffer.from([0xff, 0xc0])) + 7);
      expect(width(start)).toBe(850);
      expect(width(read('fedb-cat-stretch-end.jpg'))).toBe(851);
    });

    it('refuses a photo that is not a JPEG, even with its right sum, nothing written', async () => {
      const file = 'exercises/Cat_Stretch/1.jpg';
      const notJpeg = Buffer.from('<svg></svg>');
      expect(await refusal(runBoth(swapPhoto(file, notJpeg)))).toBe(
        "free-exercise-db : exercises/Cat_Stretch/1.jpg n'est pas une photo JPEG valide.",
      );
      expect(db.exercises.count()).toBe(0);
      expect(writtenFiles()).toEqual([]);
    });

    it('refuses a photo too large, by its weight or by its sides', async () => {
      const file = 'exercises/Overhead_Lat/0.jpg';
      expect(await refusal(runBoth(swapPhoto(file, jpegOfSize(600 * 1024))))).toBe(
        'free-exercise-db : exercises/Overhead_Lat/0.jpg dépasse la taille permise.',
      );
      expect(await refusal(runBoth(swapPhoto(file, buildJpeg({ width: 4000, height: 10 }))))).toBe(
        'free-exercise-db : exercises/Overhead_Lat/0.jpg dépasse la taille permise.',
      );
      expect(writtenFiles()).toEqual([]);
    });

    it('refuses a photo whose sum is wrong, nothing written', async () => {
      const stretchLock = fakeFreeExerciseDbLock();
      stretchLock.files['exercises/Overhead_Lat/1.jpg'] = '0'.repeat(64);
      expect(await refusal(runBoth({ stretchLock }))).toBe(
        "free-exercise-db : somme de contrôle fausse pour exercises/Overhead_Lat/1.jpg : rien n'est importé.",
      );
      expect(db.exercises.count()).toBe(0);
      expect(writtenFiles()).toEqual([]);
    });

    it('refuses a catalog of free-exercise-db that does not read as JSON', async () => {
      const broken = Buffer.from('[{');
      const stretchLock = fakeFreeExerciseDbLock();
      stretchLock.files['dist/exercises.json'] = sha256(broken);
      const stretchFetch = stretchFetcher({ 'dist/exercises.json': broken }).fetchFile;
      expect(await refusal(runBoth({ stretchLock, stretchFetch }))).toBe(
        "free-exercise-db : le fichier des exercices n'a pas la forme attendue.",
      );
    });

    it('refuses a slug both sources give, nothing written', async () => {
      const entries = JSON.parse(fixture('dist/exercises.json').toString('utf8')) as {
        name: string;
      }[];
      const first = entries[0];
      if (first !== undefined) first.name = 'fedb-cat-stretch';
      const clash = Buffer.from(JSON.stringify(entries));
      const lock = fixtureLock();
      lock.files['dist/exercises.json'] = sha256(clash);
      const { fetchFile } = fixtureFetcher({ 'dist/exercises.json': clash });
      expect(await refusal(runBoth({ lock, fetchFile }))).toBe(
        "Catalogue : l'exercice fedb-cat-stretch vient de deux sources : rien n'est importé.",
      );
      expect(db.exercises.count()).toBe(0);
      expect(writtenFiles()).toEqual([]);
    });
  });
});
