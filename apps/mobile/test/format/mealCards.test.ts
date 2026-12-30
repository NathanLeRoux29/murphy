import type { MealToolResult } from '@murphy/shared';

import { shownMealCard } from '../../src/format/activity';
import {
  mealPlanArgs,
  mealPlanCard,
  mealPlanCheckedCount,
  mealPlanContent,
  mealPlanHeading,
  mealPlanLineLabel,
  mealPlanLineMeta,
  mealPlanLineTitle,
  mealPlanLineWhen,
  mealShownText,
} from '../../src/format/mealCards';
import { planAction, planCard, planLine, planRecipe } from '../mealsFixtures';
import { recipeAction, saveCard } from '../recipesFixtures';

const PESTO = planLine('2027-01-04', 'dinner', planRecipe(1, 'Pâtes au pesto', 15));
const SOUP = planLine('2027-01-05', 'dinner', planRecipe(2, 'Soupe de potiron', 40, 4));
const LEFTOVERS = planLine('2027-01-06', 'lunch', {
  kind: 'leftovers',
  of: { date: '2027-01-05', meal: 'dinner' },
  title: 'Soupe de potiron',
  servings: 2,
});
const KALE = planLine('2027-01-06', 'dinner', {
  kind: 'newRecipe',
  recipe: {
    ...saveCard().recipe,
    title: 'Poêlée de chou kale au chorizo',
    prepMinutes: 10,
    cookMinutes: 15,
  },
  servings: 2,
});
const RESTO = planLine(
  '2027-01-08',
  'dinner',
  { kind: 'text', text: 'Resto' },
  { replaces: { kind: 'recipe', title: 'Gratin dauphinois', servings: 4 } },
);

describe('mealPlanCard', () => {
  it('lit la carte « Remplir la semaine » d’une action, et rien d’une autre', () => {
    const card = planCard([PESTO]);
    expect(mealPlanCard(planAction(card))).toEqual(card);
    expect(mealPlanCard(recipeAction(saveCard()))).toBeNull();
  });
});

describe('mealPlanHeading', () => {
  it.each([
    ['2027-01-04', 'Remplir la semaine du 4 janv. ?'],
    ['2026-12-28', 'Remplir la semaine du 28 déc. ?'],
    ['2027-03-01', 'Remplir la semaine du 1er mars ?'],
  ])('la semaine du %s : « %s »', (start, heading) => {
    expect(mealPlanHeading(start)).toBe(heading);
  });
});

describe('les lignes de la carte', () => {
  it('le jour court et le repas', () => {
    expect(mealPlanLineWhen(PESTO)).toEqual({ day: 'Lun.', meal: 'soir' });
    expect(mealPlanLineWhen(LEFTOVERS)).toEqual({ day: 'Mer.', meal: 'midi' });
  });

  it.each([
    [PESTO, 'Pâtes au pesto'],
    [LEFTOVERS, 'Restes : Soupe de potiron'],
    [KALE, 'Poêlée de chou kale au chorizo'],
    [RESTO, 'Resto'],
  ])('le titre d’une ligne', (line, title) => {
    expect(mealPlanLineTitle(line.content)).toBe(title);
  });

  it.each([
    [PESTO, '15 min · 2 parts'],
    [SOUP, '40 min · 4 parts'],
    [LEFTOVERS, '2 parts'],
    [KALE, 'nouvelle · 25 min · 2 parts'],
    [RESTO, 'remplace : Gratin dauphinois'],
    [planLine('2027-01-04', 'lunch', planRecipe(3, 'Salade', null, 1)), '1 part'],
  ])('ce qu’une ligne dit sous son titre', (line, meta) => {
    expect(mealPlanLineMeta(line)).toBe(meta);
  });

  it('une ligne qui remplace une recette le dit après le reste', () => {
    const line = planLine('2027-01-04', 'dinner', planRecipe(1, 'Pâtes au pesto', 15), {
      replaces: { kind: 'leftovers', title: 'Curry', servings: 2 },
    });
    expect(mealPlanLineMeta(line)).toBe('15 min · 2 parts · remplace : Restes : Curry');
  });

  it('ce qu’un lecteur d’écran dit d’une ligne', () => {
    expect(mealPlanLineLabel(PESTO)).toBe('Lundi 4 soir : Pâtes au pesto, 15 min · 2 parts');
    expect(mealPlanLineLabel(KALE)).toBe(
      'Mercredi 6 soir : Poêlée de chou kale au chorizo, nouvelle · 25 min · 2 parts',
    );
  });
});

describe('mealPlanCheckedCount', () => {
  it('compte les lignes cochées', () => {
    expect(mealPlanCheckedCount(planCard([PESTO, { ...SOUP, checked: false }, LEFTOVERS]))).toBe(2);
  });
});

describe('mealPlanArgs', () => {
  it('décocher une ligne : les arguments reçus, `unchecked` portant les lignes décochées', () => {
    const card = planCard([PESTO, SOUP, LEFTOVERS]);
    const action = planAction(card);
    expect(mealPlanArgs(action, card, SOUP)).toEqual({
      ...action.args,
      unchecked: [{ date: '2027-01-05', meal: 'dinner' }],
    });
  });

  it('recocher une ligne la retire de `unchecked`, qui disparaît vide', () => {
    const card = planCard([PESTO, { ...SOUP, checked: false }]);
    const action = planAction(card);
    const args = mealPlanArgs(action, card, card.lines[1] ?? SOUP);
    expect(args).toEqual({ start: action.args['start'], slots: action.args['slots'] });
    expect('unchecked' in args).toBe(false);
  });

  it('garde les autres lignes décochées, dans l’ordre de la carte', () => {
    const card = planCard([{ ...PESTO, checked: false }, SOUP, LEFTOVERS]);
    expect(mealPlanArgs(planAction(card), card, LEFTOVERS)['unchecked']).toEqual([
      { date: '2027-01-04', meal: 'dinner' },
      { date: '2027-01-06', meal: 'lunch' },
    ]);
  });
});

