import { parseIngredientLine, type Recipe } from '@murphy/shared';

import {
  EMPTY_RECIPE_FORM,
  formIngredients,
  formSteps,
  ingredientLine,
  ingredientQuantityLabel,
  minutesLabel,
  parsedIngredientLabel,
  readRecipeForm,
  recipeCountLabel,
  recipeFormOf,
  type RecipeForm,
  recipeSourceLabel,
  recipeTimesLabel,
  recipeTotalMinutes,
  servingsLabel,
  stepDurationLabel,
} from '../../src/format/recipes';

describe('compteur de la Cuisine dans le menu des outils', () => {
  it.each([
    [0, 'aucune recette'],
    [1, '1 recette'],
    [12, '12 recettes'],
  ])('%i → « %s »', (count, label) => {
    expect(recipeCountLabel(count)).toBe(label);
  });
});

describe('durées en minutes', () => {
  it.each([
    [0, '0 min'],
    [15, '15 min'],
    [60, '1 h'],
    [80, '1 h 20'],
    [125, '2 h 05'],
  ])('%i → « %s »', (minutes, label) => {
    expect(minutesLabel(minutes)).toBe(label);
  });

  it('additionne la préparation et la cuisson, sans rien quand aucune n’est connue', () => {
    expect(recipeTotalMinutes({ prepMinutes: 15, cookMinutes: 20 })).toBe(35);
    expect(recipeTotalMinutes({ prepMinutes: null, cookMinutes: 20 })).toBe(20);
    expect(recipeTotalMinutes({ prepMinutes: 10, cookMinutes: null })).toBe(10);
    expect(recipeTotalMinutes({ prepMinutes: null, cookMinutes: null })).toBeNull();
  });

  it('écrit les temps de la recette comme la maquette', () => {
    expect(recipeTimesLabel(15, 20)).toBe('15 min + 20 min de cuisson');
    expect(recipeTimesLabel(15, null)).toBe('15 min de préparation');
    expect(recipeTimesLabel(null, 80)).toBe('1 h 20 de cuisson');
    expect(recipeTimesLabel(15, 0)).toBe('15 min de préparation');
    expect(recipeTimesLabel(null, null)).toBeNull();
  });

  it.each([
    [45, '45 s'],
    [300, '5 min'],
    [90, '1 min 30'],
    [3600, '1 h'],
    [5400, '1 h 30'],
  ])('durée d’une étape : %i s → « %s »', (seconds, label) => {
    expect(stepDurationLabel(seconds)).toBe(label);
  });
});

describe('parts et quantités', () => {
  it('accorde les parts', () => {
    expect(servingsLabel(1)).toBe('1 part');
    expect(servingsLabel(4)).toBe('4 parts');
  });

  it('écrit la quantité avec son unité, en français', () => {
    expect(ingredientQuantityLabel(300, 'g')).toBe('300 g');
    expect(ingredientQuantityLabel(0.5, 'c. à s.')).toBe('½ c. à s.');
    expect(ingredientQuantityLabel(1.5, null)).toBe('1,5');
    expect(ingredientQuantityLabel(null, null)).toBe('');
    expect(ingredientQuantityLabel(null, 'pincée')).toBe('pincée');
  });

  it('réécrit un ingrédient en une ligne du formulaire, que la lecture comprend de nouveau', () => {
    expect(ingredientLine({ quantity: 250, unit: 'g', name: 'farine', detail: null })).toBe(
      '250 g farine',
    );
    expect(ingredientLine({ quantity: 0.5, unit: 'c. à s.', name: 'curry', detail: null })).toBe(
      '½ c. à s. curry',
    );
    expect(
      ingredientLine({ quantity: null, unit: null, name: 'sel, poivre', detail: 'selon ton goût' }),
    ).toBe('sel, poivre, selon ton goût');
  });

  it('montre comment une ligne a été comprise', () => {
    expect(parsedIngredientLabel({ quantity: 250, unit: 'g', name: 'farine', detail: null })).toBe(
      '250 · g · farine',
    );
    expect(parsedIngredientLabel({ quantity: 4, unit: null, name: 'œufs', detail: null })).toBe(
      '4 · œufs',
    );
    expect(parsedIngredientLabel({ quantity: 2, unit: null, name: 'tomates', detail: 'à 3' })).toBe(
      '2 · tomates · à 3',
    );
    expect(
      parsedIngredientLabel({ quantity: null, unit: null, name: 'sel, poivre', detail: null }),
    ).toBe('sel, poivre');
  });
});

