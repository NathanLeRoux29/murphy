import { describe, expect, it } from 'vitest';
import type { Aisle } from './aisles';
import {
  alwaysInStock,
  dueLabel,
  expiringSoon,
  goesToPantry,
  guessPlace,
  listItemCheckedResponseSchema,
  MAX_PANTRY_ITEMS,
  mergePantryAmount,
  PANTRY_PLACE_LABELS,
  PANTRY_PLACES,
  pantryAddRequestSchema,
  pantryCover,
  pantryItemSchema,
  pantryUnit,
  pantryUpdateRequestSchema,
  pantryUse,
  pantryUseRequestSchema,
  type PantryItem,
} from './pantry';
import type { RecipeIngredient } from './recipes';
import { mealShoppingResponseSchema } from './shopping';

const ID = '00000000-0000-4000-8000-000000000001';
const AT = '2026-12-30T12:00:00.000Z';

function item(overrides: Partial<PantryItem> = {}): PantryItem {
  return {
    id: ID,
    name: 'courgettes',
    quantity: 2,
    unit: null,
    place: 'fridge',
    expiresOn: null,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

function ingredient(quantity: number | null, unit: string | null, name: string): RecipeIngredient {
  return { quantity, unit, name, detail: null };
}

describe('PANTRY_PLACES', () => {
  it('lists the fridge, the freezer and the cupboard, in this order, each with its label', () => {
    expect(PANTRY_PLACES.map((place) => PANTRY_PLACE_LABELS[place])).toEqual([
      'Frigo',
      'Congélateur',
      'Placard',
    ]);
    expect(MAX_PANTRY_ITEMS).toBe(500);
  });
});

describe('pantryItemSchema', () => {
  it('takes a product with or without a quantity, a unit only with a quantity', () => {
    expect(pantryItemSchema.safeParse(item()).success).toBe(true);
    expect(pantryItemSchema.safeParse(item({ quantity: null })).success).toBe(true);
    expect(pantryItemSchema.safeParse(item({ quantity: 500, unit: 'g' })).success).toBe(true);
    expect(pantryItemSchema.safeParse(item({ quantity: null, unit: 'g' })).success).toBe(false);
    expect(pantryItemSchema.safeParse(item({ quantity: 0 })).success).toBe(false);
    expect(pantryItemSchema.safeParse(item({ expiresOn: '2026-12-31' })).success).toBe(true);
    expect(pantryItemSchema.safeParse(item({ expiresOn: '2026-02-30' })).success).toBe(false);
    expect(pantryItemSchema.safeParse(item({ name: '' })).success).toBe(false);
    expect(pantryItemSchema.safeParse(item({ name: 'x'.repeat(121) })).success).toBe(false);
  });
});

describe('pantryAddRequestSchema', () => {
  it('takes a name alone, cleaned, and the rest optional', () => {
    expect(pantryAddRequestSchema.parse({ name: '  riz ' })).toEqual({ name: 'riz' });
    expect(
      pantryAddRequestSchema.parse({
        name: 'œufs',
        quantity: 6,
        unit: null,
        place: 'fridge',
        expiresOn: '2027-01-04',
      }),
    ).toEqual({ name: 'œufs', quantity: 6, unit: null, place: 'fridge', expiresOn: '2027-01-04' });
  });

  it.each([
    [{ name: '' }],
    [{ name: 'riz', quantity: 0 }],
    [{ name: 'riz', quantity: 200_000 }],
    [{ name: 'riz', unit: 'g' }],
    [{ name: 'riz', quantity: null, unit: 'g' }],
    [{ name: 'riz', place: 'cellar' }],
    [{ name: 'riz', expiresOn: 'demain' }],
    [{ name: 'riz', unit: 'x'.repeat(31), quantity: 1 }],
  ])('refuses %o', (body) => {
    expect(pantryAddRequestSchema.safeParse(body).success).toBe(false);
  });
});

describe('pantryUpdateRequestSchema', () => {
  it('takes one change at least, a quantity of 0 included', () => {
    expect(pantryUpdateRequestSchema.safeParse({ quantity: 0 }).success).toBe(true);
    expect(pantryUpdateRequestSchema.safeParse({ expiresOn: null }).success).toBe(true);
    expect(pantryUpdateRequestSchema.safeParse({ place: 'freezer' }).success).toBe(true);
    expect(pantryUpdateRequestSchema.safeParse({}).success).toBe(false);
    expect(pantryUpdateRequestSchema.safeParse({ quantity: -1 }).success).toBe(false);
    expect(pantryUpdateRequestSchema.safeParse({ quantity: null, unit: 'g' }).success).toBe(false);
  });
});

describe('pantryUseRequestSchema', () => {
  it('takes 1 to 60 products, each with a quantity and its unit, or null', () => {
    const parse = (items: unknown[]) => pantryUseRequestSchema.safeParse({ items }).success;
    expect(parse([{ id: ID, quantity: null, unit: null }])).toBe(true);
    expect(parse([{ id: ID, quantity: 20, unit: 'g' }])).toBe(true);
    expect(parse([{ id: ID, quantity: 2, unit: null }])).toBe(true);
    expect(parse([])).toBe(false);
    expect(parse([{ id: ID, quantity: 20 }])).toBe(false);
    expect(parse([{ id: ID, quantity: 0, unit: null }])).toBe(false);
    expect(parse([{ id: ID, quantity: 1, unit: 'x'.repeat(31) }])).toBe(false);
    expect(parse(Array.from({ length: 61 }, () => ({ id: ID, quantity: null, unit: null })))).toBe(
      false,
    );
  });
});

describe('alwaysInStock', () => {
  it.each([
    ['sel', true],
    ['Sel fin', true],
    ['poivre noir', true],
    ['huile d’olive', true],
    ["Huile d'olive", true],
    ['vinaigre balsamique', true],
    ['épices', true],
    ['Epice', true],
    ['cumin', true],
    ['sucre', true],
    ['Sucres', true],
    ['sucre glace', true],
    ['farine', true],
    ['farine de blé', true],
    ['sel régénérant', false],
    ['riz', false],
    ['courgettes', false],
    ['salade', false],
    ['sucrette', false],
  ])('%s → %s', (name, expected) => {
    expect(alwaysInStock(name)).toBe(expected);
  });
});

describe('guessPlace', () => {
  it.each([
    ['crème fraîche', undefined, 'fridge'],
    ['blancs de poulet', undefined, 'fridge'],
    ['filet de saumon', undefined, 'fridge'],
    ['courgettes', undefined, 'fridge'],
    ['tomates', undefined, 'fridge'],
    ['pommes de terre', undefined, 'pantry'],
    ['oignons rouges', undefined, 'pantry'],
    ['gousse d’ail', undefined, 'pantry'],
    ['échalotes', undefined, 'pantry'],
    ['bananes', undefined, 'pantry'],
    ['courge butternut', undefined, 'pantry'],
    ['petits pois surgelés', undefined, 'freezer'],
    ['haricots verts congelés', undefined, 'freezer'],
    ['glace vanille', undefined, 'freezer'],
    ['riz', undefined, 'pantry'],
    ['pain', undefined, 'pantry'],
    ['truc bizarre', undefined, 'pantry'],
    ['épinards', 'frozen', 'freezer'],
    ['truc bizarre', 'dairy', 'fridge'],
    ['truc bizarre', 'butcher', 'fridge'],
    ['truc bizarre', 'fish', 'fridge'],
    ['truc bizarre', 'produce', 'fridge'],
    ['oignons', 'produce', 'pantry'],
    ['crème', 'grocery', 'pantry'],
    ['crème', null, 'fridge'],
  ] satisfies [string, Aisle | null | undefined, string][])(
    '%s (%s) → %s',
    (name, aisle, expected) => {
      expect(guessPlace(name, aisle)).toBe(expected);
    },
  );
});

describe('goesToPantry', () => {
  it('is true for every aisle of food, false for the bathroom, the house and none', () => {
    expect(goesToPantry('produce')).toBe(true);
    expect(goesToPantry('dairy')).toBe(true);
    expect(goesToPantry('drinks')).toBe(true);
    expect(goesToPantry('frozen')).toBe(true);
    expect(goesToPantry('hygiene')).toBe(false);
    expect(goesToPantry('home')).toBe(false);
    expect(goesToPantry(null)).toBe(false);
  });
});

describe('mergePantryAmount', () => {
  it.each([
    [
      { quantity: 2, unit: null },
      { quantity: 4, unit: null },
      { quantity: 6, unit: null },
    ],
    [
      { quantity: 200, unit: 'g' },
      { quantity: 300, unit: 'g' },
      { quantity: 500, unit: 'g' },
    ],
    [
      { quantity: 500, unit: 'g' },
      { quantity: 1, unit: 'kg' },
      { quantity: 1.5, unit: 'kg' },
    ],
    [
      { quantity: 20, unit: 'cl' },
      { quantity: 1, unit: 'l' },
      { quantity: 1.2, unit: 'l' },
    ],
    [
      { quantity: null, unit: null },
      { quantity: null, unit: null },
      { quantity: null, unit: null },
    ],
    [{ quantity: 2, unit: null }, { quantity: null, unit: null }, undefined],
    [{ quantity: 200, unit: 'g' }, { quantity: 20, unit: 'cl' }, undefined],
    [{ quantity: 1, unit: 'botte' }, { quantity: 20, unit: 'g' }, undefined],
  ])('%o + %o → %o', (existing, added, expected) => {
    expect(mergePantryAmount(existing, added)).toEqual(expected);
  });
});

describe('pantryCover', () => {
  const need = (quantity: number | null, unit: string | null, name: string) => ({
    quantity,
    unit,
    name,
  });

  it.each([
    // Enough.
    [
      need(2, null, 'courgettes'),
      [item({ quantity: 2 })],
      { covered: true, have: { quantity: 2, unit: null } },
    ],
    [
      need(600, 'g', 'blancs de poulet'),
      [item({ name: 'Blanc de poulet', quantity: 1, unit: 'kg' })],
      { covered: true, have: { quantity: 1, unit: 'kg' } },
    ],
    // Without a quantity: enough.
    [
      need(50, 'g', 'parmesan'),
      [item({ name: 'parmesan', quantity: null })],
      { covered: true, have: { quantity: null, unit: null } },
    ],
    [
      need(null, null, 'persil'),
      [item({ name: 'persil', quantity: 20, unit: 'g' })],
      { covered: true, have: { quantity: 20, unit: 'g' } },
    ],
    // Partial, in the unit of the need.
    [
      need(45, 'cl', 'crème fraîche'),
      [item({ name: 'crème fraîche', quantity: 20, unit: 'cl' })],
      { covered: false, have: { quantity: 20, unit: 'cl' }, toBuy: { quantity: 25, unit: 'cl' } },
    ],
    [
      need(1, 'l', 'lait'),
      [item({ name: 'lait', quantity: 25, unit: 'cl' })],
      { covered: false, have: { quantity: 25, unit: 'cl' }, toBuy: { quantity: 0.75, unit: 'l' } },
    ],
    // Two products of the same name add up.
    [
      need(6, null, 'œufs'),
      [
        item({ name: 'oeufs', quantity: 2 }),
        item({
          id: '00000000-0000-4000-8000-000000000002',
          name: 'Œuf',
          quantity: 4,
          place: 'pantry',
        }),
      ],
      { covered: true, have: { quantity: 6, unit: null } },
    ],
    // Units that do not go together, another name, nothing at all.
    // A need without a quantity: any product of its name covers it.
    [
      need(null, null, 'persil'),
      [
        item({ name: 'persil', quantity: 1, unit: 'botte' }),
        item({
          id: '00000000-0000-4000-8000-000000000002',
          name: 'persil',
          quantity: 20,
          unit: 'g',
        }),
      ],
      { covered: true, have: { quantity: 1, unit: 'botte' } },
    ],
    [need(20, 'g', 'persil'), [item({ name: 'persil', quantity: 1, unit: 'botte' })], null],
    [need(2, null, 'courgettes'), [item({ name: 'aubergines' })], null],
    [need(2, null, 'courgettes'), [], null],
  ])('%o in %o → %o', (wanted, items, expected) => {
    expect(pantryCover(wanted, items)).toEqual(expected);
  });
});

describe('pantryUse', () => {
  it('gives the products a recipe takes, in the unit of each product', () => {
    const items = [
      item({
        id: '00000000-0000-4000-8000-000000000001',
        name: 'blancs de poulet',
        quantity: 600,
        unit: 'g',
        place: 'freezer',
      }),
      item({ id: '00000000-0000-4000-8000-000000000002', name: 'courgettes', quantity: 3 }),
      item({
        id: '00000000-0000-4000-8000-000000000003',
        name: 'crème fraîche',
        quantity: 20,
        unit: 'cl',
      }),
      item({ id: '00000000-0000-4000-8000-000000000004', name: 'parmesan', quantity: null }),
      item({
        id: '00000000-0000-4000-8000-000000000005',
        name: 'persil',
        quantity: 1,
        unit: 'botte',
      }),
      item({ id: '00000000-0000-4000-8000-000000000006', name: 'lait', quantity: 1, unit: 'l' }),
    ];
    expect(
      pantryUse(
        [
          ingredient(0.6, 'kg', 'blanc de poulet'),
          ingredient(2, null, 'Courgettes'),
          ingredient(45, 'cl', 'crème fraîche'),
          ingredient(null, null, 'parmesan'),
          ingredient(20, 'g', 'persil'),
          ingredient(25, 'cl', 'lait'),
          ingredient(null, null, 'sel'),
          ingredient(1, null, 'citron'),
        ],
        items,
      ),
    ).toEqual([
      {
        itemId: '00000000-0000-4000-8000-000000000001',
        name: 'blancs de poulet',
        place: 'freezer',
        take: { quantity: 600, unit: 'g' },
        all: true,
      },
      {
        itemId: '00000000-0000-4000-8000-000000000002',
        name: 'courgettes',
        place: 'fridge',
        take: { quantity: 2, unit: null },
        all: false,
      },
      {
        itemId: '00000000-0000-4000-8000-000000000003',
        name: 'crème fraîche',
        place: 'fridge',
        take: { quantity: 20, unit: 'cl' },
        all: true,
      },
      {
        itemId: '00000000-0000-4000-8000-000000000004',
        name: 'parmesan',
        place: 'fridge',
        take: null,
        all: false,
      },
      {
        itemId: '00000000-0000-4000-8000-000000000006',
        name: 'lait',
        place: 'fridge',
        take: { quantity: 0.25, unit: 'l' },
        all: false,
      },
    ]);
  });

  it('takes an ingredient without a quantity from a product that has one as « sans quantité »', () => {
    expect(
      pantryUse(
        [ingredient(null, null, 'persil')],
        [item({ name: 'persil', quantity: 20, unit: 'g' })],
      ),
    ).toEqual([{ itemId: ID, name: 'persil', place: 'fridge', take: null, all: false }]);
  });

  it('takes a product once, the ingredients of the same name added, the nearest date first', () => {
    const later = item({
      id: '00000000-0000-4000-8000-000000000001',
      name: 'oignons',
      quantity: 2,
      place: 'pantry',
      expiresOn: '2027-01-10',
    });
    const sooner = item({
      id: '00000000-0000-4000-8000-000000000002',
      name: 'oignon',
      quantity: 1,
      place: 'pantry',
      expiresOn: '2027-01-02',
    });
    expect(
      pantryUse([ingredient(1, null, 'oignon'), ingredient(1, null, 'oignons')], [later, sooner]),
    ).toEqual([
      {
        itemId: sooner.id,
        name: 'oignon',
        place: 'pantry',
        take: { quantity: 1, unit: null },
        all: true,
      },
      {
        itemId: later.id,
        name: 'oignons',
        place: 'pantry',
        take: { quantity: 1, unit: null },
        all: false,
      },
    ]);
  });

  it('takes from the dated products first, then from several until the ingredient has all', () => {
    const undated = item({
      id: '00000000-0000-4000-8000-000000000001',
      name: 'lait',
      quantity: 1,
      unit: 'l',
    });
    const dated = item({
      id: '00000000-0000-4000-8000-000000000002',
      name: 'lait',
      quantity: 50,
      unit: 'cl',
      expiresOn: '2027-01-02',
    });
    const other = item({
      id: '00000000-0000-4000-8000-000000000003',
      name: 'lait',
      quantity: 2,
      unit: 'l',
      place: 'pantry',
    });
    expect(pantryUse([ingredient(1.2, 'l', 'lait')], [undated, dated, other])).toEqual([
      {
        itemId: dated.id,
        name: 'lait',
        place: 'fridge',
        take: { quantity: 50, unit: 'cl' },
        all: true,
      },
      {
        itemId: undated.id,
        name: 'lait',
        place: 'fridge',
        take: { quantity: 0.7, unit: 'l' },
        all: false,
      },
    ]);
  });

  it('keeps a product named without an amount so, whatever the other ingredients of its name ask', () => {
    const cheese = item({ name: 'parmesan', quantity: 200, unit: 'g' });
    expect(
      pantryUse([ingredient(null, null, 'parmesan'), ingredient(50, 'g', 'parmesan')], [cheese]),
    ).toEqual([{ itemId: ID, name: 'parmesan', place: 'fridge', take: null, all: false }]);
    expect(
      pantryUse(
        [ingredient(2, null, 'courgettes'), ingredient(null, null, 'courgettes')],
        [item({ quantity: 3 })],
      ),
    ).toEqual([
      {
        itemId: ID,
        name: 'courgettes',
        place: 'fridge',
        take: { quantity: 2, unit: null },
        all: false,
      },
    ]);
  });

  it('takes all of a product in thirds, without a crumb left by the rounding', () => {
    const third = 100 / 3;
    expect(
      pantryUse(
        [
          ingredient(third, 'g', 'riz'),
          ingredient(third, 'g', 'riz'),
          ingredient(third, 'g', 'riz'),
        ],
        [item({ name: 'riz', quantity: 100, unit: 'g', place: 'pantry' })],
      ),
    ).toEqual([
      { itemId: ID, name: 'riz', place: 'pantry', take: { quantity: 100, unit: 'g' }, all: true },
    ]);
  });

  it('gives nothing when nothing of the recipe is in stock', () => {
    expect(pantryUse([ingredient(2, null, 'courgettes')], [])).toEqual([]);
  });
});

describe('expiringSoon', () => {
  const TODAY = '2026-12-30';
  const dated = (id: number, name: string, expiresOn: string | null) =>
    item({ id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`, name, expiresOn });

  it('gives what is past or expires up to the day after tomorrow, by date', () => {
    const items = [
      dated(1, 'dans 3 j', '2027-01-02'),
      dated(2, 'après-demain', '2027-01-01'),
      dated(3, 'hier', '2026-12-29'),
      dated(4, 'sans date', null),
      dated(5, 'aujourd’hui', '2026-12-30'),
      dated(6, 'demain', '2026-12-31'),
    ];
    expect(expiringSoon(items, TODAY).map(({ name }) => name)).toEqual([
      'hier',
      'aujourd’hui',
      'demain',
      'après-demain',
    ]);
  });

  it('keeps five products at most, or the limit given', () => {
    const items = Array.from({ length: 7 }, (_, index) =>
      dated(index + 1, `p${String(index)}`, TODAY),
    );
    expect(expiringSoon(items, TODAY)).toHaveLength(5);
    expect(expiringSoon(items, TODAY, 2)).toHaveLength(2);
  });
});

describe('dueLabel', () => {
  it.each([
    ['2026-12-20', 'dépassé'],
    ['2026-12-29', 'dépassé'],
    ['2026-12-30', 'aujourd’hui'],
    ['2026-12-31', 'demain'],
    ['2027-01-01', 'dans 2 j'],
    ['2027-01-02', 'dans 3 j'],
  ])('%s → %s', (expiresOn, expected) => {
    expect(dueLabel(expiresOn, '2026-12-30')).toBe(expected);
  });
});

describe('pantryUnit', () => {
  it.each([
    ['grammes', 'g'],
    ['Cuillères à soupe', 'c. à s.'],
    [' paquet ', 'paquet'],
    [null, null],
  ])('%s → %s', (unit, expected) => {
    expect(pantryUnit(unit)).toBe(expected);
  });
});

describe('the answers that gain the pantry', () => {
  const listItem = {
    id: ID,
    listId: ID,
    text: '4 œufs',
    checked: true,
    checkedAt: AT,
    aisle: 'dairy',
  };

  it('a check of « Courses » says what went to the pantry or came back from it', () => {
    expect(
      listItemCheckedResponseSchema.safeParse({
        ...listItem,
        pantry: {
          action: 'added',
          name: 'œufs',
          place: 'fridge',
          quantity: 4,
          unit: 'x'.repeat(31),
        },
      }).success,
    ).toBe(false);
    const pantry = { action: 'added', name: 'œufs', place: 'fridge', quantity: 4, unit: null };
    expect(listItemCheckedResponseSchema.parse({ ...listItem, pantry })).toEqual({
      ...listItem,
      pantry,
    });
    expect(listItemCheckedResponseSchema.parse({ ...listItem, pantry: null }).pantry).toBeNull();
    expect(
      listItemCheckedResponseSchema.safeParse({ ...listItem, checkedAt: null, pantry: null })
        .success,
    ).toBe(false);
  });

  it('a need of the shopping may say what the stock covers', () => {
    const need = {
      quantity: 2,
      unit: null,
      name: 'courgettes',
      aisle: 'produce',
      from: [],
      staple: false,
    };
    const response = { start: '2026-12-28', from: '2026-12-30', meals: 1 };
    expect(mealShoppingResponseSchema.parse({ ...response, needs: [need] }).needs[0]?.stock).toBe(
      undefined,
    );
    const stock = {
      covered: false,
      have: { quantity: 1, unit: null },
      toBuy: { quantity: 1, unit: null },
    };
    expect(
      mealShoppingResponseSchema.parse({ ...response, needs: [{ ...need, stock }] }).needs[0]
        ?.stock,
    ).toEqual(stock);
  });
});
