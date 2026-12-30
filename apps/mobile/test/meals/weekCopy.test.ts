import type { MealWeek } from '@murphy/shared';
import { File, Paths } from 'expo-file-system';

import { createMealWeekCopy, type MealWeekCopyStore } from '../../src/meals/weekCopy';
import { recipeSlot, textSlot } from '../mealsFixtures';
import { recipe } from '../recipesFixtures';

/** Tuesday 29 December 2026, 18:02 UTC: when the copy is kept. */
const SAVED = new Date('2026-12-29T18:02:00.000Z');

const SERVER = 'http://murphy.test:3000';

const WEEK: MealWeek = {
  start: '2026-12-28',
  slots: [
    textSlot(1, '2026-12-29', 'lunch', 'Cantine'),
    recipeSlot(2, '2026-12-29', 'dinner', recipe(1), 2, 2),
  ],
};

function testFile(): File {
  return new File(Paths.document, 'test-meals-week.json');
}

function tempFile(): File {
  return new File(`${testFile().uri}.tmp`);
}

function copyAt(date: Date = SAVED, server: string | null = SERVER): MealWeekCopyStore {
  return createMealWeekCopy({ file: testFile, server: () => server, now: () => date });
}

beforeEach(() => {
  for (const file of [testFile(), tempFile()]) if (file.exists) file.delete();
});

describe('copie de la semaine des repas (#600)', () => {
  it('sans fichier, il n’y a pas de copie', async () => {
    expect(await copyAt().read()).toBeNull();
  });

  it('garde la semaine avec l’heure de la copie, et la relit', async () => {
    const copy = copyAt();

    await copy.keepWeek(copy.startRead(), WEEK);

    expect(await copy.read()).toEqual({ savedAt: SAVED.toISOString(), week: WEEK });
    expect(JSON.parse(await testFile().text())).toEqual({
      version: 1,
      server: SERVER,
      savedAt: SAVED.toISOString(),
      week: WEEK,
    });
  });

  it('ne lit pas la copie d’un autre serveur, ni sans réglages', async () => {
    const copy = copyAt();
    await copy.keepWeek(copy.startRead(), WEEK);

    expect(await copyAt(SAVED, 'http://autre.test:3000').read()).toBeNull();
    expect(await copyAt(SAVED, null).read()).toBeNull();
  });

  it('n’écrit rien sans réglages', async () => {
    const copy = copyAt(SAVED, null);

    await copy.keepWeek(copy.startRead(), WEEK);

    expect(testFile().exists).toBe(false);
  });

  it('ne lit pas un fichier abîmé ou d’une autre version', async () => {
    await testFile().write('{ pas du json');
    expect(await copyAt().read()).toBeNull();

    await testFile().write(
      JSON.stringify({ version: 2, server: SERVER, savedAt: SAVED.toISOString(), week: WEEK }),
    );
    expect(await copyAt().read()).toBeNull();
  });

  it('lit le fichier temporaire quand la copie manque (appli tuée pendant le déplacement)', async () => {
    await tempFile().write(
      JSON.stringify({ version: 1, server: SERVER, savedAt: SAVED.toISOString(), week: WEEK }),
    );

    expect(await copyAt().read()).toEqual({ savedAt: SAVED.toISOString(), week: WEEK });
  });

  it('une lecture commencée plus tôt ne remplace pas une copie plus récente', async () => {
    const copy = copyAt();
    const slow = copy.startRead();
    const fast = copy.startRead();
    const newer: MealWeek = { start: WEEK.start, slots: [] };

    await copy.keepWeek(fast, newer);
    await copy.keepWeek(slow, WEEK);

    expect((await copy.read())?.week).toEqual(newer);
  });
});
