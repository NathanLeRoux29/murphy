import {
  addDays,
  DEFAULT_MEAL_SETTINGS,
  mealSlotPutRequestSchema,
  weekStart,
  type Action,
  type Meal,
  type MealPlanCard,
  type MealPlanContent,
  type MealPlanLine,
  type MealSettings,
  type MealSlot,
  type MealWeek,
  type Recipe,
} from '@murphy/shared';

import { ACTION_ID, json, type Request } from './fakeServer';
import { recipeId as recipeIdOf } from './recipesFixtures';

/** A UUID built from a counter, so that each slot of the fixtures keeps its own. */
function slotId(n: number): string {
  return `${String(n).padStart(8, '0')}-3333-4333-8333-333333333333`;
}

const STAMP = '2026-12-28T08:00:00.000Z';

/** A slot with a recipe of the notebook, for `servings`, keeping `leftoverServings` for leftovers. */
export function recipeSlot(
  n: number,
  date: string,
  meal: Meal,
  recipe: Pick<Recipe, 'id' | 'title' | 'hasPhoto'> & { totalMinutes?: number | null },
  servings = 2,
  leftoverServings = 0,
): MealSlot {
  return {
    id: slotId(n),
    date,
    meal,
    recipe: {
      id: recipe.id,
      title: recipe.title,
      totalMinutes: recipe.totalMinutes ?? 35,
      hasPhoto: recipe.hasPhoto,
      servings,
    },
    text: null,
    leftoversOf: null,
    leftoverServings,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

/** A slot with a text: « Resto », « Cantine ». */
export function textSlot(n: number, date: string, meal: Meal, text: string): MealSlot {
  return {
    id: slotId(n),
    date,
    meal,
    recipe: null,
    text,
    leftoversOf: null,
    leftoverServings: 0,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

/** A slot of leftovers of `origin`, for `servings`. */
export function leftoversSlot(
  n: number,
  date: string,
  meal: Meal,
  origin: MealSlot,
  servings = 2,
): MealSlot {
  return {
    id: slotId(n),
    date,
    meal,
    recipe: null,
    text: null,
    leftoversOf: {
      slotId: origin.id,
      date: origin.date,
      meal: origin.meal,
      title: origin.recipe?.title ?? origin.text ?? '',
      servings,
    },
    leftoverServings: 0,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

/** The week of meals of the fake server: its slots, whatever the week, and its settings. */
export interface MealsState {
  slots: MealSlot[];
  settings: MealSettings;
  /** The titles and photos of the recipes a slot can take, by id. */
  recipes: Map<string, Pick<Recipe, 'id' | 'title' | 'hasPhoto'>>;
  next: number;
}

export function mealsState(
  slots: MealSlot[] = [],
  recipes: Pick<Recipe, 'id' | 'title' | 'hasPhoto'>[] = [],
): MealsState {
  return {
    slots: [...slots],
    settings: DEFAULT_MEAL_SETTINGS,
    recipes: new Map(recipes.map((recipe) => [recipe.id, recipe])),
    next: 900,
  };
}

function sorted(slots: MealSlot[]): MealSlot[] {
  return [...slots].sort((a, b) =>
    a.date === b.date ? (a.meal === 'lunch' ? -1 : 1) : a.date < b.date ? -1 : 1,
  );
}

/** The week of `start` (any day of it), as `GET /meals/week` gives it. */
function weekOf(state: MealsState, day: string): MealWeek {
  const start = weekStart(day);
  const end = addDays(start, 6);
  return {
    start,
    slots: sorted(state.slots.filter((slot) => slot.date >= start && slot.date <= end)),
  };
}

/** A `409`, with the `reason` the server gives some of them (`has_leftovers`). */
function conflict(message: string, reason?: string): Response {
  return json(
    { error: { code: 'conflict', message, ...(reason === undefined ? {} : { reason }) } },
    409,
  );
}

function hasLeftovers(state: MealsState, slot: MealSlot): boolean {
  return state.slots.some((one) => one.leftoversOf?.slotId === slot.id);
}

/** Takes away `slot`, its leftovers with it, and the servings its own leftovers had added. */
function remove(state: MealsState, slot: MealSlot): void {
  const origin = slot.leftoversOf;
  state.slots = state.slots.filter(
    (one) => one.id !== slot.id && one.leftoversOf?.slotId !== slot.id,
  );
  if (origin !== null) moveServings(state, origin.slotId, -origin.servings);
}

function moveServings(state: MealsState, originId: string, count: number): void {
  state.slots = state.slots.map((one) =>
    one.id === originId && one.recipe !== null
      ? { ...one, leftoverServings: Math.max(0, one.leftoverServings + count) }
      : one,
  );
}

/**
 * The routes `/meals` of the fake server, on `state`: the week, a slot filled, its servings, a slot
 * emptied (refused with leftovers unless asked), the settings. `GET /meals/week` without `start`
 * gives the week of `today`. `override` answers first when it gives a response.
 */
export function mealsHandler(
  state: MealsState,
  today: string,
  override?: (request: Request) => Response | Promise<Response> | undefined,
): (request: Request) => Response | Promise<Response> {
  return (request) => {
    const forced = override?.(request);
    if (forced !== undefined) return forced;
    const url = new URL(`http://x${request.path}`);
    if (request.method === 'GET' && url.pathname === '/meals/week') {
      return json(weekOf(state, url.searchParams.get('start') ?? today));
    }
    if (url.pathname === '/meals/settings') {
      if (request.method === 'PUT') state.settings = request.body as MealSettings;
      return json(state.settings);
    }
    const match = /^\/meals\/slots\/([\d-]+)\/(lunch|dinner)$/u.exec(url.pathname);
    if (match === null) return json({ error: { code: 'not_found', message: 'Introuvable.' } }, 404);
    const [, date, meal] = match as unknown as [string, string, Meal];
    const existing = state.slots.find((one) => one.date === date && one.meal === meal);
    const withLeftovers = url.searchParams.get('withLeftovers') === 'true';
    if (request.method === 'DELETE') {
      if (existing === undefined) {
        return json({ error: { code: 'not_found', message: 'Cette case est vide.' } }, 404);
      }
      if (!withLeftovers && hasLeftovers(state, existing)) {
        return conflict(
          'Ce repas a des restes prévus plus tard : confirme pour les retirer aussi.',
          'has_leftovers',
        );
      }
      remove(state, existing);
      return new Response(null, { status: 204 });
    }
    if (request.method === 'PATCH') {
      if (existing === undefined) {
        return json({ error: { code: 'not_found', message: 'Cette case est vide.' } }, 404);
      }
      const { servings } = request.body as { servings: number };
      let changed: MealSlot;
      if (existing.recipe !== null) {
        changed = { ...existing, recipe: { ...existing.recipe, servings } };
      } else if (existing.leftoversOf !== null) {
        moveServings(state, existing.leftoversOf.slotId, servings - existing.leftoversOf.servings);
        changed = { ...existing, leftoversOf: { ...existing.leftoversOf, servings } };
      } else {
        return conflict('Un repas sans recette n’a pas de parts.');
      }
      state.slots = state.slots.map((one) => (one.id === existing.id ? changed : one));
      return json(changed);
    }
    if (request.method !== 'PUT') return json({}, 405);
    const body = mealSlotPutRequestSchema.parse(request.body);
    if (existing !== undefined) {
      if (!withLeftovers && hasLeftovers(state, existing)) {
        return conflict(
          'Ce repas a des restes prévus plus tard : confirme pour les retirer aussi.',
          'has_leftovers',
        );
      }
      remove(state, existing);
    }
    state.next += 1;
    const n = state.next;
    let slot: MealSlot;
    if ('recipeId' in body) {
      const recipe = state.recipes.get(body.recipeId);
      if (recipe === undefined) {
        return json({ error: { code: 'not_found', message: 'Recette introuvable.' } }, 404);
      }
      slot = recipeSlot(n, date, meal, recipe, body.servings ?? state.settings.defaultServings);
    } else if ('text' in body) {
      slot = textSlot(n, date, meal, body.text);
    } else {
      const origin = state.slots.find((one) => one.id === body.leftoversOf);
      if (origin === undefined) {
        return json({ error: { code: 'not_found', message: 'Repas introuvable.' } }, 404);
      }
      const servings = body.servings ?? state.settings.defaultServings;
      moveServings(state, origin.id, servings);
      slot = leftoversSlot(n, date, meal, origin, servings);
    }
    state.slots.push(slot);
    return json(slot);
  };
}

/** A line of the card « Remplir la semaine » of the fixtures: checked, an empty slot at first. */
export function planLine(
  date: string,
  meal: Meal,
  content: MealPlanContent,
  change: Partial<MealPlanLine> = {},
): MealPlanLine {
  return { date, meal, checked: true, content, replaces: null, ...change };
}

/** A recipe of the notebook a line puts in its slot. */
export function planRecipe(
  n: number,
  title: string,
  totalMinutes: number | null = 15,
  servings = 2,
): MealPlanContent {
  return { kind: 'recipe', recipeId: recipeIdOf(n), title, totalMinutes, servings };
}

/** The card « Remplir la semaine du … ? » of the fixtures, for the week of `start`. */
export function planCard(lines: MealPlanLine[], start = '2027-01-04'): MealPlanCard {
  return { kind: 'plan', start, lines };
}

/**
 * The action of a card « Remplir la semaine » (`meals_plan`), its arguments as the model gave
 * them: one slot per line, the lines unchecked in `unchecked`.
 */
export function planAction(card: MealPlanCard, more: Partial<Action> = {}): Action {
  const unchecked = card.lines
    .filter((line) => !line.checked)
    .map(({ date, meal }) => ({ date, meal }));
  return {
    id: ACTION_ID,
    tool: 'meals_plan',
    state: 'pending',
    proposal: {
      title: 'Remplir la semaine du 4 janv. ?',
      detail: 'Le détail complet, pour une appli plus ancienne.',
      meal: card,
    },
    args: {
      start: card.start,
      slots: card.lines.map(({ date, meal }) => ({ date, meal, recipeId: recipeIdOf(1) })),
      ...(unchecked.length > 0 && { unchecked }),
    },
    ...more,
  };
}
