import { describe, expect, it } from 'vitest';
import { AISLES, AISLE_LABELS } from './aisles';
import { AISLE_WORDS } from './aisleWords';
import type { MealSlot } from './meals';
import type { RecipeIngredient } from './recipes';
import { ingredientNameKey } from './recipeText';
import {
  guessAisle,
  mergeShoppingItem,
  pantryStaple,
  shoppingItemText,
  amountIn,
  shoppingNeeds,
  stapleName,
  subtractAmounts,
  type ShoppingRecipe,
} from './shopping';

describe('AISLES', () => {
  it('lists the aisles in the order of a shop, each with its label', () => {
    expect(AISLES.map((aisle) => AISLE_LABELS[aisle])).toEqual([
      'Fruits et légumes',
      'Boucherie',
      'Poissonnerie',
      'Crèmerie',
      'Boulangerie',
      'Épicerie',
      'Surgelés',
      'Boissons',
      'Hygiène',
      'Maison',
    ]);
  });
});

function ingredient(
  quantity: number | null,
  unit: string | null,
  name: string,
  detail: string | null = null,
): RecipeIngredient {
  return { quantity, unit, name, detail };
}

const DATES = { createdAt: '2026-12-29T10:00:00.000Z', updatedAt: '2026-12-29T10:00:00.000Z' };
let nextId = 0;

function id(): string {
  return `00000000-0000-4000-8000-${String(++nextId).padStart(12, '0')}`;
}

function recipe(title: string, servings: number, ingredients: RecipeIngredient[]): ShoppingRecipe {
  return { id: id(), title, servings, ingredients };
}

function recipeSlot(
  date: string,
  meal: 'lunch' | 'dinner',
  of: ShoppingRecipe,
  servings: number,
  leftoverServings = 0,
): MealSlot {
  return {
    id: id(),
    date,
    meal,
    recipe: { id: of.id, title: of.title, totalMinutes: null, hasPhoto: false, servings },
    text: null,
    leftoversOf: null,
    leftoverServings,
    ...DATES,
  };
}

function textSlot(date: string, text: string): MealSlot {
  return {
    id: id(),
    date,
    meal: 'lunch',
    recipe: null,
    text,
    leftoversOf: null,
    leftoverServings: 0,
    ...DATES,
  };
}

function leftoversSlot(date: string, of: MealSlot, servings: number): MealSlot {
  return {
    id: id(),
    date,
    meal: 'lunch',
    recipe: null,
    text: null,
    leftoversOf: { slotId: of.id, date: of.date, meal: of.meal, title: 'Curry', servings },
    leftoverServings: 0,
    ...DATES,
  };
}

