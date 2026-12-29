import { MAX_RECIPE_TITLE_LENGTH, RECIPE_CATEGORY_LABELS, cleanLineSchema } from '@murphy/shared';
import { z } from 'zod';

import type { RecipePhotos } from '../recipes/photos.js';
import { ProposalGone } from './proposeAction.js';
import type { ToolDefinition, ToolResult } from './registry.js';

/** The tool's name, as the model calls it. */
export const RECIPES_DELETE_TOOL_NAME = 'recipes_delete';

// For the model, which tells the owner: fixed, without the title of the recipe.
export const RECIPE_DELETE_UNKNOWN =
  'Not proposed: no recipe of that id in the notebook. Find it with recipes (action search), and ' +
  'use the id it gives.';
const RECIPE_DELETE_UNKNOWN_FOR_OWNER = 'Cette recette n’est plus dans le carnet.';
const NO_ACTION = 'Not carried out: no action to carry out.';
// For the model, at the confirmation: fixed, without the title of the recipe.
const RECIPE_DELETE_GONE = 'Not deleted: the recipe is no longer in the notebook.';
const RECIPE_DELETE_CHANGED =
  'Not deleted: the recipe was renamed since it was proposed. Read it again, and propose its ' +
  'deletion again.';

/** The key the server arguments live under: the model never sends it. */
const SERVER_ARGS_KEY = 'target';

/**
 * The recipe the deletion acts on, frozen at the proposal: its identifier and its title as the
 * card showed it, which the confirmation checks the recipe against.
 */
const targetSchema = z.object({
  id: z.uuid(),
  title: cleanLineSchema(MAX_RECIPE_TITLE_LENGTH),
});

const deleteParameters = z.object({
  target: targetSchema.optional(),
  id: z.uuid().describe('The id of the recipe to delete, as recipes (search or read) gave it.'),
});

type DeleteArgs = z.output<typeof deleteParameters>;

/** The services of the deletion: the photos of the dishes, whose file goes with the recipe. */
export interface RecipeDeleteServices {
  photos: Pick<RecipePhotos, 'removeRecipe'>;
}

/**
 * The tool that proposes to delete a recipe of the notebook (« Supprimer du carnet ? », in red).
 * A `write` tool: the call of the model only proposes it; confirmed, the recipe and its photo are
 * erased for good — the very one the card showed, checked against the title it was frozen with.
 */
export function createRecipesDeleteTool(
  services: RecipeDeleteServices,
): ToolDefinition<typeof deleteParameters> {
  return {
    name: RECIPES_DELETE_TOOL_NAME,
    description:
      'Propose to delete a recipe of the notebook, its photo with it, for good. Nothing is ' +
      'deleted: the owner reads it on a card, and deletes it. Name the recipe by its id, as ' +
      'recipes gave it. Never say it is done: the owner confirms it on the card first.',
    parameters: deleteParameters,
    kind: 'write',
    labels: [],
    serverArgs: {
      key: SERVER_ARGS_KEY,
      collect: (context, modelArgs) => {
        const { id } = modelArgs as { id: string };
        const recipe = context.db.recipes.get(id);
        if (recipe === undefined) {
          throw new ProposalGone(RECIPE_DELETE_UNKNOWN, RECIPE_DELETE_UNKNOWN_FOR_OWNER);
        }
        return { id: recipe.id, title: recipe.title };
      },
    },
    proposal: (rawArgs, context) => {
      const target = (rawArgs as DeleteArgs).target;
      if (target === undefined) throw new Error(`No server arguments: ${RECIPES_DELETE_TOOL_NAME}`);
      const recipe = context.db.recipes.get(target.id);
      // Gone between the collection and the card: nothing stands for the card to act on.
      if (recipe === undefined) {
        throw new ProposalGone(RECIPE_DELETE_UNKNOWN, RECIPE_DELETE_UNKNOWN_FOR_OWNER);
      }
      const { id, title, prepMinutes, cookMinutes, servings, category, rating, again } = recipe;
      return {
        title: 'Supprimer du carnet ?',
        detail:
          `La recette « ${target.title} » (${RECIPE_CATEGORY_LABELS[category]}) sera supprimée ` +
          `du carnet${recipe.hasPhoto ? ', avec sa photo' : ''}. Cette action est définitive.`,
        recipe: {
          kind: 'delete',
          recipe: {
            id,
            title,
            prepMinutes,
            cookMinutes,
            servings,
            category,
            rating,
            again,
            hasPhoto: recipe.hasPhoto,
            createdAt: recipe.createdAt,
          },
        },
      };
    },
    execute: async (args, context): Promise<ToolResult> => {
      const target = args.target;
      if (context.actionId === undefined || target === undefined) {
        return { ok: false, error: NO_ACTION };
      }
      const recipe = context.db.recipes.get(target.id);
      // Gone between the proposal and the confirmation: nothing left to delete.
      if (recipe === undefined) return { ok: false, error: RECIPE_DELETE_GONE, failure: 'gone' };
      // Renamed since the card: the owner read another title.
      if (recipe.title !== target.title) {
        return { ok: false, error: RECIPE_DELETE_CHANGED, failure: 'changed' };
      }
      if (!(await services.photos.removeRecipe(target.id))) {
        return { ok: false, error: RECIPE_DELETE_GONE, failure: 'gone' };
      }
      return { ok: true, value: { label: 'Supprimée du carnet' } };
    },
  };
}
