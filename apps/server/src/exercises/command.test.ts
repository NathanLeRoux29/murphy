import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../db/client';
import { MIGRATIONS_FOLDER } from '../migrations';
import { fakeEverkineticFile, fakeEverkineticLock } from '../../test/fakeEverkinetic.js';
import { fakeFreeExerciseDbFile, fakeFreeExerciseDbLock } from '../../test/fakeFreeExerciseDb.js';
import { runExerciseImport } from './command';
import type { FetchFile } from './download';
import { exerciseIdFor } from './everkinetic';

const fetchFile: FetchFile = (file) => Promise.resolve(fakeEverkineticFile(file));
const fetchStretchFile: FetchFile = (file) => Promise.resolve(fakeFreeExerciseDbFile(file));

const translations = {
  license: 'CC BY-SA 4.0',
  muscles: {},
  equipment: {},
  exercises: {
    'bench-press': { name: 'Développé couché à la barre', steps: ['Allonge-toi.'], mistakes: [] },
  },
};

const stretchTranslations = {
  license: 'Unlicense',
  muscles: {},
  equipment: {},
  exercises: { Cat_Stretch: { name: 'Étirement du chat', steps: ['Mets-toi à quatre pattes.'] } },
};

describe('exercises:import', () => {
  let root: string;
  let lockFile: string;
  let translationsFile: string;
  let stretchLockFile: string;
  let stretchTranslationsFile: string;
  let lines: string[];
  const print = (line: string) => {
    lines.push(line);
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-import-'));
    lockFile = path.join(root, 'everkinetic.lock.json');
    translationsFile = path.join(root, 'exercises.fr.json');
    fs.writeFileSync(lockFile, JSON.stringify(fakeEverkineticLock()));
    fs.writeFileSync(translationsFile, JSON.stringify(translations));
    stretchLockFile = path.join(root, 'free-exercise-db.lock.json');
    stretchTranslationsFile = path.join(root, 'free-exercise-db.fr.json');
    fs.writeFileSync(stretchLockFile, JSON.stringify(fakeFreeExerciseDbLock()));
    fs.writeFileSync(stretchTranslationsFile, JSON.stringify(stretchTranslations));
    lines = [];
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function run(env: NodeJS.ProcessEnv) {
    return runExerciseImport(env, print, {
      fetchFile,
      lockFile,
      translationsFile,
      fetchStretchFile,
      stretchLockFile,
      stretchTranslationsFile,
    });
  }

  it('imports into the base of DB_PATH, the drawings and photos next to it, and says so', async () => {
    const dbPath = path.join(root, 'data', 'murphy.sqlite');
    expect(await run({ DB_PATH: dbPath })).toBe(0);
    expect(lines).toEqual([
      'Catalogue importé : 5 exercices (2 en français), 4 dessins et 4 photos dans le dossier des données.',
    ]);
    expect(fs.existsSync(path.join(root, 'data', 'exercises', 'bench-press-start.svg'))).toBe(true);
    const photo = path.join(root, 'data', 'exercises', 'fedb-cat-stretch-start.jpg');
    expect(fs.existsSync(photo)).toBe(true);
    const db = createDb(dbPath, { migrationsFolder: MIGRATIONS_FOLDER });
    try {
      expect(db.exercises.get(exerciseIdFor('bench-press'))?.name).toBe(
        'Développé couché à la barre',
      );
      expect(db.exercises.get(exerciseIdFor('fedb-cat-stretch'))?.name).toBe('Étirement du chat');
    } finally {
      db.close();
    }
  });

  it('prints the refusal of the import, and fails', async () => {
    const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8')) as { files: Record<string, string> };
    lock.files['dist/exercises.json'] = 'f'.repeat(64);
    fs.writeFileSync(lockFile, JSON.stringify(lock));
    expect(await run({ DB_PATH: path.join(root, 'murphy.sqlite') })).toBe(1);
    expect(lines).toEqual([
      "Everkinetic : somme de contrôle fausse pour dist/exercises.json : rien n'est importé.",
    ]);
  });

  it('refuses a French file or a lock of free-exercise-db that does not read', async () => {
    fs.writeFileSync(stretchTranslationsFile, '{"license": "CC BY-SA 4.0"}');
    expect(await run({ DB_PATH: path.join(root, 'murphy.sqlite') })).toBe(1);
    fs.writeFileSync(stretchLockFile, '{}');
    expect(await run({ DB_PATH: path.join(root, 'murphy.sqlite') })).toBe(1);
    expect(lines).toEqual([
      "Le fichier data/free-exercise-db.fr.json est invalide : rien n'est importé.",
      "Le fichier data/free-exercise-db.lock.json est invalide : rien n'est importé.",
    ]);
  });

  it('refuses a French file or a lock that does not read', async () => {
    fs.writeFileSync(translationsFile, '{"license": "MIT"}');
    expect(await run({ DB_PATH: path.join(root, 'murphy.sqlite') })).toBe(1);
    fs.writeFileSync(lockFile, 'not json');
    expect(await run({ DB_PATH: path.join(root, 'murphy.sqlite') })).toBe(1);
    expect(lines).toEqual([
      "Le fichier data/exercises.fr.json est invalide : rien n'est importé.",
      "Le fichier data/everkinetic.lock.json est invalide : rien n'est importé.",
    ]);
  });

  it.skipIf(process.getuid?.() === 0)(
    'points at the rights of the folder of DB_PATH when a file cannot be written',
    async () => {
      const data = path.join(root, 'data');
      // A work folder left behind that the command cannot clear: a folder in it is read-only.
      const locked = path.join(data, 'exercises.new', 'locked');
      fs.mkdirSync(locked, { recursive: true });
      fs.writeFileSync(path.join(locked, 'x.svg'), '');
      fs.chmodSync(locked, 0o500);
      try {
        expect(await run({ DB_PATH: path.join(data, 'murphy.sqlite') })).toBe(1);
      } finally {
        fs.chmodSync(locked, 0o700);
      }
      expect(lines).toEqual([
        "Accès refusé à un fichier : vérifie les droits sur le dossier de DB_PATH ; rien n'est importé.",
      ]);
    },
  );

  it('says so when the base cannot be opened', async () => {
    const file = path.join(root, 'a-file');
    fs.writeFileSync(file, '');
    expect(await run({ DB_PATH: path.join(file, 'murphy.sqlite') })).toBe(1);
    expect(lines).toEqual(['La base ne peut pas être ouverte : vérifie DB_PATH.']);
  });
});