describe('shoppingNeeds', () => {
  const curry = recipe('Curry de poulet', 2, [
    ingredient(300, 'g', 'blancs de poulet'),
    ingredient(20, 'cl', 'lait de coco'),
    ingredient(1, null, 'oignon'),
    ingredient(null, null, 'sel'),
  ]);
  const soup = recipe('Soupe de potiron', 4, [
    ingredient(1, 'kg', 'potiron'),
    ingredient(25, 'cl', 'lait de coco'),
    ingredient(2, null, 'oignons'),
    ingredient(null, null, 'Sel'),
  ]);
  const quiche = recipe('Quiche', 6, [
    ingredient(0.3, 'kg', 'blanc de poulet'),
    ingredient(3, null, 'œufs'),
    ingredient(1, 'pot', 'crème'),
  ]);

  it('adds the ingredients of the recipe slots, the servings and the leftovers counted', () => {
    const slots = [
      // 2 servings + 2 for the leftovers: the curry for 4.
      recipeSlot('2026-12-29', 'dinner', curry, 2, 2),
      recipeSlot('2026-12-30', 'dinner', soup, 4),
    ];
    expect(shoppingNeeds(slots, [curry, soup], '2026-12-29')).toEqual([
      {
        quantity: 600,
        unit: 'g',
        name: 'blancs de poulet',
        aisle: 'butcher',
        from: ['Curry de poulet'],
      },
      {
        quantity: 65,
        unit: 'cl',
        name: 'lait de coco',
        aisle: 'grocery',
        from: ['Curry de poulet', 'Soupe de potiron'],
      },
      {
        quantity: 4,
        unit: null,
        name: 'oignon',
        aisle: 'produce',
        from: ['Curry de poulet', 'Soupe de potiron'],
      },
      {
        quantity: null,
        unit: null,
        name: 'sel',
        aisle: 'grocery',
        from: ['Curry de poulet', 'Soupe de potiron'],
      },
      { quantity: 1, unit: 'kg', name: 'potiron', aisle: 'produce', from: ['Soupe de potiron'] },
    ]);
  });

  it('adds grams and kilograms, in the most readable unit', () => {
    const slots = [
      recipeSlot('2026-12-29', 'dinner', curry, 2),
      recipeSlot('2026-12-30', 'dinner', quiche, 6),
    ];
    const [poulet] = shoppingNeeds(slots, [curry, quiche], '2026-12-29');
    // 300 g + 0,3 kg = 600 g.
    expect(poulet).toMatchObject({ quantity: 600, unit: 'g' });
    const more = [...slots, recipeSlot('2026-12-31', 'dinner', quiche, 12)];
    // 300 g + 0,3 kg + 0,6 kg = 1,2 kg.
    expect(shoppingNeeds(more, [curry, quiche], '2026-12-29')[0]).toMatchObject({
      quantity: 1.2,
      unit: 'kg',
    });
  });

  it('keeps apart what cannot be added: other units, a quantity and none', () => {
    const a = recipe('A', 1, [ingredient(1, 'pot', 'crème'), ingredient(null, null, 'persil')]);
    const b = recipe('B', 1, [ingredient(20, 'cl', 'crème'), ingredient(1, 'botte', 'persil')]);
    const needs = shoppingNeeds(
      [recipeSlot('2026-12-29', 'lunch', a, 1), recipeSlot('2026-12-29', 'dinner', b, 1)],
      [a, b],
      '2026-12-29',
    );
    expect(needs.map(({ quantity, unit, name }) => [quantity, unit, name])).toEqual([
      [1, 'pot', 'crème'],
      [null, null, 'persil'],
      [20, 'cl', 'crème'],
      [1, 'botte', 'persil'],
    ]);
  });

  it('adds a unit the notebook does not know when it is written the same, without case', () => {
    const a = recipe('A', 1, [ingredient(1, 'boule', 'mozzarella')]);
    const b = recipe('B', 1, [ingredient(2, 'Boule', 'mozzarella')]);
    const needs = shoppingNeeds(
      [recipeSlot('2026-12-29', 'lunch', a, 1), recipeSlot('2026-12-29', 'dinner', b, 1)],
      [a, b],
      '2026-12-29',
    );
    expect(needs.map(({ quantity, unit }) => [quantity, unit])).toEqual([[3, 'boule']]);
  });

  it('adds names written with other accents, case or plural', () => {
    const a = recipe('A', 1, [ingredient(2, null, 'Œufs')]);
    const b = recipe('B', 1, [ingredient(1, null, 'oeuf')]);
    const needs = shoppingNeeds(
      [recipeSlot('2026-12-29', 'lunch', a, 1), recipeSlot('2026-12-29', 'dinner', b, 1)],
      [a, b],
      '2026-12-29',
    );
    expect(needs).toEqual([
      { quantity: 3, unit: null, name: 'Œufs', aisle: 'dairy', from: ['A', 'B'] },
    ]);
  });

  it('adds millilitres, centilitres and litres', () => {
    const a = recipe('A', 1, [ingredient(50, 'cl', 'lait')]);
    const b = recipe('B', 1, [ingredient(0.75, 'l', 'lait')]);
    const c = recipe('C', 1, [ingredient(15, 'ml', 'lait')]);
    const slot = (of: ShoppingRecipe, date: string) => recipeSlot(date, 'dinner', of, 1);
    expect(
      shoppingNeeds([slot(a, '2026-12-29'), slot(b, '2026-12-30')], [a, b], '2026-12-29')[0],
    ).toMatchObject({ quantity: 1.25, unit: 'l' });
    expect(
      shoppingNeeds([slot(a, '2026-12-29'), slot(c, '2026-12-30')], [a, c], '2026-12-29')[0],
    ).toMatchObject({ quantity: 515, unit: 'ml' });
  });

  it('skips the days before `from`, the leftovers, the texts and the recipes unknown', () => {
    const past = recipeSlot('2026-12-28', 'dinner', curry, 2, 2);
    const slots = [
      past,
      leftoversSlot('2026-12-29', past, 2),
      textSlot('2026-12-29', 'Resto'),
      recipeSlot('2026-12-30', 'dinner', recipe('Disparue', 2, []), 2),
    ];
    expect(shoppingNeeds(slots, [curry], '2026-12-29')).toEqual([]);
  });

  it('gives nothing without a slot', () => {
    expect(shoppingNeeds([], [], '2026-12-29')).toEqual([]);
  });
});

