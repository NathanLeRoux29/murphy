import type { Action } from '@murphy/shared';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { StyleSheet, type ViewStyle } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ActionCards } from '../../src/components/ActionCards';
import type { ActionCardHandlers, ActionOutcome } from '../../src/state/actionCard';
import { colors } from '../../src/theme';
import { ACTION_ID } from '../fakeServer';
import { deleteCard, duplicateOf, recipeAction, recipeId, saveCard } from '../recipesFixtures';

function fakeHandlers() {
  const ok = (): Promise<ActionOutcome> => Promise.resolve({ ok: true });
  return {
    confirm: jest.fn<Promise<ActionOutcome>, [string]>(ok),
    cancel: jest.fn<Promise<ActionOutcome>, [string]>(ok),
    edit: jest.fn<Promise<ActionOutcome>, Parameters<ActionCardHandlers['edit']>>(ok),
    review: jest.fn<Promise<ActionOutcome>, [string]>(ok),
  };
}

/** A phone with a status bar and a gesture bar: the panels need their sizes. */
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

async function renderCards(actions: readonly Action[]) {
  const handlers = fakeHandlers();
  const onOpenRecipe = jest.fn<undefined, [string]>();
  await render(<ActionCards actions={actions} handlers={handlers} onOpenRecipe={onOpenRecipe} />, {
    wrapper: Phone,
  });
  return { handlers, onOpenRecipe };
}

/** The title of the recipe is said by the heading of the card: hidden from screen readers. */
const HIDDEN_TOO = { includeHiddenElements: true };

/** The names of the buttons of the card, in order. */
function buttonNames(): string[] {
  return within(screen.getByTestId('action-card'))
    .getAllByRole('button')
    .map((element) => element.props['accessibilityLabel'] as string);
}

const KEPT_ID = recipeId(42);

