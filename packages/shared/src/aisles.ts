import { z } from 'zod';

/**
 * The aisles of a shop, in the order one walks through it: an item of a list may carry one, and
 * the list « Courses » is shown by aisle, those without one last (`NO_AISLE_LABEL`).
 */
export const AISLES = [
  'produce',
  'butcher',
  'fish',
  'dairy',
  'bakery',
  'grocery',
  'frozen',
  'drinks',
  'hygiene',
  'home',
] as const;

export const aisleSchema = z.enum(AISLES);

export type Aisle = z.infer<typeof aisleSchema>;

/** The aisles as the app shows them. */
export const AISLE_LABELS: Readonly<Record<Aisle, string>> = {
  produce: 'Fruits et légumes',
  butcher: 'Boucherie',
  fish: 'Poissonnerie',
  dairy: 'Crèmerie',
  bakery: 'Boulangerie',
  grocery: 'Épicerie',
  frozen: 'Surgelés',
  drinks: 'Boissons',
  hygiene: 'Hygiène',
  home: 'Maison',
};

/** The group of the items without an aisle, shown last. */
export const NO_AISLE_LABEL = 'Sans rayon';