describe('origine d’une recette', () => {
  // Minuit UTC : le même jour à Paris comme dans le fuseau des tests (UTC+14).
  const NOW = new Date('2026-12-29T00:00:00.000Z');
  const CREATED = '2026-12-12T00:00:00.000Z';

  it('dit le site d’un lien et le jour où la recette a été gardée', () => {
    expect(
      recipeSourceLabel(
        { kind: 'link', url: 'https://exemple-recettes.fr/curry', site: 'exemple-recettes.fr' },
        CREATED,
        NOW,
      ),
    ).toBe('Depuis exemple-recettes.fr · gardée le 12 déc.');
  });

  it('dit les autres origines', () => {
    expect(recipeSourceLabel({ kind: 'manual' }, CREATED, NOW)).toBe(
      'Écrite à la main · gardée le 12 déc.',
    );
    expect(recipeSourceLabel({ kind: 'murphy' }, CREATED, NOW)).toBe(
      'Proposée par Murphy · gardée le 12 déc.',
    );
    expect(recipeSourceLabel({ kind: 'photo' }, CREATED, NOW)).toBe(
      'Lue sur une photo · gardée le 12 déc.',
    );
  });

  it('ajoute l’année quand ce n’est pas celle d’aujourd’hui', () => {
    expect(recipeSourceLabel({ kind: 'manual' }, '2025-03-02T00:00:00.000Z', NOW)).toBe(
      'Écrite à la main · gardée le 2 mars 2025',
    );
  });
});

describe('formulaire d’une recette', () => {
  const form: RecipeForm = {
    ...EMPTY_RECIPE_FORM,
    title: '  Crêpes ',
    servings: '4',
    prep: '10',
    cook: '20',
    category: 'dessert',
    ingredients: '250 g de farine\n\n4 œufs\n  50 cl de lait  ',
    steps: 'Mélanger la farine et les œufs.\nCuire 2 min de chaque côté.',
  };

  it('commence par une recette vide, de 4 parts, en plat', () => {
    expect(EMPTY_RECIPE_FORM).toEqual({
      title: '',
      servings: '4',
      prep: '',
      cook: '',
      category: 'main',
      ingredients: '',
      steps: '',
    });
  });

  it('range les lignes : les ingrédients compris, les étapes avec leur durée', () => {
    expect(readRecipeForm(form)).toEqual({
      ok: true,
      content: {
        title: 'Crêpes',
        servings: 4,
        prepMinutes: 10,
        cookMinutes: 20,
        category: 'dessert',
        ingredients: [
          { quantity: 250, unit: 'g', name: 'farine', detail: null },
          { quantity: 4, unit: null, name: 'œufs', detail: null },
          { quantity: 50, unit: 'cl', name: 'lait', detail: null },
        ],
        steps: [
          { text: 'Mélanger la farine et les œufs.', durationSeconds: null },
          { text: 'Cuire 2 min de chaque côté.', durationSeconds: 120 },
        ],
      },
    });
  });

  it('laisse les temps vides inconnus', () => {
    const read = readRecipeForm({ ...form, prep: ' ', cook: '' });
    expect(read.ok && read.content.prepMinutes).toBeNull();
    expect(read.ok && read.content.cookMinutes).toBeNull();
  });

  it.each([
    [{ title: '   ' }, 'Donne un titre à la recette.'],
    [{ servings: '0' }, 'Le nombre de parts va de 1 à 50.'],
    [{ servings: '51' }, 'Le nombre de parts va de 1 à 50.'],
    [{ servings: 'quatre' }, 'Le nombre de parts va de 1 à 50.'],
    [{ prep: '1,5' }, 'Les temps se donnent en minutes entières, une semaine au plus.'],
    [{ cook: '99999' }, 'Les temps se donnent en minutes entières, une semaine au plus.'],
    [{ ingredients: ' \n ' }, 'Ajoute au moins un ingrédient.'],
    [{ steps: '' }, 'Ajoute au moins une étape.'],
    [
      { ingredients: Array.from({ length: 61 }, () => 'sel').join('\n') },
      'Une recette a 60 ingrédients au plus.',
    ],
    [
      { steps: Array.from({ length: 41 }, () => 'Cuire.').join('\n') },
      'Une recette a 40 étapes au plus.',
    ],
    [{ title: 'a'.repeat(121) }, 'Le titre dépasse 120 caractères.'],
    [{ steps: 'a'.repeat(1001) }, 'Une étape ou un ingrédient est trop long.'],
  ] as [Partial<RecipeForm>, string][])('refuse %o : « %s »', (change, message) => {
    expect(readRecipeForm({ ...form, ...change })).toEqual({ ok: false, message });
  });

  it('remplit le formulaire d’une recette, et la relit telle quelle quand rien ne change', () => {
    const recipe: Recipe = {
      id: '5b1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b',
      title: 'Curry',
      servings: 4,
      prepMinutes: 15,
      cookMinutes: null,
      category: 'main',
      ingredients: [
        { quantity: 0.5, unit: 'c. à s.', name: 'curry', detail: null },
        { quantity: null, unit: null, name: 'sel, poivre', detail: 'selon ton goût' },
      ],
      // Une durée donnée par Murphy, que le texte seul ne dirait pas.
      steps: [{ text: 'Laisser mijoter.', durationSeconds: 1200 }],
      source: { kind: 'murphy' },
      hasPhoto: false,
      rating: null,
      again: false,
      note: null,
      createdAt: '2026-12-12T00:00:00.000Z',
      updatedAt: '2026-12-12T00:00:00.000Z',
      cookedAt: null,
    };

    const filled = recipeFormOf(recipe);
    expect(filled).toEqual({
      title: 'Curry',
      servings: '4',
      prep: '15',
      cook: '',
      category: 'main',
      ingredients: '½ c. à s. curry\nsel, poivre, selon ton goût',
      steps: 'Laisser mijoter.',
    });
    expect(readRecipeForm(filled, recipe)).toEqual({
      ok: true,
      content: {
        title: 'Curry',
        servings: 4,
        prepMinutes: 15,
        cookMinutes: null,
        category: 'main',
        ingredients: recipe.ingredients,
        steps: recipe.steps,
      },
    });
  });
});

