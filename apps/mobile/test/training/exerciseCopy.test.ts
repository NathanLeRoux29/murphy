import type { TrainingExercise } from '@murphy/shared';
import { Directory, File, Paths } from 'expo-file-system';

import { ApiError } from '../../src/api/errors';
import {
  createExerciseCopy,
  exerciseIdsOf,
  type ExerciseCopyStore,
} from '../../src/training/exerciseCopy';
import { catStretch, drawing, EXERCISE_ID, squat } from '../exerciseFixtures';
import { activeProgram, noProgram, SQUAT_ID } from '../trainingFixtures';

const SERVER = 'http://murphy.test:3000';
const OTHER_ID = '7b2e4d3f-5c6e-4f70-9bac-1d2e3f4a5b6c';
const STRETCH_ID = '8c3f5e40-6d7f-4081-acbd-2e3f4a5b6c7d';
const JPEG = [
  new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]),
  new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 2]),
];

function folder(): Directory {
  return new Directory(Paths.document, 'test-exercises');
}

/** The catalog of the fake server: a squat with its drawings, a stretch with its photos. */
function fakeClient(entries: Record<string, TrainingExercise>) {
  return {
    getExercise: jest.fn((id: string) => {
      const entry = entries[id];
      return entry === undefined
        ? Promise.reject(new ApiError({ kind: 'offline' }))
        : Promise.resolve(entry);
    }),
    getDrawing: jest.fn((_id: string, position: 0 | 1) =>
      Promise.resolve(drawing(100 + position * 50)),
    ),
    getPhoto: jest.fn((_id: string, position: 0 | 1) =>
      Promise.resolve(JPEG[position] ?? new Uint8Array()),
    ),
  };
}

const CATALOG = {
  [EXERCISE_ID]: squat(),
  [STRETCH_ID]: catStretch({ id: STRETCH_ID }),
  [OTHER_ID]: squat({
    id: OTHER_ID,
    slug: 'lunge',
    name: 'Fente',
    images: null,
    source: 'murphy',
    license: null,
  }),
};

function copyWith(
  client = fakeClient(CATALOG),
  server: string | null = SERVER,
): { copy: ExerciseCopyStore; client: ReturnType<typeof fakeClient> } {
  return { copy: createExerciseCopy({ directory: folder, server: () => server, client }), client };
}

function names(): string[] {
  return folder().exists
    ? folder()
        .list()
        .map((entry) => entry.name)
        .sort()
    : [];
}

beforeEach(() => {
  if (folder().exists) folder().delete();
});

describe('copie des fiches et des dessins de la semaine (#463 B)', () => {
  it('garde la fiche et ses deux dessins SVG, et les relit', async () => {
    const { copy } = copyWith();

    await copy.keepWeek([EXERCISE_ID]);

    expect(await copy.read(EXERCISE_ID)).toEqual({
      exercise: squat(),
      drawings: [drawing(100), drawing(150)],
      photos: null,
    });
  });

  it('garde les deux photos JPEG dans des fichiers', async () => {
    const { copy } = copyWith();

    await copy.keepWeek([STRETCH_ID]);

    const kept = await copy.read(STRETCH_ID);
    expect(kept?.drawings).toBeNull();
    expect(kept?.photos).toHaveLength(2);
    const [start, end] = kept?.photos ?? [];
    expect(await new File(start ?? '').bytes()).toEqual(JPEG[0]);
    expect(await new File(end ?? '').bytes()).toEqual(JPEG[1]);
  });

  it('une entrée sans dessin est gardée sans dessin', async () => {
    const { copy } = copyWith();

    await copy.keepWeek([OTHER_ID]);

    expect(await copy.read(OTHER_ID)).toMatchObject({ drawings: null, photos: null });
  });

  it('un dessin qui manque laisse la fiche gardée, et il est redemandé la fois suivante', async () => {
    const client = fakeClient(CATALOG);
    client.getDrawing.mockRejectedValueOnce(new ApiError({ kind: 'invalid-response' }));
    const { copy } = copyWith(client);

    await copy.keepWeek([EXERCISE_ID]);
    expect(await copy.read(EXERCISE_ID)).toEqual({
      exercise: squat(),
      drawings: null,
      photos: null,
    });

    await copy.keepWeek([EXERCISE_ID]);
    expect(await copy.read(EXERCISE_ID)).toMatchObject({ drawings: [drawing(100), drawing(150)] });
  });

  it('une entrée déjà gardée entière n’est pas redemandée', async () => {
    const { copy, client } = copyWith();
    await copy.keepWeek([EXERCISE_ID, STRETCH_ID]);

    await copy.keepWeek([EXERCISE_ID, STRETCH_ID]);

    expect(client.getExercise).toHaveBeenCalledTimes(2);
  });

  it('retire les fichiers des exercices qui ne sont plus dans la semaine, et seulement eux', async () => {
    const { copy } = copyWith();
    await copy.keepWeek([EXERCISE_ID, STRETCH_ID]);
    await new File(folder(), 'autre-chose.txt').write('à garder');

    await copy.keepWeek([EXERCISE_ID]);

    expect(names()).toEqual([`${EXERCISE_ID}.json`, 'autre-chose.txt'].sort());
    expect(await copy.read(STRETCH_ID)).toBeNull();
  });

  it('une semaine sans exercice du catalogue ne garde plus rien', async () => {
    const { copy } = copyWith();
    await copy.keepWeek([EXERCISE_ID]);

    await copy.keepWeek([]);

    expect(names()).toEqual([]);
  });

  it('demandée pendant une copie, la semaine suivante est gardée après elle, la dernière gagnant', async () => {
    const { copy } = copyWith();

    const first = copy.keepWeek([EXERCISE_ID]);
    void copy.keepWeek([OTHER_ID]);
    await copy.keepWeek([STRETCH_ID]);
    await first;

    expect(names()).toEqual([`${STRETCH_ID}-0.jpg`, `${STRETCH_ID}-1.jpg`, `${STRETCH_ID}.json`]);
  });

  it('une fiche qui ne se lit pas n’empêche pas les autres', async () => {
    const { copy } = copyWith(fakeClient({ [EXERCISE_ID]: squat() }));

    await copy.keepWeek([OTHER_ID, EXERCISE_ID]);

    expect(await copy.read(OTHER_ID)).toBeNull();
    expect(await copy.read(EXERCISE_ID)).not.toBeNull();
  });
});

