import type { MealToolResult } from '@murphy/shared';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { router } from 'expo-router';

import { MealCards } from '../../src/components/MealCards';

const CHANGED: MealToolResult = {
  action: 'changed',
  date: '2027-01-05',
  meal: 'dinner',
  before: { kind: 'recipe', title: 'Soupe de potiron', servings: 4 },
  after: { kind: 'recipe', title: 'Gratin dauphinois', servings: 4 },
};

const SHOPPING: MealToolResult = {
  action: 'shopping',
  start: '2027-01-04',
  from: '2027-01-06',
  meals: 5,
  needs: 9,
};

async function renderCards(cards: { label: string; card: MealToolResult }[]) {
  const onOpenWeek = jest.fn<undefined, []>();
  const onShopping = jest.fn<undefined, [string]>();
  await render(<MealCards cards={cards} onOpenWeek={onOpenWeek} onShopping={onShopping} />);
  return { onOpenWeek, onShopping };
}

describe('cartes de la semaine sous la réponse (#602)', () => {
  it('une case changée : sa bulle, qui s’ouvre sur avant et après, et « Voir la semaine »', async () => {
    const { onOpenWeek } = await renderCards([
      { label: 'a mis « Gratin dauphinois » mardi soir', card: CHANGED },
    ]);

    const bubble = screen.getByRole('button', {
      name: 'A mis « Gratin dauphinois » mardi soir',
    });
    expect(bubble.props['accessibilityState']).toMatchObject({ expanded: false });
    expect(screen.queryByText('Avant')).toBeNull();

    await fireEvent.press(bubble);

    const card = screen.getByTestId('meal-change-1');
    expect(within(card).getByText('Avant')).toBeOnTheScreen();
    expect(within(card).getByText('Soupe de potiron, 4 parts')).toBeOnTheScreen();
    expect(within(card).getByText('Après')).toBeOnTheScreen();
    expect(within(card).getByText('Gratin dauphinois, 4 parts')).toBeOnTheScreen();
    await fireEvent.press(within(card).getByRole('button', { name: 'Voir la semaine' }));
    expect(onOpenWeek).toHaveBeenCalledTimes(1);
  });

  it('les mêmes parts changées, une case vidée : « (rien) » pour une case vide', async () => {
    await renderCards([
      {
        label: 'a vidé mercredi midi',
        card: {
          ...CHANGED,
          before: { kind: 'leftovers', title: 'Soupe de potiron', servings: 2 },
          after: null,
        },
      },
    ]);

    await fireEvent.press(screen.getByRole('button', { name: 'A vidé mercredi midi' }));

    expect(screen.getByText('Restes : Soupe de potiron, 2 parts')).toBeOnTheScreen();
    expect(screen.getByText('(rien)')).toBeOnTheScreen();
  });

  it('« Faire les courses » sous la réponse de `meals shopping` ouvre l’écran des courses de la semaine', async () => {
    const { onShopping } = await renderCards([{ label: 'a compté les courses', card: SHOPPING }]);

    await fireEvent.press(screen.getByRole('button', { name: 'Faire les courses' }));

    expect(onShopping).toHaveBeenCalledWith('2027-01-04');
  });

  it('par défaut, « Faire les courses » ouvre l’écran des courses (#601) au lundi de la semaine', async () => {
    const push = jest.spyOn(router, 'push').mockImplementation(() => undefined);
    try {
      await render(<MealCards cards={[{ label: 'a compté les courses', card: SHOPPING }]} />);

      await fireEvent.press(screen.getByRole('button', { name: 'Faire les courses' }));

      expect(push).toHaveBeenCalledWith({
        pathname: '/recipes/shopping',
        params: { start: '2027-01-04' },
      });
    } finally {
      push.mockRestore();
    }
  });

  it('sans carte, rien', async () => {
    await renderCards([]);
    expect(screen.queryByTestId('meal-cards')).toBeNull();
  });
});
