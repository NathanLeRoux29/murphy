import type { RecipeCategory, RecipeFilters } from '@murphy/shared';
import { useEffect, useState } from 'react';

import { QUICK_RECIPE_MINUTES } from '../format/recipes';

/** How long the search waits after the last key, in ms (design of #582). */
const SEARCH_DELAY_MS = 300;

/**
 * The filters on, as the chips show them: those of the Cuisine page (#586) and of the sheet of a
 * slot of the week (#600), which has no kind of dish.
 */
export interface RecipeChips {
  favorites: boolean;
  again: boolean;
  quick: boolean;
  category: RecipeCategory | null;
}

export const NO_RECIPE_CHIPS: RecipeChips = {
  favorites: false,
  again: false,
  quick: false,
  category: null,
};

/** The filters of the listing (`GET /recipes`) from the search and the chips. */
export function recipeFiltersOf(search: string, chips: RecipeChips): RecipeFilters {
  return {
    ...(search.trim() !== '' && { query: search.trim() }),
    ...(chips.category !== null && { category: chips.category }),
    ...(chips.favorites && { favorites: true }),
    ...(chips.again && { again: true }),
    ...(chips.quick && { maxMinutes: QUICK_RECIPE_MINUTES }),
  };
}

/** The search typed, given 300 ms after the last key. */
export function useDebouncedSearch(query: string): string {
  const [search, setSearch] = useState(query);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(query);
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [query]);
  return search;
}
