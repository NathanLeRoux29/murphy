import type { MealWeek } from '@murphy/shared';

import { tonightLabel } from '../format/meals';
import { recipeCountLabel } from '../format/recipes';

/**
 * The count of the entry « Cuisine » of the tools menu (#600): « ce soir : <titre court> » when a
 * dinner is planned `today` (the phone's day), the number of recipes otherwise, as before. Both are
 * read at once; one that fails does not hide the other, and the read fails only when nothing could
 * be said.
 */
export async function cuisineCount(
  countRecipes: () => Promise<number>,
  readWeek: (day: string) => Promise<MealWeek>,
  today: string,
): Promise<string> {
  const [count, week] = await Promise.allSettled([countRecipes(), readWeek(today)]);
  const tonight = week.status === 'fulfilled' ? tonightLabel(week.value.slots, today) : null;
  if (tonight !== null) return tonight;
  if (count.status === 'rejected') throw count.reason;
  return recipeCountLabel(count.value);
}
