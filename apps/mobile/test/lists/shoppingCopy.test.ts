import { File, Paths } from 'expo-file-system';

import { createShoppingListCopy } from '../../src/lists/shoppingCopy';
import { item, list } from '../listsFixtures';

/** Wednesday 30 December 2026, 05:02 UTC: when the copy is kept. */
const SAVED = new Date('2026-12-30T05:02:00.000Z');

const SERVER = 'http://murphy.test:3000';

const COURSES = list(1, 'Courses');
const DETAIL = {
  list: COURSES,
  items: [
    { ...item(10, COURSES.id, '3 oignons'), aisle: 'produce' as const },
    item(11, COURSES.id, 'Piles AA', true, '2026-12-29T10:00:00.000Z'),
  ],
};

function testFile(): File {
  return new File(Paths.document, 'test-shopping-list.json');
}

function copyAt(server: string | null = SERVER) {
  return createShoppingListCopy({ file: testFile, server: () => server, now: () => SAVED });
}

beforeEach(() => {
  for (const file of [testFile(), new File(`${testFile().uri}.tmp`)]) {
    if (file.exists) file.delete();
  }
});

describe('copie de la liste « Courses » (#601)', () => {
  it('sans fichier, il n’y a pas de copie', async () => {
    expect(await copyAt().read()).toBeNull();
  });

  it('garde la liste et ses éléments avec l’heure de la copie, et les relit', async () => {
    const copy = copyAt();

    await copy.keep(copy.startRead(), DETAIL);

    expect(await copyAt().read()).toEqual({ savedAt: SAVED.toISOString(), value: DETAIL });
  });

  it('ne lit pas la copie d’un autre serveur', async () => {
    const copy = copyAt();
    await copy.keep(copy.startRead(), DETAIL);

    expect(await copyAt('http://autre.test:3000').read()).toBeNull();
  });

  it('ne lit pas un fichier abîmé', async () => {
    await testFile().write(
      JSON.stringify({ version: 1, server: SERVER, savedAt: 'hier', list: {} }),
    );

    expect(await copyAt().read()).toBeNull();
  });

  it('une lecture commencée plus tôt ne remplace pas une copie plus récente', async () => {
    const copy = copyAt();
    const early = copy.startRead();
    const late = copy.startRead();
    await copy.keep(late, DETAIL);

    await copy.keep(early, { ...DETAIL, items: [] });

    expect((await copy.read())?.value).toEqual(DETAIL);
  });
});