describe('guessAisle', () => {
  it.each([
    ['oignon', 'produce'],
    ['Oignons rouges', 'produce'],
    ['pommes de terre', 'produce'],
    ['citron vert', 'produce'],
    ['jus de citron', 'produce'],
    ['lardons fumés', 'butcher'],
    ['blancs de poulet', 'butcher'],
    ['filet de saumon', 'fish'],
    ['crevettes', 'fish'],
    ['crème fraîche', 'dairy'],
    ['Crème', 'dairy'],
    ['beurre doux', 'dairy'],
    ['œufs', 'dairy'],
    ['parmesan râpé', 'dairy'],
    ['baguette', 'bakery'],
    ['farine', 'grocery'],
    ['lait de coco', 'grocery'],
    ["huile d'olive", 'grocery'],
    ['riz basmati', 'grocery'],
    ['petits pois surgelés', 'frozen'],
    ['épinards surgelés', 'frozen'],
    ['vin blanc', 'drinks'],
    ['eau gazeuse', 'drinks'],
    ['dentifrice', 'hygiene'],
    ['papier toilette', 'hygiene'],
    ['liquide vaisselle', 'home'],
    ['sacs poubelle', 'home'],
  ])('%s → %s', (name, aisle) => {
    expect(guessAisle(name)).toBe(aisle);
  });

  it.each([['truc bizarre'], [''], ['xylophone']])('%s → null', (name) => {
    expect(guessAisle(name)).toBeNull();
  });
});

describe('pantryStaple', () => {
  it.each([
    [ingredient(null, null, 'persil'), true],
    [ingredient(1, 'pincée', 'sel'), true],
    [ingredient(1, 'c. à s.', "huile d'olive"), true],
    [ingredient(2, 'c. à s.', 'vinaigre balsamique'), true],
    [ingredient(1, 'c. à c.', 'cumin'), true],
    [ingredient(1, 'c. à c.', 'noix de muscade'), true],
    [ingredient(1, null, 'poivre noir'), true],
    [ingredient(200, 'g', 'beurre demi-sel'), false],
    [ingredient(1, null, 'poivron'), false],
    // Of the aisle « Maison »: no staple of the cupboard.
    [ingredient(1, 'kg', 'sel régénérant'), false],
    [ingredient(null, null, 'sel régénérant'), false],
    [ingredient(300, 'g', 'farine'), false],
  ])('%j → %s', (need, staple) => {
    expect(pantryStaple(need)).toBe(staple);
  });
});

describe('stapleName', () => {
  it.each([
    ['huile d’olive', [], true],
    ['Poivre', [], true],
    ['sucre', [], false],
    ['sucre roux', ['sucre'], true],
    ['sel régénérant', [], false],
    ['courgettes', [], false],
  ])('%s (%o) → %s', (name, also, expected) => {
    expect(stapleName(name, also)).toBe(expected);
  });
});

describe('amountIn', () => {
  it.each([
    [{ quantity: 500, unit: 'g' }, 'kg', 0.5],
    [{ quantity: 1, unit: 'l' }, 'cl', 100],
    [{ quantity: 100 / 3, unit: 'g' }, 'g', 100 / 3],
    [{ quantity: 2, unit: 'pots' }, 'pot', 2],
    [{ quantity: 3, unit: null }, null, 3],
    [{ quantity: null, unit: null }, null, undefined],
    [{ quantity: 3, unit: null }, 'g', undefined],
    [{ quantity: 200, unit: 'g' }, 'cl', undefined],
    [{ quantity: 1, unit: 'botte' }, 'g', undefined],
  ])('%o in %s → %s', (amount, unit, expected) => {
    expect(amountIn(amount, unit)).toBe(expected);
  });
});

describe('subtractAmounts', () => {
  it.each([
    [
      { quantity: 45, unit: 'cl' },
      { quantity: 20, unit: 'cl' },
      { quantity: 25, unit: 'cl' },
    ],
    [
      { quantity: 1, unit: 'l' },
      { quantity: 25, unit: 'cl' },
      { quantity: 0.75, unit: 'l' },
    ],
    [
      { quantity: 600, unit: 'g' },
      { quantity: 1, unit: 'kg' },
      { quantity: -400, unit: 'g' },
    ],
    [
      { quantity: 3, unit: null },
      { quantity: 3, unit: null },
      { quantity: 0, unit: null },
    ],
    [
      { quantity: 2, unit: 'pots' },
      { quantity: 1, unit: 'pot' },
      { quantity: 1, unit: 'pots' },
    ],
    [{ quantity: 3, unit: null }, { quantity: null, unit: null }, undefined],
    [{ quantity: 200, unit: 'g' }, { quantity: 20, unit: 'cl' }, undefined],
    [{ quantity: 1, unit: 'botte' }, { quantity: 20, unit: 'g' }, undefined],
    [{ quantity: 3, unit: null }, { quantity: 1, unit: 'g' }, undefined],
    [{ quantity: 1, unit: 'g' }, { quantity: 3, unit: null }, undefined],
  ])('%o − %o → %o', (from, taken, expected) => {
    expect(subtractAmounts(from, taken)).toEqual(expected);
  });
});

