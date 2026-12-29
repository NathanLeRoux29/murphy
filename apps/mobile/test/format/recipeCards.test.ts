import { actionContent, deletesSomething } from '../../src/format/actionCard';
import {
  recipeActionCard,
  recipeChangeLines,
  recipeDeleteLine,
  recipeDuplicateLine,
  recipeMiniLine,
  recipeMiniParts,
  recipeWarningText,
} from '../../src/format/recipeCards';
import { shownRecipeCard } from '../../src/format/activity';
import { recipeSummaryLabel } from '../../src/format/recipes';
import { deleteCard, duplicateOf, recipeAction, recipeSummary, saveCard } from '../recipesFixtures';

const NOW = new Date(2026, 11, 29, 12);

describe('mini-fiche de la carte « Garder dans le carnet ? » (#587)', () => {
  it('le temps, les parts et le type de plat, comme la maquette', () => {
    expect(recipeMiniLine(saveCard().recipe)).toBe('20 min · 2 parts · Plat');
  });

  it('le site d’une recette venue d’un lien, et un temps inconnu laissé de côté', () => {
    const recipe = {
      ...saveCard().recipe,
      prepMinutes: null,
      cookMinutes: null,
      servings: 6,
      source: {
        kind: 'link' as const,
        url: 'https://exemple-recettes.fr/gratin',
        site: 'exemple-recettes.fr',
      },
    };
    expect(recipeMiniLine(recipe)).toBe('6 parts · Plat · exemple-recettes.fr');
  });

  it('les quatre premiers ingrédients, « … » s’il y en a d’autres, et le nombre d’étapes', () => {
    expect(recipeMiniParts(saveCard().recipe)).toEqual({
      ingredients: '300 g poulet, 1 citron, 2 c. à s. miel, 1 gousse ail…',
      steps: '4 étapes',
    });
  });

  it('sans « … » quand tout est montré ; « 1 étape » au singulier', () => {
    const recipe = {
      ...saveCard().recipe,
      ingredients: saveCard().recipe.ingredients.slice(0, 2),
      steps: saveCard().recipe.steps.slice(0, 1),
    };
    expect(recipeMiniParts(recipe)).toEqual({
      ingredients: '300 g poulet, 1 citron',
      steps: '1 étape',
    });
  });

  it('les avertissements de la maquette : lue sur une photo, mise en forme d’une page', () => {
    expect(recipeWarningText('photo')).toBe(
      'Lue sur une photo : vérifie les quantités avec « Voir tout ».',
    );
    expect(recipeWarningText('page')).toBe(
      'Mise en forme par Murphy à partir du texte de la page : vérifie avec « Voir tout ».',
    );
  });

  it('« Déjà dans le carnet » : le jour où elle a été gardée, et pourquoi', () => {
    expect(recipeDuplicateLine(duplicateOf(), NOW)).toBe('gardée le 12 déc. · même adresse');
    expect(recipeDuplicateLine(duplicateOf({ reason: 'title' }), NOW)).toBe(
      'gardée le 12 déc. · même titre',
    );
  });

  it('« Supprimer du carnet ? » : le type de plat et le jour où elle a été gardée', () => {
    expect(recipeDeleteLine(deleteCard().recipe, NOW)).toBe('Dessert · gardée le 3 déc.');
  });
});

