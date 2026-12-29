import {
  recipeCountResponseSchema,
  recipeListResponseSchema,
  recipeSchema,
  type Recipe,
  type RecipeContent,
  type RecipeFilters,
  type RecipeMarks,
  type RecipeSummary,
} from '@murphy/shared';

import { createRequester, PHOTO_UPLOAD_TIMEOUT_MS, validate, type ApiClientDeps } from './client';

/**
 * The client of the notebook's routes (`/recipes`, #586): the Cuisine page, a recipe's screen, its
 * form and the count of the tools menu use it. Same rules as the API client (access code, no
 * redirect, timeout); the server's own French messages (a full notebook, a recipe gone, a photo
 * refused) are shown as they are.
 */
export interface RecipesClient {
  /** The recipes, the most recently cooked or added first, narrowed by the search and filters. */
  listRecipes(filters: RecipeFilters): Promise<RecipeSummary[]>;
  /** How many recipes the notebook holds. */
  countRecipes(): Promise<number>;
  getRecipe(id: string): Promise<Recipe>;
  /** Creates a recipe written in the form; refused (409) when the notebook is full. */
  createRecipe(content: RecipeContent): Promise<Recipe>;
  /** Writes a recipe again, whole, from the form. */
  updateRecipe(id: string, content: RecipeContent): Promise<Recipe>;
  /** Changes the stars, « à refaire » or the note. */
  markRecipe(id: string, marks: RecipeMarks): Promise<Recipe>;
  deleteRecipe(id: string): Promise<void>;
  /** Notes that the recipe was cooked (« Terminé » of the cooking mode, #588): it goes first. */
  markCooked(id: string): Promise<Recipe>;
  /** Sends the photo of the dish, a JPEG prepared on the phone, in place of the one kept. */
  setRecipePhoto(id: string, jpeg: Uint8Array<ArrayBuffer>): Promise<Recipe>;
  removeRecipePhoto(id: string): Promise<void>;
}

/** `/recipes/:id`, with the id encoded: it is appended to the server address as is. */
function recipePath(id: string): string {
  return `/recipes/${encodeURIComponent(id)}`;
}

/** The query string of the listing: only the filters on, each value encoded. */
function listQuery({ query, category, favorites, again, maxMinutes }: RecipeFilters): string {
  const parts: string[] = [];
  const search = query?.trim() ?? '';
  if (search !== '') parts.push(`query=${encodeURIComponent(search)}`);
  if (category !== undefined) parts.push(`category=${encodeURIComponent(category)}`);
  if (favorites === true) parts.push('favorites=true');
  if (again === true) parts.push('again=true');
  if (maxMinutes !== undefined) parts.push(`maxMinutes=${String(maxMinutes)}`);
  return parts.length === 0 ? '' : `?${parts.join('&')}`;
}

export function createRecipesClient(deps: ApiClientDeps): RecipesClient {
  const request = createRequester(deps);

  return {
    async listRecipes(filters) {
      const data = await request({
        method: 'GET',
        path: `/recipes${listQuery(filters)}`,
        status: 200,
        conversationRoute: false,
      });
      return validate(recipeListResponseSchema, data).recipes;
    },
    async countRecipes() {
      const data = await request({
        method: 'GET',
        path: '/recipes/count',
        status: 200,
        conversationRoute: false,
      });
      return validate(recipeCountResponseSchema, data).count;
    },
    async getRecipe(id) {
      const data = await request({
        method: 'GET',
        path: recipePath(id),
        status: 200,
        conversationRoute: false,
      });
      return validate(recipeSchema, data);
    },
    async createRecipe(content) {
      const data = await request({
        method: 'POST',
        path: '/recipes',
        body: content,
        status: 201,
        conversationRoute: false,
      });
      return validate(recipeSchema, data);
    },
    async updateRecipe(id, content) {
      const data = await request({
        method: 'PUT',
        path: recipePath(id),
        body: content,
        status: 200,
        conversationRoute: false,
      });
      return validate(recipeSchema, data);
    },
    async markRecipe(id, marks) {
      const data = await request({
        method: 'PUT',
        path: recipePath(id),
        body: marks,
        status: 200,
        conversationRoute: false,
      });
      return validate(recipeSchema, data);
    },
    async deleteRecipe(id) {
      await request({
        method: 'DELETE',
        path: recipePath(id),
        status: 204,
        conversationRoute: false,
      });
    },
    async markCooked(id) {
      const data = await request({
        method: 'POST',
        path: `${recipePath(id)}/cooked`,
        status: 200,
        conversationRoute: false,
      });
      return validate(recipeSchema, data);
    },
    async setRecipePhoto(id, jpeg) {
      const data = await request({
        method: 'PUT',
        path: `${recipePath(id)}/photo`,
        bytes: { data: jpeg, type: 'image/jpeg' },
        status: 200,
        conversationRoute: false,
        timeoutMs: PHOTO_UPLOAD_TIMEOUT_MS,
      });
      return validate(recipeSchema, data);
    },
    async removeRecipePhoto(id) {
      await request({
        method: 'DELETE',
        path: `${recipePath(id)}/photo`,
        status: 204,
        conversationRoute: false,
      });
    },
  };
}
