import {
  keptPantryLabel,
  pantryDue,
  pantryDueChoices,
  pantryQuantityLabel,
  pantryRowLabel,
  pantrySections,
  parsePantryQuantity,
  steppedQuantity,
} from '../../src/format/pantry';
import { pantryItem } from '../pantryFixtures';

/** Wednesday 30 December 2026, the day of the mockup. */
const TODAY = '2026-12-30';

describe('pantryQuantityLabel', () => {
  it.each([
    [{ quantity: 6, unit: null }, '6'],
    [{ quantity: 200, unit: 'g' }, '200 g'],
    [{ quantity: 1.5, unit: 'l' }, '1,5 l'],
    [{ quantity: 0.5, unit: 'kg' }, '½ kg'],
    [{ quantity: null, unit: null }, ''],
  ])('%o : « %s »', (amount, label) => {
    expect(pantryQuantityLabel(amount)).toBe(label);
  });
});

describe('pantryDue', () => {
  it.each([
    ['2026-12-29', 'dépassé', 'past'],
    ['2026-12-30', 'aujourd’hui', 'soon'],
    ['2026-12-31', 'demain', 'soon'],
    ['2027-01-01', 'dans 2 j', 'later'],
    ['2027-01-05', 'dans 6 j', 'later'],
  ])('le %s : « %s » (%s)', (expiresOn, label, tone) => {
    expect(pantryDue(expiresOn, TODAY)).toEqual({ label, tone });
  });

  it('sans date, pas de pastille', () => {
    expect(pantryDue(null, TODAY)).toBeNull();
  });
});

describe('pantrySections', () => {
  const items = [
    pantryItem(1, 'Parmesan'),
    pantryItem(2, 'Courgettes', { quantity: 2, expiresOn: '2026-12-31' }),
    pantryItem(3, 'Riz basmati', { quantity: 1, unit: 'kg', place: 'pantry' }),
    pantryItem(4, 'Yaourts nature', { quantity: 4, expiresOn: '2026-12-29' }),
    pantryItem(5, 'Œufs', { quantity: 6 }),
    pantryItem(6, 'Blancs de poulet', { quantity: 600, unit: 'g', place: 'freezer' }),
  ];

  it('range par endroit, Frigo, Congélateur, Placard, les dates d’abord puis par nom', () => {
    expect(
      pantrySections(items, '').map(({ place, items: shown }) => [
        place,
        shown.map((item) => item.name),
      ]),
    ).toEqual([
      ['fridge', ['Yaourts nature', 'Courgettes', 'Œufs', 'Parmesan']],
      ['freezer', ['Blancs de poulet']],
      ['pantry', ['Riz basmati']],
    ]);
  });

  it('ne montre pas un endroit vide', () => {
    expect(pantrySections([pantryItem(1, 'Parmesan')], '').map(({ place }) => place)).toEqual([
      'fridge',
    ]);
  });

  it('filtre par nom, sans casse ni accents', () => {
    expect(
      pantrySections(items, '  OEUF').flatMap(({ items: shown }) => shown.map((item) => item.name)),
    ).toEqual(['Œufs']);
    expect(
      pantrySections(items, 'yaourt').flatMap(({ items: shown }) => shown.map((i) => i.name)),
    ).toEqual(['Yaourts nature']);
    expect(pantrySections(items, 'chocolat')).toEqual([]);
  });
});

describe('pantryRowLabel', () => {
  it('dit le nom, la quantité et la date', () => {
    expect(
      pantryRowLabel(pantryItem(2, 'Courgettes', { quantity: 2, expiresOn: '2026-12-31' }), TODAY),
    ).toBe('Courgettes, 2, demain');
  });

  it('un produit sans quantité ni date : juste son nom', () => {
    expect(pantryRowLabel(pantryItem(1, 'Parmesan'), TODAY)).toBe('Parmesan');
  });
});

describe('keptPantryLabel', () => {
  it('dit quand la copie a été gardée, à l’heure du téléphone', () => {
    const savedAt = new Date(2026, 11, 30, 19, 2).toISOString();

    expect(keptPantryLabel(savedAt)).toBe('placard gardé mer. 30 à 19:02');
  });
});

describe('parsePantryQuantity', () => {
  it.each([
    ['2', 2],
    [' 1,5 ', 1.5],
    ['0.25', 0.25],
    ['', null],
    ['  ', null],
  ])('« %s » : %o', (text, quantity) => {
    expect(parsePantryQuantity(text)).toBe(quantity);
  });

  it.each(['0', '-1', 'deux', '1,5,2', '1000000'])('« %s » n’est pas une quantité', (text) => {
    expect(parsePantryQuantity(text)).toBeUndefined();
  });
});

describe('steppedQuantity', () => {
  it.each([
    [2, 1, 3],
    [2, -1, 1],
    [1, -1, 0],
    [0.5, -1, 0],
    [1.5, 1, 2.5],
    [null, 1, 1],
  ])('%o %o : %o', (quantity, step, next) => {
    expect(steppedQuantity(quantity, step)).toBe(next);
  });
});

describe('pantryDueChoices', () => {
  it('propose demain, dans 3 jours et dans une semaine', () => {
    expect(pantryDueChoices(TODAY)).toEqual([
      { label: 'Demain', day: '2026-12-31' },
      { label: 'Dans 3 j', day: '2027-01-02' },
      { label: 'Dans 1 sem.', day: '2027-01-06' },
    ]);
  });
});
