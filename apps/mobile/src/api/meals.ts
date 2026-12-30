import {
  mealSettingsSchema,
  mealSlotSchema,
  mealWeekSchema,
  type Meal,
  type MealSettings,
  type MealSlot,
  type MealSlotPutRequest,
  type MealWeek,
} from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';

/** A change of a slot that has leftovers planned later: allowed only when asked (409 otherwise). */
interface LeftoversOption {
  withLeftovers?: boolean;
}

/**
 * The client of the week of meals' routes (`/meals`, #600): the tab Semaine of the Cuisine page and
 * the count of the tools menu use it. Same rules as the API client (access code, no redirect,
 * timeout); the server's own French messages (leftovers too far, a slot with leftovers) are shown
 * as they are.
 */
export interface MealsClient {
  /** The week of `start` (any day of it); without one, the current week of the server. */
  getWeek(start?: string): Promise<MealWeek>;
  /** Fills or replaces a slot: a recipe, a text or the leftovers of another slot. */
  putSlot(
    date: string,
    meal: Meal,
    content: MealSlotPutRequest,
    options?: LeftoversOption,
  ): Promise<MealSlot>;
  /** Changes the servings of a slot (a recipe, or leftovers). */
  setServings(date: string, meal: Meal, servings: number): Promise<MealSlot>;
  /** Empties a slot; one with leftovers only with `withLeftovers`. */
  clearSlot(date: string, meal: Meal, options?: LeftoversOption): Promise<void>;
  getSettings(): Promise<MealSettings>;
  putSettings(settings: MealSettings): Promise<MealSettings>;
}

/** `/meals/slots/:date/:meal`, with `?withLeftovers=true` when asked. */
function slotPath(date: string, meal: Meal, options: LeftoversOption = {}): string {
  const path = `/meals/slots/${encodeURIComponent(date)}/${meal}`;
  return options.withLeftovers === true ? `${path}?withLeftovers=true` : path;
}

export function createMealsClient(deps: ApiClientDeps): MealsClient {
  const request = createRequester(deps);

  return {
    async getWeek(start) {
      const data = await request({
        method: 'GET',
        path:
          start === undefined ? '/meals/week' : `/meals/week?start=${encodeURIComponent(start)}`,
        status: 200,
        conversationRoute: false,
      });
      return validate(mealWeekSchema, data);
    },
    async putSlot(date, meal, content, options) {
      const data = await request({
        method: 'PUT',
        path: slotPath(date, meal, options),
        body: content,
        status: 200,
        conversationRoute: false,
      });
      return validate(mealSlotSchema, data);
    },
    async setServings(date, meal, servings) {
      const data = await request({
        method: 'PATCH',
        path: slotPath(date, meal),
        body: { servings },
        status: 200,
        conversationRoute: false,
      });
      return validate(mealSlotSchema, data);
    },
    async clearSlot(date, meal, options) {
      await request({
        method: 'DELETE',
        path: slotPath(date, meal, options),
        status: 204,
        conversationRoute: false,
      });
    },
    async getSettings() {
      const data = await request({
        method: 'GET',
        path: '/meals/settings',
        status: 200,
        conversationRoute: false,
      });
      return validate(mealSettingsSchema, data);
    },
    async putSettings(settings) {
      const data = await request({
        method: 'PUT',
        path: '/meals/settings',
        body: settings,
        status: 200,
        conversationRoute: false,
      });
      return validate(mealSettingsSchema, data);
    },
  };
}