describe('shoppingItemText', () => {
  it.each([
    [{ quantity: 500, unit: 'g', name: 'farine' }, '500 g farine'],
    [{ quantity: 1.5, unit: 'kg', name: 'potiron' }, '1,5 kg potiron'],
    [{ quantity: 0.5, unit: 'l', name: 'lait' }, '½ l lait'],
    [{ quantity: 3, unit: null, name: 'œufs' }, '3 œufs'],
    [{ quantity: null, unit: null, name: 'sel' }, 'sel'],
  ])('%j → %s', (need, text) => {
    expect(shoppingItemText(need)).toBe(text);
  });

  it('shortens the name to fit an item of a list', () => {
    const text = shoppingItemText({ quantity: 200, unit: 'g', name: 'é'.repeat(120) });
    expect(Array.from(text).length).toBe(120);
    expect(text.startsWith('200 g é')).toBe(true);
    expect(text.endsWith('…')).toBe(true);
  });
});

describe('mergeShoppingItem', () => {
  it.each([
    // The same unit.
    ['200 g farine', { quantity: 300, unit: 'g', name: 'farine' }, '500 g farine'],
    ['200 g de farine', { quantity: 300, unit: 'g', name: 'Farine' }, '500 g farine'],
    // Grams and kilograms.
    ['300 g poulet', { quantity: 0.3, unit: 'kg', name: 'poulet' }, '600 g poulet'],
    ['800 g poulet', { quantity: 0.4, unit: 'kg', name: 'poulet' }, '1,2 kg poulet'],
    [
      '20 cl lait de coco',
      { quantity: 25, unit: 'cl', name: 'lait de coco' },
      '45 cl lait de coco',
    ],
    // Millilitres and centilitres: in centilitres when the total falls round.
    ['25 cl lait', { quantity: 100, unit: 'ml', name: 'lait' }, '35 cl lait'],
    // A unit written otherwise.
    ['200 grammes de farine', { quantity: 300, unit: 'G', name: 'farine' }, '500 g farine'],
    // Milligrams and grams.
    ['500 mg safran', { quantity: 1, unit: 'g', name: 'safran' }, '1,5 g safran'],
    // Spoons, however written.
    ['1 c. à s. huile', { quantity: 1, unit: 'cs', name: 'huile' }, '2 c. à s. huile'],
    ['1 c. à s. huile', { quantity: 1, unit: 'c à s', name: 'huile' }, '2 c. à s. huile'],
    ['1 cc sel', { quantity: 2, unit: 'c a c', name: 'sel' }, '3 c. à c. sel'],
    // Pieces, a plural.
    ['2 oignons', { quantity: 1, unit: null, name: 'oignon' }, '3 oignons'],
    // Nothing to add to an item without a quantity.
    ['Sel', { quantity: null, unit: null, name: 'sel' }, 'Sel'],
    ['Dentifrice', { quantity: null, unit: null, name: 'dentifrice' }, 'Dentifrice'],
  ])('%s + %j → %s', (text, need, merged) => {
    expect(mergeShoppingItem(text, need)).toBe(merged);
  });

  it.each([
    // Other names.
    ['200 g farine', { quantity: 300, unit: 'g', name: 'sucre' }],
    // A free item.
    ['Dentifrice', { quantity: 200, unit: 'g', name: 'farine' }],
    // Units that do not go together.
    ['1 pot crème', { quantity: 20, unit: 'cl', name: 'crème' }],
    ['200 g farine', { quantity: 1, unit: null, name: 'farine' }],
    ['200 g farine', { quantity: 20, unit: 'cl', name: 'farine' }],
    // A quantity and none.
    ['Persil', { quantity: 1, unit: 'botte', name: 'persil' }],
    ['1 botte persil', { quantity: null, unit: null, name: 'persil' }],
    // An interval is no quantity to add to.
    ['2 à 3 tomates', { quantity: 1, unit: null, name: 'tomates' }],
  ])('%s + %j → null', (text, need) => {
    expect(mergeShoppingItem(text, need)).toBeNull();
  });
});

describe('AISLE_WORDS', () => {
  it('names each word in one aisle only, once', () => {
    const seen = new Map<string, string>();
    const twice: string[] = [];
    for (const aisle of AISLES) {
      for (const word of AISLE_WORDS[aisle].split(',')) {
        const key = ingredientNameKey(word);
        if (key === '') continue;
        if (seen.has(key)) twice.push(`${word.trim()} (${String(seen.get(key))}, ${aisle})`);
        seen.set(key, aisle);
      }
    }
    expect(twice).toEqual([]);
    // A few hundred common words, no more.
    expect(seen.size).toBeGreaterThan(300);
    expect(seen.size).toBeLessThan(800);
  });
});
