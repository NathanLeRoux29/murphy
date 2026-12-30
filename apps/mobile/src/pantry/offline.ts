import { createPantryClient, type PantryClient } from '../api/pantry';
import { readReported } from '../training/offline';

/**
 * A read of the stock (#619), whose outcome the app's state « hors connexion » is told, as the
 * week of meals' reads are (`readMeals`): a request that does not reach the server marks it, the
 * first answer clears it. `isOffline` then tells whether the copy kept on the phone is to be read
 * in its place.
 */
export function readPantry<T>(read: (api: PantryClient) => Promise<T>): Promise<T> {
  return readReported(createPantryClient, read);
}
