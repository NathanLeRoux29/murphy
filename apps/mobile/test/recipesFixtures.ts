import {
  recipeContentSchema,
  recipeMarksSchema,
  recipeSearchKey,
  type Action,
  type Recipe,
  type RecipeActionCard,
  type RecipeDeleteCard,
  type RecipeDuplicate,
  type RecipeSaveCard,
  type RecipeSummary,
} from '@murphy/shared';

import { ACTION_ID, type Request } from './fakeServer';

/** A UUID built from a counter, so that each fixture keeps its own. */
export function recipeId(n: number): string {
  return `${String(n).padStart(8, '0')}-2222-4222-8222-222222222222`;
}

/**
 * A recipe of the fixtures (#586), made-up: the curry of the mockup, for 4, by default; `change`
 * sets the rest.
 */
export function recipe(n: number, change: Partial<Recipe> = {}): Recipe {
  return {
    id: recipeId(n),
    title: 'Curry de poulet au lait de coco',
    servings: 4,
    prepMinutes: 15,
    cookMinutes: 20,
    category: 'main',
    ingredients: [
      { quantity: 600, unit: 'g', name: 'blancs de poulet', detail: null },
      { quantity: 40, unit: 'cl', name: 'lait de coco', detail: null },
      { quantity: 2, unit: null, name: 'oignons', detail: null },
      { quantity: 2, unit: 'c. à s.', name: 'curry en poudre', detail: null },
      { quantity: null, unit: null, name: 'sel, poivre', detail: 'selon ton goût' },
    ],
    steps: [
      { text: 'Émincer l’oignon et couper le poulet en morceaux.', durationSeconds: null },
      { text: 'Faire revenir l’oignon 5 min dans un peu d’huile.', durationSeconds: 300 },
      { text: 'Verser le lait de coco et laisser mijoter 20 min.', durationSeconds: 1200 },
    ],
    source: { kind: 'link', url: 'https://exemple-recettes.fr/curry', site: 'exemple-recettes.fr' },
    hasPhoto: false,
    rating: null,
    again: false,
    note: null,
    createdAt: '2026-12-12T00:00:00.000Z',
    updatedAt: '2026-12-12T00:00:00.000Z',
    cookedAt: null,
    ...change,
  };
}

function summaryOf(recipe: Recipe): RecipeSummary {
  const { id, title, prepMinutes, cookMinutes, servings, category, rating, again, hasPhoto } =
    recipe;
  return { id, title, prepMinutes, cookMinutes, servings, category, rating, again, hasPhoto };
}

/** The fake server's notebook: the recipes, the most recently cooked or added first. */
export interface RecipesState {
  recipes: Recipe[];
  nextId: number;
}

