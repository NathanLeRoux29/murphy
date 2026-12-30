import {
  firstMealWeek,
  hasLeftovers,
  leftoversCandidates,
  leftoversChoiceLabel,
  leftoversGoneLabel,
  leftoversHint,
  leftoversNote,
  leftoversOfLabel,
  mealDayLabel,
  mealSlotLabel,
  mealWeekLabel,
  proposeWeekMessage,
  shoppingHeadLabel,
  slotSheetTitle,
  slotTitle,
  tonightLabel,
  weekRangeWords,
} from '../../src/format/meals';
import { leftoversSlot, recipeSlot, textSlot } from '../mealsFixtures';
import { recipe } from '../recipesFixtures';

const CURRY = recipe(1, { title: 'Curry de poulet' });
const GRATIN = recipe(2, { title: 'Gratin dauphinois' });

/** The week of the mockup: Monday 28 December 2026 to Sunday 3 January 2027. */
const START = '2026-12-28';

describe('mealWeekLabel', () => {
  it.each([
    ['2026-12-28', 'Cette semaine · 28 déc. – 3 janv.'],
    ['2027-01-04', 'Semaine prochaine · 4 – 10 janv.'],
    ['2026-12-21', 'Semaine dernière · 21 – 27 déc.'],
    ['2026-11-30', '30 nov. – 6 déc.'],
  ])('la semaine du %s : « %s »', (start, label) => {
    expect(mealWeekLabel(start, START)).toBe(label);
  });
});

describe('mealDayLabel', () => {
  it('donne le jour court et sa date', () => {
    expect(mealDayLabel('2026-12-29')).toEqual({ weekday: 'Mar.', date: '29' });
    expect(mealDayLabel('2027-01-03')).toEqual({ weekday: 'Dim.', date: '3' });
  });
});

describe('slotSheetTitle', () => {
  it('dit le jour, sa date et le repas', () => {
    expect(slotSheetTitle('2026-12-29', 'dinner')).toBe('Mardi 29 · soir');
    expect(slotSheetTitle('2027-01-01', 'lunch')).toBe('Vendredi 1er · midi');
  });
});

describe('slotTitle', () => {
  it('donne la recette, le texte, ou les restes', () => {
    const curry = recipeSlot(1, '2026-12-29', 'dinner', CURRY);

    expect(slotTitle(curry)).toBe('Curry de poulet');
    expect(slotTitle(textSlot(2, '2026-12-29', 'lunch', 'Cantine'))).toBe('Cantine');
    expect(slotTitle(leftoversSlot(3, '2026-12-30', 'lunch', curry))).toBe(
      'Restes : Curry de poulet',
    );
  });
});

describe('mealSlotLabel', () => {
  it('dit la case aux lecteurs d’écran', () => {
    const curry = recipeSlot(1, '2026-12-29', 'dinner', CURRY, 2, 2);

    expect(mealSlotLabel('2026-12-29', 'dinner', curry)).toBe(
      'Mardi 29, soir : Curry de poulet, 4 parts',
    );
    expect(
      mealSlotLabel('2026-12-29', 'lunch', textSlot(2, '2026-12-29', 'lunch', 'Cantine')),
    ).toBe('Mardi 29, midi : Cantine');
    expect(
      mealSlotLabel('2026-12-30', 'lunch', leftoversSlot(3, '2026-12-30', 'lunch', curry)),
    ).toBe('Mercredi 30, midi : Restes : Curry de poulet, 2 parts');
    expect(mealSlotLabel('2026-12-31', 'lunch', null)).toBe('Jeudi 31, midi : rien de prévu');
  });
});

describe('tonightLabel', () => {
  it('dit le repas du soir prévu aujourd’hui, court', () => {
    const slots = [
      recipeSlot(1, '2026-12-29', 'lunch', GRATIN),
      recipeSlot(
        2,
        '2026-12-29',
        'dinner',
        recipe(3, { title: 'Curry de poulet au lait de coco' }),
      ),
    ];

    expect(tonightLabel(slots, '2026-12-29')).toBe('ce soir : Curry de poulet au lait…');
  });

  it('dit un texte ou des restes', () => {
    const gratin = recipeSlot(1, '2026-12-28', 'dinner', GRATIN);

    expect(tonightLabel([textSlot(2, '2026-12-29', 'dinner', 'Resto')], '2026-12-29')).toBe(
      'ce soir : Resto',
    );
    expect(tonightLabel([leftoversSlot(3, '2026-12-29', 'dinner', gratin)], '2026-12-29')).toBe(
      'ce soir : restes de Gratin dauphinois',
    );
  });

  it('ne dit rien sans repas ce soir', () => {
    expect(tonightLabel([recipeSlot(1, '2026-12-29', 'lunch', CURRY)], '2026-12-29')).toBeNull();
    expect(tonightLabel([recipeSlot(1, '2026-12-28', 'dinner', CURRY)], '2026-12-29')).toBeNull();
  });
});

describe('leftoversCandidates', () => {
  it('propose les repas des 3 jours d’avant et le midi pour le soir, les plus proches d’abord', () => {
    const tooFar = recipeSlot(1, '2026-12-25', 'dinner', CURRY);
    const monday = recipeSlot(2, '2026-12-28', 'dinner', GRATIN);
    const tuesday = textSlot(3, '2026-12-29', 'lunch', 'Pizza');
    const already = leftoversSlot(4, '2026-12-29', 'dinner', monday);
    const later = recipeSlot(5, '2026-12-31', 'lunch', CURRY);
    const slots = [tooFar, monday, tuesday, already, later];

    expect(leftoversCandidates(slots, '2026-12-30', 'lunch')).toEqual([tuesday, monday]);
    expect(leftoversCandidates(slots, '2026-12-29', 'dinner')).toEqual([tuesday, monday]);
    expect(leftoversCandidates(slots, '2026-12-29', 'lunch')).toEqual([monday]);
  });
});