describe('carte « Garder dans le carnet ? » (#587)', () => {
  it('la maquette : la mini-fiche, puis « Garder », « Voir tout » et « Non »', async () => {
    await renderCards([recipeAction(saveCard())]);

    const card = screen.getByTestId('action-card');
    expect(
      screen.getByRole('header', {
        name: 'Garder dans le carnet ? : Poulet sauté au citron et au miel',
      }),
    ).toBeOnTheScreen();
    expect(
      within(card).getByText('Poulet sauté au citron et au miel', HIDDEN_TOO),
    ).toBeOnTheScreen();
    // Déjà dit par l'en-tête : le lecteur d'écran ne le relit pas.
    expect(within(card).queryByText('Poulet sauté au citron et au miel')).toBeNull();
    expect(within(card).getByText('20 min · 2 parts · Plat')).toBeOnTheScreen();
    expect(screen.getByTestId('action-card-recipe-mini')).toHaveTextContent(
      'Ingrédients : 300 g poulet, 1 citron, 2 c. à s. miel, 1 gousse ail… 4 étapes',
    );
    expect(buttonNames()).toEqual(['Garder', 'Voir tout', 'Non']);
  });

  it('« Garder » confirme, « Non » annule', async () => {
    const { handlers } = await renderCards([recipeAction(saveCard())]);

    await fireEvent.press(screen.getByRole('button', { name: 'Garder' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Non' }));

    expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
    expect(handlers.cancel).toHaveBeenCalledWith(ACTION_ID);
  });

  it('« Voir tout » montre la recette entière dans une feuille, que « Fermer » referme', async () => {
    await renderCards([recipeAction(saveCard())]);

    await fireEvent.press(screen.getByRole('button', { name: 'Voir tout' }));

    const sheet = screen.getByTestId('recipe-whole-sheet');
    expect(
      within(sheet).getByRole('header', { name: 'Poulet sauté au citron et au miel' }),
    ).toBeOnTheScreen();
    expect(
      within(sheet).getByText('10 min + 10 min de cuisson · 2 parts · Plat'),
    ).toBeOnTheScreen();
    // Tous les ingrédients, le cinquième compris, avec son détail.
    expect(within(sheet).getByText('sel, poivre · ?')).toBeOnTheScreen();
    expect(within(sheet).getByText('300 g')).toBeOnTheScreen();
    // Toutes les étapes, numérotées, avec leur durée.
    expect(within(sheet).getByText('Laisser réduire 3 min.')).toBeOnTheScreen();
    expect(within(sheet).getByText('4')).toBeOnTheScreen();
    expect(within(sheet).getByText('5 min')).toBeOnTheScreen();

    await fireEvent.press(within(sheet).getByRole('button', { name: 'Fermer' }));
    expect(screen.queryByTestId('recipe-whole-sheet')).toBeNull();
  });

  it('l’avertissement d’une recette lue sur une photo, et d’une page mise en forme', async () => {
    await renderCards([recipeAction(saveCard({ warning: 'photo' }))]);
    expect(
      screen.getByText('Lue sur une photo : vérifie les quantités avec « Voir tout ».'),
    ).toBeOnTheScreen();

    await renderCards([recipeAction(saveCard({ warning: 'page' }))]);
    expect(
      screen.getByText(
        'Mise en forme par Murphy à partir du texte de la page : vérifie avec « Voir tout ».',
      ),
    ).toBeOnTheScreen();
  });

  it('le texte venu d’une page est montré tel quel, jamais lu comme du balisage', async () => {
    const card = saveCard();
    const title = '**Tarte** <b>aux</b> [pommes](https://exemple.fr)';
    await renderCards([recipeAction({ ...card, recipe: { ...card.recipe, title } })]);

    expect(
      within(screen.getByTestId('action-card')).getByText(title, HIDDEN_TOO),
    ).toBeOnTheScreen();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('gardée : la ligne « Gardée dans le carnet », qui ouvre la recette', async () => {
    const { onOpenRecipe } = await renderCards([
      recipeAction(saveCard(), {
        state: 'done',
        result: { label: 'Gardée dans le carnet', recipeId: KEPT_ID },
      }),
    ]);

    const line = screen.getByRole('button', {
      name: 'Gardée dans le carnet : Poulet sauté au citron et au miel. Ouvrir la recette',
    });
    expect(within(line).getByText('Gardée dans le carnet')).toBeOnTheScreen();
    await fireEvent.press(line);

    expect(onOpenRecipe).toHaveBeenCalledWith(KEPT_ID);
    expect(screen.queryByTestId('action-detail')).toBeNull();
  });
});

describe('carte « Déjà dans le carnet » (#587)', () => {
  it('la maquette : la recette déjà là, « Ouvrir » et « Garder une copie »', async () => {
    await renderCards([recipeAction(saveCard({ duplicate: duplicateOf() }))]);

    const card = screen.getByTestId('action-card');
    expect(
      screen.getByRole('header', { name: 'Déjà dans le carnet : Gratin dauphinois' }),
    ).toBeOnTheScreen();
    expect(within(card).getByText('Gratin dauphinois', HIDDEN_TOO)).toBeOnTheScreen();
    expect(within(card).getByText('gardée le 12 déc. · même adresse')).toBeOnTheScreen();
    expect(buttonNames()).toEqual(['Ouvrir', 'Garder une copie', 'Non']);
  });

  it('garde l’avertissement d’une recette lue sur une photo', async () => {
    await renderCards([recipeAction(saveCard({ duplicate: duplicateOf(), warning: 'photo' }))]);

    expect(
      within(screen.getByTestId('action-card')).getByText(
        'Lue sur une photo : vérifie les quantités avec « Voir tout ».',
      ),
    ).toBeOnTheScreen();
  });

  it('« Ouvrir » ouvre la recette déjà là ; « Garder une copie » confirme', async () => {
    const { handlers, onOpenRecipe } = await renderCards([
      recipeAction(saveCard({ duplicate: duplicateOf() })),
    ]);

    await fireEvent.press(screen.getByRole('button', { name: 'Ouvrir' }));
    expect(onOpenRecipe).toHaveBeenCalledWith(recipeId(7));

    await fireEvent.press(screen.getByRole('button', { name: 'Garder une copie' }));
    expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
  });
});

describe('carte « Supprimer du carnet ? » (#587)', () => {
  it('la maquette : en rouge, la recette, « Supprimer » et « Annuler »', async () => {
    await renderCards([recipeAction(deleteCard())]);

    const card = screen.getByTestId('action-card');
    expect(
      screen.getByRole('header', { name: 'Supprimer du carnet ? : Gâteau au yaourt de mamie' }),
    ).toBeOnTheScreen();
    expect(within(card).getByText('Gâteau au yaourt de mamie', HIDDEN_TOO)).toBeOnTheScreen();
    expect(within(card).getByText('Dessert · gardée le 3 déc.')).toBeOnTheScreen();
    expect(within(card).getByText('C’est définitif : la recette sera effacée.')).toBeOnTheScreen();
    expect(buttonNames()).toEqual(['Supprimer', 'Annuler']);
    const border = StyleSheet.flatten(card.props['style'] as ViewStyle)?.borderColor;
    expect(border).toBe(colors.dangerBorder);
  });

  it('supprimée : la ligne ouvre le détail, avec la recette', async () => {
    await renderCards([
      recipeAction(deleteCard(), { state: 'done', result: { label: 'Supprimée du carnet' } }),
    ]);

    await fireEvent.press(
      screen.getByRole('button', {
        name: 'Supprimée du carnet : Gâteau au yaourt de mamie. Ouvrir le détail',
      }),
    );

    const detail = screen.getByTestId('action-detail');
    expect(within(detail).getByText('Gâteau au yaourt de mamie')).toBeOnTheScreen();
    expect(within(detail).getByText('Supprimée du carnet')).toBeOnTheScreen();
  });
});
