import type { MealWeek } from '@murphy/shared';

import { cuisineCount } from '../../src/meals/tonight';
import { recipeSlot } from '../mealsFixtures';
import { recipe } from '../recipesFixtures';

const TODAY = '2026-12-29';
const CURRY = recipe(1, { title: 'Curry de poulet' });

function week(...slots: MealWeek['slots']): MealWeek {
  return { start: '2026-12-28', slots };
}

describe('compteur de l’entrée « Cuisine » (#600)', () => {
  it('dit le repas de ce soir quand il y en a un, en lisant la semaine d’aujourd’hui', async () => {
    const readWeek = jest.fn(() => Promise.resolve(week(recipeSlot(1, TODAY, 'dinner', CURRY))));

    await expect(cuisineCount(() => Promise.resolve(12), readWeek, TODAY)).resolves.toBe(
      'ce soir : Curry de poulet',
    );
    expect(readWeek).toHaveBeenCalledWith(TODAY);
  });

  it('sans repas ce soir, garde le nombre de recettes', async () => {
    await expect(
      cuisineCount(
        () => Promise.resolve(12),
        () => Promise.resolve(week(recipeSlot(1, TODAY, 'lunch', CURRY))),
        TODAY,
      ),
    ).resolves.toBe('12 recettes');
  });

  it('une semaine illisible laisse le nombre de recettes', async () => {
    await expect(
      cuisineCount(
        () => Promise.resolve(1),
        () => Promise.reject(new Error('hors connexion')),
        TODAY,
      ),
    ).resolves.toBe('1 recette');
  });

  it('un nombre illisible n’empêche pas de dire le repas de ce soir', async () => {
    await expect(
      cuisineCount(
        () => Promise.reject(new Error('hors connexion')),
        () => Promise.resolve(week(recipeSlot(1, TODAY, 'dinner', CURRY))),
        TODAY,
      ),
    ).resolves.toBe('ce soir : Curry de poulet');
  });

  it('échoue quand rien n’a pu être lu', async () => {
    await expect(
      cuisineCount(
        () => Promise.reject(new Error('hors connexion')),
        () => Promise.resolve(week()),
        TODAY,
      ),
    ).rejects.toThrow('hors connexion');
  });
});