describe('leftoversHint', () => {
  it('dit les parts ajoutées au repas d’origine', () => {
    const curry = recipeSlot(1, '2026-12-29', 'dinner', CURRY, 2);

    expect(leftoversHint(curry, 2)).toBe(
      'Rien de plus dans les courses : Curry de poulet (mardi soir) passe de 2 à 4 parts.',
    );
  });

  it('pour un repas sans recette, rien de plus dans les courses', () => {
    expect(leftoversHint(textSlot(2, '2026-12-29', 'lunch', 'Pizza'), 2)).toBe(
      'Rien de plus dans les courses.',
    );
  });
});

describe('leftoversNote', () => {
  it('dit les repas qui prennent les restes', () => {
    const curry = recipeSlot(1, '2026-12-29', 'dinner', CURRY, 2, 3);
    const slots = [
      curry,
      leftoversSlot(2, '2026-12-30', 'lunch', curry, 2),
      leftoversSlot(3, '2026-12-31', 'lunch', curry, 1),
    ];

    expect(leftoversNote(curry, slots)).toBe(
      '3 parts serviront aux restes de mercredi midi et jeudi midi : tu cuisines 5 parts.',
    );
  });

  it('dit les parts des restes d’une autre semaine', () => {
    const curry = recipeSlot(1, '2027-01-03', 'dinner', CURRY, 2, 1);

    expect(leftoversNote(curry, [curry])).toBe('1 part servira aux restes : tu cuisines 3 parts.');
  });

  it('ne dit rien sans restes', () => {
    const curry = recipeSlot(1, '2026-12-29', 'dinner', CURRY, 2);

    expect(leftoversNote(curry, [curry])).toBeNull();
  });
});

describe('proposeWeekMessage', () => {
  it('demande la semaine à Murphy', () => {
    expect(proposeWeekMessage('2027-01-04')).toBe('Prépare-moi la semaine du lundi 4 janvier.');
    expect(proposeWeekMessage('2027-02-01')).toBe('Prépare-moi la semaine du lundi 1er février.');
  });
});

describe('leftoversChoiceLabel', () => {
  it('nomme un repas d’où viennent des restes', () => {
    expect(leftoversChoiceLabel(recipeSlot(1, '2026-12-29', 'dinner', CURRY))).toBe(
      'Curry de poulet · mardi soir',
    );
    expect(leftoversChoiceLabel(textSlot(2, '2026-12-28', 'lunch', 'Pizza'))).toBe(
      'Pizza · lundi midi',
    );
  });
});

describe('leftoversGoneLabel', () => {
  it('dit les restes qui partent avec la case', () => {
    const curry = recipeSlot(1, '2026-12-29', 'dinner', CURRY, 2, 2);
    const slots = [curry, leftoversSlot(2, '2026-12-30', 'lunch', curry)];

    expect(leftoversGoneLabel(curry, slots)).toBe('Ses restes de mercredi midi partiront aussi.');
    expect(leftoversGoneLabel(curry, [curry])).toBe('Ses restes partiront aussi.');
  });
});

describe('hasLeftovers', () => {
  it('voit les parts gardées ou une case qui prend les restes', () => {
    const curry = recipeSlot(1, '2026-12-29', 'dinner', CURRY, 2, 2);
    const pizza = textSlot(2, '2026-12-29', 'lunch', 'Pizza');
    const plain = recipeSlot(3, '2026-12-30', 'dinner', GRATIN);

    expect(hasLeftovers(curry, [])).toBe(true);
    expect(hasLeftovers(pizza, [leftoversSlot(4, '2026-12-29', 'dinner', pizza)])).toBe(true);
    expect(hasLeftovers(plain, [plain])).toBe(false);
  });
});

describe('leftoversOfLabel', () => {
  it('dit d’où viennent les restes d’une case', () => {
    const curry = recipeSlot(1, '2026-12-29', 'dinner', CURRY);
    const leftovers = leftoversSlot(2, '2026-12-30', 'lunch', curry);

    expect(leftovers.leftoversOf).not.toBeNull();
    if (leftovers.leftoversOf === null) return;
    expect(leftoversOfLabel(leftovers.leftoversOf)).toBe('Restes de Curry de poulet · mardi soir');
  });
});

describe('firstMealWeek', () => {
  it('donne la première semaine entièrement modifiable, à 400 jours au plus', () => {
    // 400 jours avant le mardi 29 décembre 2026 : le lundi 24 novembre 2025, gardé.
    expect(firstMealWeek('2026-12-29')).toBe('2025-11-24');
    // 400 jours avant le lundi 29 novembre 2027 : le dimanche 25 octobre 2026 ; sa semaine
    // commence trop tôt, la première est celle du lundi 26.
    expect(firstMealWeek('2027-11-29')).toBe('2026-10-26');
  });
});

describe('weekRangeWords', () => {
  it.each([
    ['2027-01-04', '4 au 10 janvier'],
    ['2026-12-28', '28 décembre au 3 janvier'],
    ['2027-03-01', '1er au 7 mars'],
  ])('la semaine du %s : « %s »', (start, words) => {
    expect(weekRangeWords(start)).toBe(words);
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
