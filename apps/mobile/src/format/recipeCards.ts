import {
  RECIPE_CATEGORY_LABELS,
  type Action,
  type RecipeActionCard,
  type RecipeChange,
  type RecipeDeleteCard,
  type RecipeDuplicate,
  type RecipeSaveCard,
  type RecipeToolResult,
  type RecipeWarning,
} from '@murphy/shared';

import type { ActionContent, FoldedLine } from './actionCard';
import {
  dayLabel,
  ingredientLine,
  minutesLabel,
  recipeTotalMinutes,
  servingsLabel,
} from './recipes';

/*
 * What the cards of Murphy's writes in the notebook of recipes say in the conversation (#587,
 * mockup of the notebook, sections 4 to 6): « Garder dans le carnet ? », « Déjà dans le carnet »,
 * « Supprimer du carnet ? », and the cards of the tool `recipes` under a reply. The texts of a
 * recipe may come from a page or a photo: plain text only, never markup nor a link.
 */

/** The recipe a card « Garder dans le carnet ? » keeps. */
export type SavedRecipe = RecipeSaveCard['recipe'];

/** How many ingredients the mini-card names before « … », as the server's detail does. */
const SHOWN_INGREDIENTS = 4;

/** The card of a write in the notebook an action carries, `null` for any other action. */
export function recipeActionCard(action: Action): RecipeActionCard | null {
  return action.proposal.recipe ?? null;
}

/** The line under the title of the mini-card: « 20 min · 2 parts · Plat · exemple-recettes.fr ». */
export function recipeMiniLine(recipe: SavedRecipe): string {
  const total = recipeTotalMinutes(recipe);
  return [
    total === null ? null : minutesLabel(total),
    servingsLabel(recipe.servings),
    RECIPE_CATEGORY_LABELS[recipe.category],
    recipe.source.kind === 'link' ? recipe.source.site : null,
  ]
    .filter((part) => part !== null)
    .join(' · ');
}

/** « 1 étape », « 4 étapes ». */
function stepsLabel(count: number): string {
  return count === 1 ? '1 étape' : `${String(count)} étapes`;
}

/**
 * The rest of the mini-card: the first ingredients, « … » when there are more, and how many steps
 * — « 300 g poulet, 1 citron, 2 c. à s. miel, 1 gousse ail… », « 4 étapes ».
 */
export function recipeMiniParts(recipe: SavedRecipe): { ingredients: string; steps: string } {
  const shown = recipe.ingredients.slice(0, SHOWN_INGREDIENTS).map(ingredientLine).join(', ');
  const more = recipe.ingredients.length > SHOWN_INGREDIENTS ? '…' : '';
  return { ingredients: `${shown}${more}`, steps: stepsLabel(recipe.steps.length) };
}

/** Why the card asks to read the recipe again before keeping it, as the mockup writes it. */
export function recipeWarningText(warning: RecipeWarning): string {
  return warning === 'photo'
    ? 'Lue sur une photo : vérifie les quantités avec « Voir tout ».'
    : 'Mise en forme par Murphy à partir du texte de la page : vérifie avec « Voir tout ».';
}

/** Under the recipe already there: « gardée le 12 déc. · même adresse ». */
export function recipeDuplicateLine(duplicate: RecipeDuplicate, now: Date = new Date()): string {
  const why = duplicate.reason === 'url' ? 'même adresse' : 'même titre';
  return `gardée le ${dayLabel(duplicate.createdAt, now)} · ${why}`;
}

/** Under the recipe that goes: « Dessert · gardée le 3 déc. ». */
export function recipeDeleteLine(
  recipe: RecipeDeleteCard['recipe'],
  now: Date = new Date(),
): string {
  return `${RECIPE_CATEGORY_LABELS[recipe.category]} · gardée le ${dayLabel(recipe.createdAt, now)}`;
}

/**
 * The card of the tool `recipes` a step shows under the reply, in the place of its bubble: the
 * recipes a search found, or the small change made. A search that found nothing stays a bubble.
 */
export function shownRecipeCard(card: RecipeToolResult | undefined): RecipeToolResult | null {
  if (card === undefined) return null;
  if (card.action === 'found' && card.recipes.length === 0) return null;
  return card;
}

/** What was there before a small change, and after: « (rien) » for nothing. */
export function recipeChangeLines(change: RecipeChange): { before: string; after: string } {
  return { before: change.before ?? '(rien)', after: change.after ?? '(rien)' };
}

/** What a failure says, for the eye and for screen readers, and whether a retry may mend it. */
interface RecipeFailure {
  text: string;
  announcement: string;
  /** A retry would meet the same failure: only « Annuler » stays. */
  final?: true;
}

