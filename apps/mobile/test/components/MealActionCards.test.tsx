import type { Action, MealPlanLine } from '@murphy/shared';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ActionCards } from '../../src/components/ActionCards';
import type { ActionCardHandlers, ActionOutcome } from '../../src/state/actionCard';
import { ACTION_ID } from '../fakeServer';
import { planAction, planCard, planLine, planRecipe } from '../mealsFixtures';
import { saveCard } from '../recipesFixtures';

function fakeHandlers() {
  const ok = (): Promise<ActionOutcome> => Promise.resolve({ ok: true });
  return {
    confirm: jest.fn<Promise<ActionOutcome>, [string]>(ok),
    cancel: jest.fn<Promise<ActionOutcome>, [string]>(ok),
    edit: jest.fn<Promise<ActionOutcome>, Parameters<ActionCardHandlers['edit']>>(ok),
    review: jest.fn<Promise<ActionOutcome>, [string]>(ok),
  };
}

function Phone({ children }: { children: ReactNode }) {
  return (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 320, height: 640 },
        insets: { top: 24, bottom: 16, left: 0, right: 0 },
      }}
    >
      {children}
    </SafeAreaProvider>
  );
}

async function renderCards(actions: readonly Action[], handlers = fakeHandlers()) {
  await render(<ActionCards actions={actions} handlers={handlers} />, { wrapper: Phone });
  return handlers;
}

/** The texts of a line are said by its name: hidden from screen readers. */
const HIDDEN_TOO = { includeHiddenElements: true };

/** The names of the buttons of the card, in order. */
function buttonNames(): string[] {
  return within(screen.getByTestId('action-card'))
    .getAllByRole('button')
    .map((element) => element.props['accessibilityLabel'] as string);
}

const PESTO = planLine('2027-01-04', 'dinner', planRecipe(1, 'Pâtes au pesto', 15));
const SOUP = planLine('2027-01-05', 'dinner', planRecipe(2, 'Soupe de potiron', 40, 4), {
  replaces: { kind: 'text', title: 'Resto' },
});
const LEFTOVERS = planLine('2027-01-06', 'lunch', {
  kind: 'leftovers',
  of: { date: '2027-01-05', meal: 'dinner' },
  title: 'Soupe de potiron',
  servings: 2,
});
const KALE = planLine('2027-01-06', 'dinner', {
  kind: 'newRecipe',
  recipe: { ...saveCard().recipe, title: 'Poêlée de chou kale au chorizo' },
  servings: 2,
});

/** Seven lines: the five the card shows, and two more. */
const WEEK: MealPlanLine[] = [
  PESTO,
  SOUP,
  LEFTOVERS,
  KALE,
  planLine('2027-01-07', 'dinner', planRecipe(3, 'Omelette', 10)),
  planLine('2027-01-09', 'lunch', planRecipe(4, 'Quiche', 50)),
  planLine('2027-01-10', 'dinner', { kind: 'text', text: 'Resto' }),
];

