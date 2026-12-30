import {
  aisleGroups,
  isShoppingList,
  keptListLabel,
  shoppingAddedLabel,
  shoppingAddLabel,
  shoppingAmount,
  shoppingHeadLabel,
} from '../../src/format/shopping';

describe('isShoppingList', () => {
  it.each([
    ['Courses', true],
    ['courses', true],
    ['  COURSES ', true],
    ['Cōurses', true],
    ['Les courses', false],
    ['Courses de Noël', false],
    ['À faire', false],
  ])('« %s » → %s', (name, expected) => {
    expect(isShoppingList(name)).toBe(expected);
  });
});

describe('aisleGroups', () => {
  it('range par rayon dans l’ordre du magasin, ceux sans rayon en dernier, sans groupe vide', () => {
    const items = [
      { id: 'a', aisle: null },
      { id: 'b', aisle: 'dairy' as const },
      { id: 'c', aisle: 'produce' as const },
      { id: 'd', aisle: 'dairy' as const },
      { id: 'e', aisle: 'hygiene' as const },
    ];

    expect(aisleGroups(items)).toEqual([
      { aisle: 'produce', label: 'Fruits et légumes', items: [items[2]] },
      { aisle: 'dairy', label: 'Crèmerie', items: [items[1], items[3]] },
      { aisle: 'hygiene', label: 'Hygiène', items: [items[4]] },
      { aisle: null, label: 'Sans rayon', items: [items[0]] },
    ]);
  });

  it('ne rend rien pour une liste vide', () => {
    expect(aisleGroups([])).toEqual([]);
  });
});

describe('shoppingAmount', () => {
  it.each([
    [{ quantity: 3, unit: null }, '3'],
    [{ quantity: 120, unit: 'g' }, '120 g'],
    [{ quantity: 1.5, unit: 'kg' }, '1,5 kg'],
    [{ quantity: 1, unit: 'c. à s.' }, '1 c. à s.'],
    [{ quantity: null, unit: null }, null],
  ])('%j → %j', (need, expected) => {
    expect(shoppingAmount(need)).toBe(expected);
  });
});

describe('shoppingHeadLabel', () => {
  it.each([
    [5, '2026-12-29', '2026-12-28', '5 repas, du mardi 29 au dimanche 3'],
    [1, '2027-01-01', '2026-12-28', '1 repas, du vendredi 1er au dimanche 3'],
    [2, '2027-01-03', '2026-12-28', '2 repas, dimanche 3'],
    [3, '2027-01-04', '2027-01-04', '3 repas, du lundi 4 au dimanche 10'],
  ])('%i repas depuis %s (semaine du %s)', (meals, from, start, expected) => {
    expect(shoppingHeadLabel(meals, from, start)).toBe(expected);
  });
});

describe('shoppingAddLabel', () => {
  it.each([
    [6, 'Ajouter 6 éléments aux courses'],
    [1, 'Ajouter 1 élément aux courses'],
    [0, 'Ajouter 0 élément aux courses'],
  ])('%i → %s', (count, expected) => {
    expect(shoppingAddLabel(count)).toBe(expected);
  });
});

describe('shoppingAddedLabel', () => {
  it.each([
    [6, 1, '6 ajoutés, 1 mis à jour'],
    [1, 0, '1 ajouté'],
    [0, 2, '2 mis à jour'],
    [0, 0, 'Déjà dans la liste'],
  ])('%i ajoutés et %i mis à jour → %s', (added, updated, expected) => {
    expect(shoppingAddedLabel(added, updated)).toBe(expected);
  });
});

describe('keptListLabel', () => {
  it('dit quand la liste a été gardée, à l’heure du téléphone', () => {
    // 2026-12-30 05:02 UTC : 19:02 à Kiritimati (UTC+14), le fuseau des tests.
    expect(keptListLabel('2026-12-30T05:02:00.000Z')).toBe('liste gardée mer. 30 à 19:02');
  });
});
