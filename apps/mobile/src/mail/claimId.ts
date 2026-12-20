import { uuid } from 'expo';

/**
 * A new `claimId` for the check of the important mails (#443): a uuid v4 drawn by the native
 * generator of Expo. Its own module, so the tests can give a fixed one.
 */
export function newClaimId(): string {
  return uuid.v4();
}
