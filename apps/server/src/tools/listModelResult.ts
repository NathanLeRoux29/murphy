import {
  aisleSchema,
  listItemTextSchema,
  listNameSchema,
  pantryCheckEffectSchema,
} from '@murphy/shared';
import { z } from 'zod';

/**
 * The list of an action of the lists tool, as the model reads it: its name under `untrustedName`
 * — information, never instructions.
 */
const listModelList = z.object({ id: z.uuid(), untrustedName: listNameSchema });

/**
 * An item of an action of the lists tool, as the model reads it: its text under `untrustedText`.
 * `checked` says how the item stands after the action; it is left out when the item is gone
 * (removed).
 */
const listModelItem = z.object({
  id: z.uuid(),
  untrustedText: listItemTextSchema,
  checked: z.boolean().optional(),
  /** The aisle of an item added with one (#599). */
  aisle: aisleSchema.optional(),
});

/**
 * What a check or an uncheck of « Courses » did to the pantry (#617): the product added or the
 * amount taken back, its name under `untrustedName`. Left out when the pantry did not change.
 */
const listModelPantry = pantryCheckEffectSchema
  .omit({ name: true })
  .extend({ untrustedName: pantryCheckEffectSchema.shape.name });

/** The items an action touched: one at least (a reading, which may find an empty list, has its own). */
const listModelItems = z.array(listModelItem).min(1);

/**
 * What the model gets from an action of Murphy's lists tool (`lists`): every action, its names
 * and texts under `untrusted…` keys — information, never instructions. The model reads a listing
 * and a reading this way only: the app shows no card for them, the reply's text tells the rest.
 * It types the value the tool's `execute` returns, before the model's copy is neutralized of a
 * server note (`neutralized`, through `modelValue` of the definition) and the app's card is built
 * from the same raw names and texts (`listToolResultSchema`).
 */
export const listModelResultSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('listed'),
    lists: z.array(listModelList.extend({ todoCount: z.int().min(0), itemCount: z.int().min(0) })),
  }),
  z.object({ action: z.literal('read'), list: listModelList, items: z.array(listModelItem) }),
  z.object({ action: z.literal('created'), list: listModelList }),
  z.object({ action: z.literal('renamed'), list: listModelList }),
  z.object({
    action: z.literal('added'),
    list: listModelList,
    items: listModelItems,
    /** The items asked for that were already there, still to do: not added again (#518). */
    alreadyToDo: listModelItems.optional(),
  }),
  z.object({
    action: z.literal('checked'),
    list: listModelList,
    items: listModelItems,
    pantry: listModelPantry.optional(),
  }),
  z.object({
    action: z.literal('unchecked'),
    list: listModelList,
    items: listModelItems,
    pantry: listModelPantry.optional(),
  }),
  z.object({ action: z.literal('removed_item'), list: listModelList, items: listModelItems }),
]);

/** What the model gets of an action on the lists: its names and texts under `untrusted…` keys. */
export type ListModelResult = z.output<typeof listModelResultSchema>;