describe('mealPlanContent', () => {
  const card = planCard([PESTO, SOUP, { ...LEFTOVERS, checked: false }]);

  it('en attente : « Remplir N cases », « Non », sans ligne repliée', () => {
    const content = mealPlanContent(planAction(card), card);
    expect(content.heading).toBe('Remplir la semaine du 4 janv. ?');
    expect(content.headerLabel).toBe('Remplir la semaine du 4 janv. ?');
    expect(content.confirmLabel).toBe('Remplir 2 cases');
    expect(content.cancelLabel).toBe('Non');
    expect(content.line).toBeNull();
    expect(content.announcement).toBeNull();
  });

  it('une seule case : « Remplir 1 case »', () => {
    const one = planCard([PESTO]);
    expect(mealPlanContent(planAction(one), one).confirmLabel).toBe('Remplir 1 case');
  });

  it('faite : la ligne dit le résultat du serveur, et la semaine', () => {
    const done = planAction(card, {
      state: 'done',
      result: { label: '2 cases remplies, 1 recette ajoutée au carnet' },
    });
    const content = mealPlanContent(done, card);
    expect(content.line).toEqual({
      mark: 'done',
      lead: '2 cases remplies, 1 recette ajoutée au carnet',
      label: '2 cases remplies, 1 recette ajoutée au carnet : semaine du 4 janv. Ouvrir le détail',
    });
    expect(content.lineTitle).toBe('Semaine du 4 janv.');
    expect(content.announcement).toBe('2 cases remplies, 1 recette ajoutée au carnet');
  });

  it('faite : un point avant « Ouvrir le détail », même sans mois abrégé', () => {
    const march = { ...card, start: '2027-03-01' };
    const content = mealPlanContent(planAction(march, { state: 'done' }), march);
    expect(content.line?.label).toBe('Semaine remplie : semaine du 1er mars. Ouvrir le détail');
  });

  it('refusée : « Pas remplie »', () => {
    const content = mealPlanContent(planAction(card, { state: 'cancelled' }), card);
    expect(content.line?.lead).toBe('Pas remplie');
    expect(content.announcement).toBe('Pas remplie');
    expect(content.cancelledText).toBe('Tu as gardé la semaine telle quelle.');
  });

  it('changée depuis la carte : le dit, pour « Revoir »', () => {
    const content = mealPlanContent(
      planAction(card, { state: 'failed', failure: 'changed' }),
      card,
    );
    expect(content.failedText).toBe('La semaine a changé depuis la proposition.');
    expect(content.reviewNote).toBe('Refaite avec la semaine telle qu’elle est maintenant.');
  });

  it('un autre échec : la proposition est gardée', () => {
    const content = mealPlanContent(planAction(card, { state: 'failed' }), card);
    expect(content.failedText).toBe('La semaine n’a pas été remplie. Ta proposition est gardée.');
    expect(content.failedAnnouncement).toBe('La semaine n’a pas été remplie, réessaie.');
    expect(content.final).toBeUndefined();
  });

  it('une proposition qui n’est plus valable, un refus du serveur : définitifs, sans « Réessayer »', () => {
    const gone = mealPlanContent(planAction(card, { state: 'failed', failure: 'gone' }), card);
    expect(gone.failedText).toBe('Cette proposition n’est plus valable.');
    expect(gone.failedAnnouncement).toBe('Cette proposition n’est plus valable');
    expect(gone.final).toBe(true);

    const refused = mealPlanContent(
      planAction(card, { state: 'failed', failure: 'refused' }),
      card,
    );
    expect(refused.failedText).toBe('Le serveur a refusé de remplir la semaine.');
    expect(refused.final).toBe(true);

    const changed = mealPlanContent(
      planAction(card, { state: 'failed', failure: 'changed' }),
      card,
    );
    expect(changed.final).toBeUndefined();
  });
});

describe('mealShownText', () => {
  it.each([
    [null, '(rien)'],
    [
      { kind: 'recipe', title: 'Gratin dauphinois', servings: 4 } as const,
      'Gratin dauphinois, 4 parts',
    ],
    [
      { kind: 'leftovers', title: 'Gratin dauphinois', servings: 1 } as const,
      'Restes : Gratin dauphinois, 1 part',
    ],
    [{ kind: 'text', title: 'Resto' } as const, 'Resto'],
  ])('ce qu’une case montre', (shown, text) => {
    expect(mealShownText(shown)).toBe(text);
  });
});

describe('shownMealCard', () => {
  const changed: MealToolResult = {
    action: 'changed',
    date: '2027-01-05',
    meal: 'dinner',
    before: null,
    after: { kind: 'text', title: 'Resto' },
  };
  const shopping = (needs: number): MealToolResult => ({
    action: 'shopping',
    start: '2027-01-04',
    from: '2027-01-04',
    meals: 5,
    needs,
  });

  it('une case changée et des courses à faire deviennent des cartes', () => {
    expect(shownMealCard(changed)).toEqual(changed);
    expect(shownMealCard(shopping(9))).toEqual(shopping(9));
  });

  it('rien à acheter, ou pas de carte : la bulle reste', () => {
    expect(shownMealCard(shopping(0))).toBeNull();
    expect(shownMealCard(undefined)).toBeNull();
  });
});