describe('copie des fiches liée au serveur', () => {
  it('une copie d’un autre serveur se lit comme « pas de copie », puis est remplacée', async () => {
    await copyWith().copy.keepWeek([EXERCISE_ID]);
    const { copy, client } = copyWith(fakeClient(CATALOG), 'http://autre.test');

    expect(await copy.read(EXERCISE_ID)).toBeNull();
    await copy.keepWeek([EXERCISE_ID]);
    expect(client.getExercise).toHaveBeenCalledTimes(1);
    expect(await copy.read(EXERCISE_ID)).not.toBeNull();
  });

  it('sans Réglages, rien n’est gardé ni lu', async () => {
    const { copy, client } = copyWith(fakeClient(CATALOG), null);

    await copy.keepWeek([EXERCISE_ID]);

    expect(client.getExercise).not.toHaveBeenCalled();
    expect(await copy.read(EXERCISE_ID)).toBeNull();
  });
});

describe('ce que la copie relit est contrôlé', () => {
  it('un dessin gardé qui ne serait plus sûr est écarté, la fiche reste', async () => {
    const { copy } = copyWith();
    await copy.keepWeek([EXERCISE_ID]);
    const file = new File(folder(), `${EXERCISE_ID}.json`);
    const content = JSON.parse(await file.text()) as { drawings: string[] };
    content.drawings = ['<svg><script>alert(1)</script></svg>', drawing(150)];
    await file.write(JSON.stringify(content));

    expect(await copy.read(EXERCISE_ID)).toEqual({
      exercise: squat(),
      drawings: null,
      photos: null,
    });
  });

  it.each([
    ['du texte qui n’est pas du JSON', 'pas du json {'],
    [
      'une fiche que le schéma refuse',
      JSON.stringify({ version: 1, server: SERVER, exercise: {} }),
    ],
  ])('un fichier abîmé (%s) équivaut à aucune copie', async (_name, content) => {
    folder().create({ idempotent: true, intermediates: true });
    await new File(folder(), `${EXERCISE_ID}.json`).write(content);

    expect(await copyWith().copy.read(EXERCISE_ID)).toBeNull();
  });

  it('un identifiant qui n’en est pas un n’est jamais lu ni gardé', async () => {
    const { copy, client } = copyWith();

    await copy.keepWeek(['../reglages']);

    expect(client.getExercise).not.toHaveBeenCalled();
    expect(await copy.read('../reglages')).toBeNull();
  });
});

describe('les exercices de la semaine', () => {
  it('donne chaque exercice du catalogue de la semaine une seule fois', () => {
    expect(exerciseIdsOf(activeProgram)).toEqual([SQUAT_ID]);
    expect(exerciseIdsOf(noProgram)).toEqual([]);
  });
});