describe('lignes gardées d’une recette modifiée', () => {
  const ingredients = [
    { quantity: 0.5, unit: 'c. à s.', name: 'curry', detail: null },
    { quantity: 500, unit: 'g', name: 'tomates', detail: 'en dés' },
    { quantity: null, unit: null, name: 'sel, poivre', detail: 'selon ton goût' },
  ];
  // Deux étapes de même texte, avec des durées données par Murphy que le texte ne dit pas.
  const steps = [
    { text: 'Remuer.', durationSeconds: 60 },
    { text: 'Laisser reposer.', durationSeconds: null },
    { text: 'Remuer.', durationSeconds: 600 },
  ];

  it('une ligne inchangée garde l’ingrédient d’origine, que la relecture ne retrouverait pas', () => {
    expect(
      formIngredients(
        '½ c. à s. curry\n500 g tomates, en dés\nsel, poivre, selon ton goût',
        ingredients,
      ),
    ).toEqual(ingredients);
    expect(formIngredients('sel, poivre, selon ton goût')).toEqual([
      parseIngredientLine('sel, poivre, selon ton goût'),
    ]);
  });

  it('relit une ligne dont la quantité change, et garde les autres', () => {
    expect(
      formIngredients(
        '1 c. à s. curry\n500 g tomates, en dés\nsel, poivre, selon ton goût',
        ingredients,
      ),
    ).toEqual([parseIngredientLine('1 c. à s. curry'), ingredients[1], ingredients[2]]);
  });

  it('garde chaque ligne déplacée avec ce qu’elle avait', () => {
    expect(formSteps('Remuer.\nLaisser reposer.\nRemuer.', steps)).toEqual(steps);
    expect(
      formIngredients(
        'sel, poivre, selon ton goût\n½ c. à s. curry\n500 g tomates, en dés',
        ingredients,
      ),
    ).toEqual([ingredients[2], ingredients[0], ingredients[1]]);
    expect(formSteps('Laisser reposer.\nRemuer.\nRemuer.', steps)).toEqual([
      steps[1],
      steps[0],
      steps[2],
    ]);
  });

  it('de deux lignes jumelles, celle qui change ne prend pas la durée de l’autre', () => {
    expect(formSteps('Remuer 2 min.\nLaisser reposer.\nRemuer.', steps)).toEqual([
      { text: 'Remuer 2 min.', durationSeconds: 120 },
      steps[1],
      steps[2],
    ]);
    expect(formSteps('Remuer.\nLaisser reposer.\nRemuer bien.', steps)).toEqual([
      steps[0],
      steps[1],
      { text: 'Remuer bien.', durationSeconds: null },
    ]);
  });
});
