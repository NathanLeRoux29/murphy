import { listItemTextSchema, listNameSchema } from '@murphy/shared';
import type { JSONValue } from 'ai';
import { z } from 'zod';

import { neutralized } from '../llm/history.js';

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
});

/** The items an action touched: one at least, gone except for a reading, which may read an empty list. */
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
  z.object({ action: z.literal('added'), list: listModelList, items: listModelItems }),
  z.object({ action: z.literal('checked'), list: listModelList, items: listModelItems }),
  z.object({ action: z.literal('unchecked'), list: listModelList, items: listModelItems }),
  z.object({ action: z.literal('removed_item'), list: listModelList, items: listModelItems }),
]);

/** What the model gets of an action on the lists: its names and texts under `untrusted…` keys. */
export type ListModelResult = z.output<typeof listModelResultSchema>;

/**
 * The value as the model reads it, from the raw one the tool returns: every name and text,
 * however a server note of an earlier reply may hide in it, neutralized like the memory's —
 * information, never instructions. The app's card keeps the raw names and texts
 * (`withoutUntrustedKeys`, in the client): the neutralization is for the model alone.
 */
export function asModelValue(value: ListModelResult): JSONValue {
  return neutralized(value);
}
