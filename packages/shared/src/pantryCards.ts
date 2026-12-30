import { z } from 'zod';
import { calendarDaySchema } from './days';
import {
  pantryNameSchema,
  pantryPlaceSchema,
  pantryQuantitySchema,
  pantryUnitSchema,
  UNIT_WITHOUT_QUANTITY,
} from './pantry';
import { MAX_RECIPE_INGREDIENTS } from './recipes';

/**
 * The most products Murphy changes directly in one reply (`pantry`, actions add, set, remove):
 * more go through the card « Ajouter au placard » (`pantry_add`).
 */
export const MAX_PANTRY_DIRECT_ITEMS = 5;

/** The most lines a card « Ajouter au placard » holds: a long receipt, as many as a recipe has ingredients. */
export const MAX_PANTRY_CARD_LINES = MAX_RECIPE_INGREDIENTS;

/** An amount of a product: a quantity and a unit, or neither, a unit never without a quantity. */
export const pantryAmountSchema = z
  .object({ quantity: pantryQuantitySchema.nullable(), unit: pantryUnitSchema.nullable() })
  .refine((amount) => amount.unit === null || amount.quantity !== null, {
    error: UNIT_WITHOUT_QUANTITY,
  });

/**
 * A product as a bubble shows it: its name, its quantity and unit (or neither), its place, the day
 * it expires or `null`. The app words it (« Courgettes : 4 → 2, avant jeu. 31 »).
 */
export const pantryShownSchema = z
  .object({
    name: pantryNameSchema,
    quantity: pantryQuantitySchema.nullable(),
    unit: pantryUnitSchema.nullable(),
    place: pantryPlaceSchema,
    expiresOn: calendarDaySchema.nullable(),
  })
  .refine((item) => item.unit === null || item.quantity !== null, {
    error: UNIT_WITHOUT_QUANTITY,
  });

/**
 * One product a direct change touched: its id, what stood before (`null`: added as a new line)
 * and what stands after (`null`: removed). Never both `null`.
 */
const pantryChangeSchema = z
  .object({
    id: z.uuid(),
    before: pantryShownSchema.nullable(),
    after: pantryShownSchema.nullable(),
  })
  .refine((change) => change.before !== null || change.after !== null, {
    error: 'A change has a before or an after.',
  });

/**
 * The card of the bubble of Murphy's tool of the stock (`pantry`), under `pantry` of the bubble:
 * - `changed`: the products Murphy changed directly (`add`, `set`, `remove`), one to
 *   `MAX_PANTRY_DIRECT_ITEMS`, each with before and after, for the bubble that opens on them —
 *   « a retiré Lait du frigo » (after `null`), « Courgettes : 4 → 2, avant jeu. 31 », « Riz :
 *   1 kg → 2 kg » for a product added to one already there (before and after), « a ajouté
 *   Œufs » for a new line (before `null`).
 *
 * A reading carries none. Absent from a refusal: the bubble then fails, the reply's text tells the
 * rest. The names come from the owner, a photo or a list: the app shows them as plain text.
 */
export const pantryToolResultSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('changed'),
    items: z.array(pantryChangeSchema).min(1).max(MAX_PANTRY_DIRECT_ITEMS),
  }),
]);

/**
 * A line of the card « Ajouter au placard »: the product as it will be added (its name, its
 * amount, its place, the date never guessed so never there), whether Murphy reads it as food
 * (`food: false` lines come unchecked, « pas un aliment ? »), whether it is checked, and, when it
 * joins a product already there, the amount of that product before and after (« déjà 1 kg →
 * 2 kg »), read from the stock each time the card is built.
 */
export const pantryAddLineSchema = z
  .object({
    name: pantryNameSchema,
    quantity: pantryQuantitySchema.nullable(),
    unit: pantryUnitSchema.nullable(),
    place: pantryPlaceSchema,
    food: z.boolean(),
    checked: z.boolean(),
    merge: z.object({ before: pantryAmountSchema, after: pantryAmountSchema }).nullable(),
  })
  .refine((line) => line.unit === null || line.quantity !== null, {
    error: UNIT_WITHOUT_QUANTITY,
  });

/**
 * The card « Ajouter N produits au placard ? » (`pantry_add`): one line per product, in the order
 * Murphy read them (a photo of the fridge or of a receipt, or more than `MAX_PANTRY_DIRECT_ITEMS`
 * products said at once). Confirming adds the checked lines in one transaction, each joining a
 * product of the same name and place whose unit goes with it; the cap of the stock applies.
 *
 * To check or uncheck lines, the app edits the action (`PATCH /actions/:id`) with the arguments it
 * got, `unchecked` set to the indexes (from 0) of the lines left out — all of them: `[]` checks
 * every line, the `food: false` ones too. Without `unchecked`, the `food: false` lines are the ones
 * left out. Nothing else of the arguments may change: the card would be refused.
 */
export const pantryAddCardSchema = z.object({
  kind: z.literal('add'),
  lines: z.array(pantryAddLineSchema).min(1).max(MAX_PANTRY_CARD_LINES),
});

/**
 * The part of an action's card (`actionProposalSchema`, under `pantry`) of Murphy's writes in the
 * stock. Its names may come from a photo: the app shows them as plain text, never as markup nor as
 * instructions.
 */
export const pantryActionCardSchema = z.discriminatedUnion('kind', [pantryAddCardSchema]);

export type PantryAmount = z.infer<typeof pantryAmountSchema>;
export type PantryShown = z.infer<typeof pantryShownSchema>;
export type PantryToolResult = z.infer<typeof pantryToolResultSchema>;
export type PantryAddLine = z.infer<typeof pantryAddLineSchema>;
export type PantryAddCard = z.infer<typeof pantryAddCardSchema>;
export type PantryActionCard = z.infer<typeof pantryActionCardSchema>;
