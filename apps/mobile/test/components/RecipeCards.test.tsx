import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { StyleSheet, type ViewStyle } from 'react-native';

import { RecipeCards, type RecipeCardItem } from '../../src/components/RecipeCards';
import { MIN_TOUCH } from '../../src/theme';
import { recipeId, recipeSummary } from '../recipesFixtures';

const FOUND: RecipeCardItem = {
  label: 'a cherché « courgette » dans ton carnet',
  card: {
    action: 'found',
    recipes: [
      recipeSummary(1, {
        title: 'Gratin de courgettes',
        prepMinutes: 15,
        cookMinutes: 25,
        rating: 4,
      }),
      recipeSummary(2, { title: 'Poêlée de courgettes', prepMinutes: 5, cookMinutes: 10 }),
    ],
  },
};

const UPDATED: RecipeCardItem = {
  label: 'a corrigé lait de coco : 20 cl → 25 cl',
  card: {
    action: 'updated',
    recipe: { id: recipeId(3), title: 'Curry de poulet au lait de coco' },
    change: {
      field: 'ingredient',
      position: 2,
      before: '20 cl lait de coco',
      after: '25 cl lait de coco',
    },
  },
};

async function renderCards(cards: readonly RecipeCardItem[]) {
  const onOpenRecipe = jest.fn<undefined, [string]>();
  await render(<RecipeCards cards={cards} onOpenRecipe={onOpenRecipe} />);
  return onOpenRecipe;
}

describe('les petites cartes d’une recherche dans le carnet (#587)', () => {
  it('la bulle, puis une petite carte par recette : titre, temps, étoiles', async () => {
    await renderCards([FOUND]);

    const found = screen.getByTestId('recipe-found-1');
    expect(within(found).getByText('A cherché « courgette » dans ton carnet')).toBeOnTheScreen();
    const [first, second, ...rest] = within(found).getAllByTestId('recipe-found-row');
    expect(rest).toEqual([]);
    expect(within(first ?? found).getByText('Gratin de courgettes')).toBeOnTheScreen();
    expect(within(first ?? found).getByText('40 min')).toBeOnTheScreen();
    // Sans étoiles, le type de plat, comme la page Cuisine.
    expect(within(second ?? found).getByText('Plat')).toBeOnTheScreen();
  });

  it('chaque petite carte se dit en entier et ouvre sa recette', async () => {
    const onOpenRecipe = await renderCards([FOUND]);

    const row = screen.getByRole('button', {
      name: 'Gratin de courgettes, 40 min, 4 parts, 4 étoiles sur 5',
    });
    await fireEvent.press(row);

    expect(onOpenRecipe).toHaveBeenCalledWith(recipeId(1));
  });

  it('une petite carte fait au moins la hauteur d’un doigt', async () => {
    await renderCards([FOUND]);

    const [row] = screen.getAllByTestId('recipe-found-row');
    const style = StyleSheet.flatten(row?.props['style'] as ViewStyle);
    expect(style?.minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
  });
});

describe('la bulle d’un petit changement dans le carnet (#587)', () => {
  it('dit quoi, et s’ouvre sur l’avant et l’après', async () => {
    await renderCards([UPDATED]);

    const bubble = screen.getByRole('button', { name: 'A corrigé lait de coco : 20 cl → 25 cl' });
    expect(bubble.props['accessibilityState']).toEqual({ expanded: false });
    expect(screen.queryByText('20 cl lait de coco')).toBeNull();

    await fireEvent.press(bubble);

    expect(bubble.props['accessibilityState']).toEqual({ expanded: true });
    const change = screen.getByTestId('recipe-change-1');
    expect(within(change).getByText('Avant')).toBeOnTheScreen();
    expect(within(change).getByText('20 cl lait de coco')).toBeOnTheScreen();
    expect(within(change).getByText('Après')).toBeOnTheScreen();
    expect(within(change).getByText('25 cl lait de coco')).toBeOnTheScreen();
  });

  it('« Voir la recette » ouvre la recette changée', async () => {
    const onOpenRecipe = await renderCards([UPDATED]);

    await fireEvent.press(screen.getByRole('button', { name: /^A corrigé/ }));
    await fireEvent.press(
      screen.getByRole('button', { name: 'Voir la recette Curry de poulet au lait de coco' }),
    );

    expect(onOpenRecipe).toHaveBeenCalledWith(recipeId(3));
  });

  it('ce qui n’était pas là : « (rien) »', async () => {
    await renderCards([
      {
        label: 'a noté sur « Curry »',
        card: {
          action: 'updated',
          recipe: { id: recipeId(3), title: 'Curry' },
          change: { field: 'note', position: null, before: null, after: 'Moins de curry' },
        },
      },
    ]);

    await fireEvent.press(screen.getByRole('button', { name: 'A noté sur « Curry »' }));

    expect(screen.getByText('(rien)')).toBeOnTheScreen();
    expect(screen.getByText('Moins de curry')).toBeOnTheScreen();
  });
});