describe('contenu des cartes de recettes (#587)', () => {
  it('lit la carte de l’action, et rien pour une autre action', () => {
    const card = saveCard();
    expect(recipeActionCard(recipeAction(card))).toEqual(card);
    const action = recipeAction(card);
    expect(
      recipeActionCard({ ...action, proposal: { ...action.proposal, recipe: undefined } }),
    ).toBeNull();
  });

  it('« Garder dans le carnet ? » : « Garder », « Non », sans rappel', () => {
    const content = actionContent(recipeAction(saveCard()));
    expect(content.heading).toBe('Garder dans le carnet ?');
    expect(content.headerLabel).toBe('Garder dans le carnet ? : Poulet sauté au citron et au miel');
    expect(content.confirmLabel).toBe('Garder');
    expect(content.cancelLabel).toBe('Non');
    expect(content.notice).toBeNull();
    expect(content.line).toBeNull();
    expect(content.danger).toBeUndefined();
  });

  it('« Déjà dans le carnet » : la recette déjà là, et « Garder une copie »', () => {
    const content = actionContent(recipeAction(saveCard({ duplicate: duplicateOf() })));
    expect(content.heading).toBe('Déjà dans le carnet');
    expect(content.headerLabel).toBe('Déjà dans le carnet : Gratin dauphinois');
    expect(content.confirmLabel).toBe('Garder une copie');
    expect(content.cancelLabel).toBe('Non');
  });

  it('gardée : la ligne « Gardée dans le carnet », qui ouvre la recette', () => {
    const action = recipeAction(saveCard(), {
      state: 'done',
      result: { label: 'Gardée dans le carnet', recipeId: '00000042-2222-4222-8222-222222222222' },
    });
    const content = actionContent(action);
    expect(content.line).toEqual({
      mark: 'done',
      lead: 'Gardée dans le carnet',
      label: 'Gardée dans le carnet : Poulet sauté au citron et au miel. Ouvrir la recette',
    });
    expect(content.lineTitle).toBe('Poulet sauté au citron et au miel');
    expect(content.announcement).toBe('Gardée dans le carnet');
  });

  it('une copie gardée : la ligne nomme la copie', () => {
    const action = recipeAction(saveCard({ duplicate: duplicateOf() }), {
      state: 'done',
      result: { label: 'Gardée dans le carnet', recipeId: '00000042-2222-4222-8222-222222222222' },
    });
    expect(actionContent(action).lineTitle).toBe('Gratin dauphinois (copie)');
  });

  it('un doublon refusé : la ligne nomme la recette proposée, pas une copie qui n’existe pas', () => {
    const content = actionContent(
      recipeAction(saveCard({ duplicate: duplicateOf() }), { state: 'cancelled' }),
    );
    expect(content.lineTitle).toBe('Poulet sauté au citron et au miel');
    expect(content.line?.label).toBe(
      'Pas gardée : Poulet sauté au citron et au miel. Ouvrir le détail',
    );
  });

  it('refusée : « Pas gardée »', () => {
    const content = actionContent(recipeAction(saveCard(), { state: 'cancelled' }));
    expect(content.line?.lead).toBe('Pas gardée');
    expect(content.cancelledText).toBe('Tu as choisi de ne pas la garder.');
  });

  it('le carnet a changé depuis la carte : dit, pour « Revoir »', () => {
    const content = actionContent(
      recipeAction(saveCard(), { state: 'failed', failure: 'changed' }),
    );
    expect(content.failedText).toBe('Le carnet a changé depuis la proposition.');
    expect(content.final).toBeUndefined();
  });

  it('un échec sans raison (carnet plein, serveur) : la proposition est gardée', () => {
    const content = actionContent(recipeAction(saveCard(), { state: 'failed' }));
    expect(content.failedText).toBe(
      'Le carnet n’a pas gardé la recette. Ta proposition est gardée.',
    );
    expect(content.failedAnnouncement).toBe('Le carnet n’a pas gardé la recette, réessaie.');
  });

  it('« Supprimer du carnet ? » : en rouge, « Supprimer », « Annuler », et c’est définitif', () => {
    const content = actionContent(recipeAction(deleteCard()));
    expect(content.heading).toBe('Supprimer du carnet ?');
    expect(content.headerLabel).toBe('Supprimer du carnet ? : Gâteau au yaourt de mamie');
    expect(content.confirmLabel).toBe('Supprimer');
    expect(content.cancelLabel).toBe('Annuler');
    expect(content.danger).toBe(true);
    expect(content.notice).toBe('C’est définitif : la recette sera effacée.');
    expect(actionContent(recipeAction(deleteCard({ hasPhoto: true }))).notice).toBe(
      'C’est définitif : la recette et sa photo seront effacées.',
    );
  });

  it('supprimée : la ligne barrée « Supprimée du carnet »', () => {
    const content = actionContent(
      recipeAction(deleteCard(), { state: 'done', result: { label: 'Supprimée du carnet' } }),
    );
    expect(content.line?.lead).toBe('Supprimée du carnet');
    expect(content.lineTitle).toBe('Gâteau au yaourt de mamie');
    expect(content.lineStruck).toBe(true);
  });

  it('suppression annulée : « Gardée », titre non barré', () => {
    const content = actionContent(recipeAction(deleteCard(), { state: 'cancelled' }));
    expect(content.line?.lead).toBe('Gardée');
    expect(content.lineStruck).toBe(false);
    expect(content.cancelledText).toBe('Tu as gardé cette recette.');
  });

  it('une recette déjà partie : jamais réessayé', () => {
    const content = actionContent(recipeAction(deleteCard(), { state: 'failed', failure: 'gone' }));
    expect(content.failedText).toBe('Cette recette n’est plus dans le carnet.');
    expect(content.final).toBe(true);
  });

  it('une recette renommée depuis la carte : dit, pour « Revoir »', () => {
    const content = actionContent(
      recipeAction(deleteCard(), { state: 'failed', failure: 'changed' }),
    );
    expect(content.failedText).toBe('La recette a été renommée depuis la proposition.');
  });

  it('une suppression demande un « oui » franc à voix haute, pas une garde', () => {
    expect(deletesSomething(recipeAction(deleteCard()))).toBe(true);
    expect(deletesSomething(recipeAction(saveCard()))).toBe(false);
  });
});

describe('cartes de l’outil du carnet sous la réponse (#587)', () => {
  it('une recherche qui trouve des recettes devient une carte, pas une recherche vide', () => {
    const found = { action: 'found' as const, recipes: [recipeSummary(1)] };
    expect(shownRecipeCard(found)).toEqual(found);
    expect(shownRecipeCard({ action: 'found', recipes: [] })).toBeNull();
    expect(shownRecipeCard(undefined)).toBeNull();
  });

  it('un petit changement : sa carte, avant et après', () => {
    const updated = {
      action: 'updated' as const,
      recipe: { id: '00000001-2222-4222-8222-222222222222', title: 'Curry' },
      change: {
        field: 'ingredient' as const,
        position: 2,
        before: '20 cl lait de coco',
        after: '25 cl lait de coco',
      },
    };
    expect(shownRecipeCard(updated)).toEqual(updated);
    expect(recipeChangeLines(updated.change)).toEqual({
      before: '20 cl lait de coco',
      after: '25 cl lait de coco',
    });
  });

  it('ce qui n’était pas là, ou n’y est plus : « (rien) »', () => {
    expect(
      recipeChangeLines({ field: 'note', position: null, before: null, after: 'Moins de curry' }),
    ).toEqual({ before: '(rien)', after: 'Moins de curry' });
  });

  it('une petite carte se dit en entier : titre, temps, parts, étoiles, « à refaire »', () => {
    expect(recipeSummaryLabel(recipeSummary(1, { rating: 4, again: true }))).toBe(
      'Curry de poulet au lait de coco, 35 min, 4 parts, 4 étoiles sur 5, à refaire',
    );
    expect(recipeSummaryLabel(recipeSummary(1))).toBe(
      'Curry de poulet au lait de coco, 35 min, 4 parts, Plat',
    );
  });
});