function failureOf(text: string, final = false): RecipeFailure {
  return { text, announcement: text.replace(/\.$/u, ''), ...(final && { final: true as const }) };
}

function recipeFailure(action: Action, card: RecipeActionCard): RecipeFailure {
  if (card.kind === 'save') {
    if (action.failure === 'changed') return failureOf('Le carnet a changé depuis la proposition.');
    return {
      text: 'Le carnet n’a pas gardé la recette. Ta proposition est gardée.',
      announcement: 'Le carnet n’a pas gardé la recette, réessaie.',
    };
  }
  if (action.failure === 'gone') {
    return failureOf('Cette recette n’est plus dans le carnet.', true);
  }
  if (action.failure === 'changed') {
    return failureOf('La recette a été renommée depuis la proposition.');
  }
  return {
    text: 'La recette n’a pas été supprimée. Ta proposition est gardée.',
    announcement: 'La recette n’a pas été supprimée, réessaie.',
  };
}

/** The words of a card by its kind. */
interface RecipeWords {
  heading: string;
  /** What the card is about: the recipe kept, the one already there, the one that goes. */
  about: string;
  confirmLabel: string;
  cancelLabel: string;
  runningText: string;
  notice: string | null;
  cancelledText: string;
  cancelledLead: string;
  doneLead: string;
  /** What the line names once decided. */
  lineTitle: string;
}

function recipeWords(card: RecipeActionCard): RecipeWords {
  if (card.kind === 'delete') {
    return {
      heading: 'Supprimer du carnet ?',
      about: card.recipe.title,
      confirmLabel: 'Supprimer',
      cancelLabel: 'Annuler',
      runningText: 'Suppression…',
      notice: card.recipe.hasPhoto
        ? 'C’est définitif : la recette et sa photo seront effacées.'
        : 'C’est définitif : la recette sera effacée.',
      cancelledText: 'Tu as gardé cette recette.',
      cancelledLead: 'Gardée',
      doneLead: 'Supprimée du carnet',
      lineTitle: card.recipe.title,
    };
  }
  const { duplicate } = card;
  return {
    heading: duplicate === null ? 'Garder dans le carnet ?' : 'Déjà dans le carnet',
    about: duplicate === null ? card.recipe.title : duplicate.title,
    confirmLabel: duplicate === null ? 'Garder' : 'Garder une copie',
    cancelLabel: 'Non',
    runningText: 'Enregistrement dans le carnet…',
    notice: null,
    cancelledText: 'Tu as choisi de ne pas la garder.',
    cancelledLead: 'Pas gardée',
    doneLead: 'Gardée dans le carnet',
    lineTitle: duplicate === null ? card.recipe.title : duplicate.copyTitle,
  };
}

/**
 * The content of a card of the notebook, chosen by its kind and its state. Kept, it folds into
 * « Gardée dans le carnet · titre », which opens the recipe; deleted, into « Supprimée du
 * carnet », the title struck out. A recipe already gone is never retried.
 */
export function recipeContent(action: Action, card: RecipeActionCard): ActionContent {
  const words = recipeWords(card);
  const failure = recipeFailure(action, card);
  const final = action.state === 'failed' && failure.final === true;
  const doneLead = action.result?.label ?? words.doneLead;
  const opens = card.kind === 'save' && action.result?.recipeId !== undefined;
  const lineOf = (mark: FoldedLine['mark'], lead: string, end: string): FoldedLine => ({
    mark,
    lead,
    label: `${lead} : ${words.lineTitle}. ${end}`,
  });
  const line =
    action.state === 'done'
      ? lineOf('done', doneLead, opens ? 'Ouvrir la recette' : 'Ouvrir le détail')
      : action.state === 'cancelled'
        ? lineOf('cancelled', words.cancelledLead, 'Ouvrir le détail')
        : null;
  return {
    heading: words.heading,
    headerLabel: `${words.heading} : ${words.about}`,
    labels: [],
    notice: action.state === 'pending' ? words.notice : null,
    confirmLabel: words.confirmLabel,
    cancelLabel: words.cancelLabel,
    runningText: words.runningText,
    failedText: failure.text,
    failedAnnouncement: failure.announcement,
    linkLabel: '',
    cancelledText: words.cancelledText,
    line,
    lineTitle: words.lineTitle,
    announcement:
      action.state === 'done'
        ? doneLead
        : action.state === 'cancelled'
          ? words.cancelledLead
          : action.state === 'failed'
            ? failure.announcement
            : null,
    editable: false,
    reviewNote: 'Refaite avec le carnet tel qu’il est maintenant.',
    doneText: doneLead,
    ...(card.kind === 'delete' && {
      danger: true,
      // Deleted, the recipe is struck out; kept after all, it stands.
      lineStruck: action.state === 'done',
    }),
    ...(final && { final: true }),
  };
}
