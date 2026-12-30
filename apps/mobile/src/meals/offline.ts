import { createMealsClient, type MealsClient } from '../api/meals';
import { readReported } from '../training/offline';

/**
 * A read of the week of meals (#600), whose outcome the app's state « hors connexion » is told, as
 * the training's reads are (`readTraining`): a request that does not reach the server marks it,
 * the first answer clears it. `isOffline` then tells whether the copy kept on the phone is to be
 * read in its place.
 */
export function readMeals<T>(read: (api: MealsClient) => Promise<T>): Promise<T> {
  return readReported(createMealsClient, read);
}