describe('carte « Remplir la semaine du … ? » (#602)', () => {
  it('la maquette : une ligne cochée par case, l’étincelle, « remplace : … », puis « Remplir N cases », « Voir tout » et « Non »', async () => {
    await renderCards([planAction(planCard([PESTO, SOUP, LEFTOVERS, KALE]))]);

    expect(
      screen.getByRole('header', { name: 'Remplir la semaine du 4 janv. ?' }),
    ).toBeOnTheScreen();
    const lines = within(screen.getByTestId('action-card')).getAllByRole('checkbox');
    expect(lines.map((line) => line.props['accessibilityLabel'] as string)).toEqual([
      'Lundi 4 soir : Pâtes au pesto, 15 min · 2 parts',
      'Mardi 5 soir : Soupe de potiron, 40 min · 4 parts · remplace : Resto',
      'Mercredi 6 midi : Restes : Soupe de potiron, 2 parts',
      'Mercredi 6 soir : Poêlée de chou kale au chorizo, nouvelle · 20 min · 2 parts',
    ]);
    expect(
      lines.every(
        (line) =>
          (line.props['accessibilityState'] as { checked?: boolean } | undefined)?.checked === true,
      ),
    ).toBe(true);
    // Dits par le nom de la ligne : cachés aux lecteurs d'écran.
    expect(screen.getByTestId('action-card-plan-new-4', HIDDEN_TOO)).toBeOnTheScreen();
    expect(screen.queryByTestId('action-card-plan-new-1', HIDDEN_TOO)).toBeNull();
    expect(screen.getByText('40 min · 4 parts · remplace : Resto', HIDDEN_TOO)).toBeOnTheScreen();
    expect(buttonNames()).toEqual(['Remplir 4 cases', 'Voir tout', 'Non']);
  });

  it('au-delà de cinq lignes : les cinq premières, puis « + 2 autres repas »', async () => {
    await renderCards([planAction(planCard(WEEK))]);

    expect(within(screen.getByTestId('action-card')).getAllByRole('checkbox')).toHaveLength(5);
    expect(screen.getByText('+ 2 autres repas')).toBeOnTheScreen();
    expect(buttonNames()[0]).toBe('Remplir 7 cases');
  });

  it('décocher une ligne envoie les arguments reçus avec `unchecked` (PATCH)', async () => {
    const card = planCard([PESTO, SOUP]);
    const action = planAction(card);
    const handlers = await renderCards([action]);

    await fireEvent.press(
      screen.getByRole('checkbox', { name: /^Mardi 5 soir : Soupe de potiron/u }),
    );

    expect(handlers.edit).toHaveBeenCalledWith(ACTION_ID, {
      ...action.args,
      unchecked: [{ date: '2027-01-05', meal: 'dinner' }],
    });
  });

  it('une ligne décochée par le serveur : sa case est vide, et le bouton compte les autres', async () => {
    await renderCards([planAction(planCard([PESTO, { ...SOUP, checked: false }]))]);

    expect(
      screen.getByRole('checkbox', { name: /^Mardi 5 soir/u }).props['accessibilityState'],
    ).toMatchObject({ checked: false });
    expect(buttonNames()[0]).toBe('Remplir 1 case');
  });

  it('plus aucune ligne cochée : pas de bouton « Remplir »', async () => {
    await renderCards([planAction(planCard([{ ...PESTO, checked: false }]))]);

    expect(buttonNames()).toEqual(['Voir tout', 'Non']);
  });

  it('pendant l’envoi d’une coche, les autres attendent', async () => {
    const handlers = fakeHandlers();
    handlers.edit.mockImplementation(() => new Promise<ActionOutcome>(() => undefined));
    await renderCards([planAction(planCard([PESTO, SOUP]))], handlers);

    await fireEvent.press(screen.getByRole('checkbox', { name: /^Lundi 4 soir/u }));
    await fireEvent.press(screen.getByRole('checkbox', { name: /^Mardi 5 soir/u }));

    expect(handlers.edit).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('checkbox', { name: /^Mardi 5 soir/u }).props['accessibilityState'],
    ).toMatchObject({ disabled: true });
  });

  it('un refus du serveur s’affiche sur la carte', async () => {
    const handlers = fakeHandlers();
    handlers.edit.mockResolvedValue({ ok: false, message: 'La carte n’a pas pu changer.' });
    await renderCards([planAction(planCard([PESTO, SOUP]))], handlers);

    await fireEvent.press(screen.getByRole('checkbox', { name: /^Lundi 4 soir/u }));

    expect(screen.getByText('La carte n’a pas pu changer.')).toBeOnTheScreen();
  });

  it('« Remplir » confirme, « Non » annule', async () => {
    const handlers = await renderCards([planAction(planCard([PESTO]))]);

    await fireEvent.press(screen.getByRole('button', { name: 'Remplir 1 case' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Non' }));

    expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
    expect(handlers.cancel).toHaveBeenCalledWith(ACTION_ID);
  });

  it('« Voir tout » : toutes les lignes, à cocher aussi, et la recette nouvelle entière', async () => {
    const action = planAction(planCard(WEEK));
    const handlers = await renderCards([action]);

    await fireEvent.press(screen.getByRole('button', { name: 'Voir tout' }));

    // Un seul élément porte le nom de la feuille ; ses lignes, celui de son corps.
    expect(screen.getAllByTestId('meal-plan-sheet')).toHaveLength(1);
    const sheet = screen.getByTestId('meal-plan-sheet');
    expect(screen.getByTestId('meal-plan-sheet-body-plan-new-4', HIDDEN_TOO)).toBeOnTheScreen();
    expect(within(sheet).getAllByRole('checkbox')).toHaveLength(7);
    await fireEvent.press(within(sheet).getByRole('checkbox', { name: /^Dimanche 10 soir/u }));
    expect(handlers.edit).toHaveBeenCalledWith(ACTION_ID, {
      ...action.args,
      unchecked: [{ date: '2027-01-10', meal: 'dinner' }],
    });

    await fireEvent.press(
      within(sheet).getByRole('button', {
        name: 'Voir la recette Poêlée de chou kale au chorizo',
      }),
    );
    const whole = screen.getByTestId('recipe-whole-sheet');
    expect(
      within(whole).getByRole('header', { name: 'Poêlée de chou kale au chorizo' }),
    ).toBeOnTheScreen();
    await fireEvent.press(within(whole).getByRole('button', { name: 'Fermer' }));

    await fireEvent.press(within(sheet).getByRole('button', { name: 'Fermer' }));
    expect(screen.queryByTestId('meal-plan-sheet')).toBeNull();
  });

  it('le détail d’une carte faite ouvre aussi la recette nouvelle entière', async () => {
    await renderCards([planAction(planCard([PESTO, KALE]), { state: 'done' })]);

    await fireEvent.press(screen.getByTestId('action-line'));
    await fireEvent.press(
      within(screen.getByTestId('action-detail')).getByRole('button', {
        name: 'Voir la recette Poêlée de chou kale au chorizo',
      }),
    );

    const whole = screen.getByTestId('recipe-whole-sheet');
    expect(
      within(whole).getByRole('header', { name: 'Poêlée de chou kale au chorizo' }),
    ).toBeOnTheScreen();
    await fireEvent.press(within(whole).getByRole('button', { name: 'Fermer' }));
    expect(screen.queryByTestId('recipe-whole-sheet')).toBeNull();
  });

  it('faite : repliée sur le résultat du serveur, qui ouvre le détail des lignes', async () => {
    await renderCards([
      planAction(planCard([PESTO, SOUP]), {
        state: 'done',
        result: { label: '2 cases remplies' },
      }),
    ]);

    const line = screen.getByTestId('action-line');
    expect(line).toHaveTextContent(/2 cases remplies/u);
    await fireEvent.press(line);

    const detail = screen.getByTestId('action-detail');
    expect(within(detail).getByText('Pâtes au pesto')).toBeOnTheScreen();
    // Sans case à cocher, la ligne dit encore son jour aux lecteurs d'écran.
    expect(
      within(detail).getByLabelText('Lundi 4 soir : Pâtes au pesto, 15 min · 2 parts'),
    ).toBeOnTheScreen();
    // Décidée, la carte ne se coche plus.
    expect(within(detail).queryAllByRole('checkbox')).toEqual([]);
  });

  it('changée depuis la carte : « Revoir »', async () => {
    await renderCards([planAction(planCard([PESTO]), { state: 'failed', failure: 'changed' })]);

    expect(screen.getByText('La semaine a changé depuis la proposition.')).toBeOnTheScreen();
    expect(buttonNames()).toEqual(['Revoir', 'Voir tout', 'Non']);
  });

  it('une proposition qui n’est plus valable : pas de « Réessayer »', async () => {
    await renderCards([planAction(planCard([PESTO]), { state: 'failed', failure: 'gone' })]);

    expect(screen.getByText('Cette proposition n’est plus valable.')).toBeOnTheScreen();
    expect(buttonNames()).not.toContain('Réessayer');
  });
});