export function recipesState(recipes: Recipe[]): RecipesState {
  return { recipes: [...recipes], nextId: 1000 };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function notFound(): Response {
  return json({ error: { code: 'not_found', message: 'Recette introuvable.' } }, 404);
}

function invalid(): Response {
  return json({ error: { code: 'invalid_request', message: 'Recette invalide.' } }, 400);
}

/** The listing, filtered like the server's (`GET /recipes`). */
function list(state: RecipesState, query: URLSearchParams): RecipeSummary[] {
  const search = recipeSearchKey(query.get('query') ?? '');
  const maxMinutes = query.get('maxMinutes');
  return state.recipes
    .filter(
      (recipe) =>
        search === '' ||
        recipeSearchKey(recipe.title).includes(search) ||
        recipe.ingredients.some((ingredient) => recipeSearchKey(ingredient.name).includes(search)),
    )
    .filter((recipe) => !query.has('category') || recipe.category === query.get('category'))
    .filter((recipe) => query.get('favorites') !== 'true' || (recipe.rating ?? 0) >= 4)
    .filter((recipe) => query.get('again') !== 'true' || recipe.again)
    .filter(
      (recipe) =>
        maxMinutes === null ||
        ((recipe.prepMinutes !== null || recipe.cookMinutes !== null) &&
          (recipe.prepMinutes ?? 0) + (recipe.cookMinutes ?? 0) <= Number(maxMinutes)),
    )
    .map(summaryOf);
}

/**
 * Answers the notebook's routes like the real server, changing `state` as it goes; `override`
 * answers first, when it gives a response.
 */
export function recipesHandler(
  state: RecipesState,
  override?: (request: Request) => Response | undefined,
): (request: Request) => Response {
  return (request) => {
    const answer = override?.(request);
    if (answer !== undefined) return answer;
    const { method, body } = request;
    const [path = '', search = ''] = request.path.split('?');
    if (path === '/recipes/count' && method === 'GET') {
      return json({ count: state.recipes.length });
    }
    if (path === '/recipes' && method === 'GET') {
      return json({ recipes: list(state, new URLSearchParams(search)) });
    }
    if (path === '/recipes' && method === 'POST') {
      const content = recipeContentSchema.safeParse(body);
      if (!content.success) return invalid();
      const now = new Date().toISOString();
      const created: Recipe = {
        ...recipe(state.nextId),
        ...content.data,
        source: { kind: 'manual' },
        createdAt: now,
        updatedAt: now,
      };
      state.nextId += 1;
      state.recipes.unshift(created);
      return json(created, 201);
    }
    const match = /^\/recipes\/([^/]+)(\/photo)?$/u.exec(path);
    if (match === null) throw new Error(`Route inattendue : ${method} ${request.path}`);
    const [, id = '', photo] = match;
    const index = state.recipes.findIndex((recipe) => recipe.id === id);
    const found = state.recipes[index];
    if (found === undefined) return notFound();
    const save = (next: Recipe): Response => {
      state.recipes[index] = next;
      return json(next);
    };
    const touched = { updatedAt: new Date(Date.parse(found.updatedAt) + 60_000).toISOString() };
    if (photo !== undefined) {
      if (method === 'PUT') return save({ ...found, ...touched, hasPhoto: true });
      if (method === 'DELETE') {
        state.recipes[index] = { ...found, ...touched, hasPhoto: false };
        return new Response(null, { status: 204 });
      }
    }
    if (method === 'GET') return json(found);
    if (method === 'DELETE') {
      state.recipes.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    if (method === 'PUT') {
      const content = recipeContentSchema.strict().safeParse(body);
      if (content.success) return save({ ...found, ...touched, ...content.data });
      const marks = recipeMarksSchema.safeParse(body);
      if (marks.success) {
        const { rating, again, note } = marks.data;
        return save({
          ...found,
          ...touched,
          ...(rating !== undefined && { rating }),
          ...(again !== undefined && { again }),
          ...(note !== undefined && { note }),
        });
      }
      return invalid();
    }
    throw new Error(`Route inattendue : ${method} ${request.path}`);
  };
}

/**
 * The card « Garder dans le carnet ? » of the fixtures (#587): the chicken of the mockup
 * (section 4), proposed by Murphy, for 2; `change` sets the rest.
 */
export function saveCard(change: Partial<RecipeSaveCard> = {}): RecipeSaveCard {
  return {
    kind: 'save',
    recipe: {
      title: 'Poulet sauté au citron et au miel',
      servings: 2,
      prepMinutes: 10,
      cookMinutes: 10,
      category: 'main',
      ingredients: [
        { quantity: 300, unit: 'g', name: 'poulet', detail: null },
        { quantity: 1, unit: null, name: 'citron', detail: null },
        { quantity: 2, unit: 'c. à s.', name: 'miel', detail: null },
        { quantity: 1, unit: 'gousse', name: 'ail', detail: null },
        { quantity: null, unit: null, name: 'sel, poivre', detail: '?' },
      ],
      steps: [
        { text: 'Couper le poulet en lanières.', durationSeconds: null },
        { text: 'Le faire dorer 5 min à feu vif.', durationSeconds: 300 },
        { text: 'Ajouter le citron, le miel et l’ail.', durationSeconds: null },
        { text: 'Laisser réduire 3 min.', durationSeconds: 180 },
      ],
      source: { kind: 'murphy' },
    },
    sitePhoto: false,
    warning: null,
    duplicate: null,
    ...change,
  };
}

/** The recipe a card « Déjà dans le carnet » repeats: the gratin of the mockup (section 6). */
export function duplicateOf(change: Partial<RecipeDuplicate> = {}): RecipeDuplicate {
  return {
    id: recipeId(7),
    title: 'Gratin dauphinois',
    createdAt: '2026-12-12T00:00:00.000Z',
    reason: 'url',
    copyTitle: 'Gratin dauphinois (copie)',
    ...change,
  };
}

/** The card « Supprimer du carnet ? » of the fixtures: the cake of the mockup (section 5). */
export function deleteCard(change: Partial<RecipeDeleteCard['recipe']> = {}): RecipeDeleteCard {
  return {
    kind: 'delete',
    recipe: {
      id: recipeId(9),
      title: 'Gâteau au yaourt de mamie',
      prepMinutes: 10,
      cookMinutes: 35,
      servings: 6,
      category: 'dessert',
      rating: null,
      again: false,
      hasPhoto: false,
      createdAt: '2026-12-03T00:00:00.000Z',
      ...change,
    },
  };
}

/** An action of Murphy on the notebook, waiting by default, with its card. */
export function recipeAction(card: RecipeActionCard, more: Partial<Action> = {}): Action {
  return {
    id: ACTION_ID,
    tool: card.kind === 'save' ? 'recipes_save' : 'recipes_delete',
    state: 'pending',
    proposal: {
      title:
        card.kind === 'delete'
          ? 'Supprimer du carnet ?'
          : card.duplicate === null
            ? 'Garder dans le carnet ?'
            : 'Déjà dans le carnet',
      detail: 'Le détail complet, pour une appli plus ancienne.',
      recipe: card,
    },
    args: {},
    ...more,
  };
}

/** A summary of the fixtures, as a search of Murphy gives it. */
export function recipeSummary(n: number, change: Partial<Recipe> = {}): RecipeSummary {
  return summaryOf(recipe(n, change));
}
