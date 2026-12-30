import { NO_RECIPE_CHIPS, recipeFiltersOf } from '../../src/components/recipeSearch';

describe('recipeFiltersOf (#586, #600)', () => {
  it('ne garde que la recherche non vide et les filtres allumés', () => {
    expect(recipeFiltersOf('   ', NO_RECIPE_CHIPS)).toEqual({});
    expect(
      recipeFiltersOf(' curry ', {
        favorites: true,
        again: true,
        quick: true,
        category: 'dessert',
      }),
    ).toEqual({
      query: 'curry',
      favorites: true,
      again: true,
      maxMinutes: 30,
      category: 'dessert',
    });
  });
});
