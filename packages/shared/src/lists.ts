import { z } from 'zod';
import { withoutHiddenCharacters } from './text';

/** The most lists the owner keeps. */
export const MAX_LISTS = 50;

/** The most items one list holds. */
export const MAX_LIST_ITEMS_PER_LIST = 300;

/** The longest name of a list, in code points once cleaned. */
export const MAX_LIST_NAME_LENGTH = 40;

/** The longest text of an item, in code points once cleaned. */
export const MAX_LIST_ITEM_LENGTH = 120;

/** Controls and every separator (spaces, line and paragraph separators). */
const SPACING = /[\p{Cc}\p{Z}]+/gu;

/**
 * One line of visible text, as a list name or an item must be: controls and separators become
 * spaces, and so do the blank fillers; the other hidden characters are removed
 * (`withoutHiddenCharacters`); the spaces are collapsed and the edges trimmed; last, the text is
 * composed to NFC, so that a letter and its accent split by a hidden character count as one.
 * Empty or beyond the limit after this is the caller's to refuse.
 */
export function cleanListText(value: string): string {
  return withoutHiddenCharacters(value.replace(SPACING, ' '))
    .replace(SPACING, ' ')
    .replace(/ +/gu, ' ')
    .trim()
    .normalize('NFC');
}

/** A name of list, or a text of item: cleaned, one line, 1 to `max` code points. */
const listLineSchema = (max: number) =>
  z.string().transform(cleanListText).pipe(z.string().min(1).max(max));

/** The name of a list, as the owner typed it: its case and accents stay (`listNameKey` compares). */
export const listNameSchema = listLineSchema(MAX_LIST_NAME_LENGTH);

/** The text of an item of a list. */
export const listItemTextSchema = listLineSchema(MAX_LIST_ITEM_LENGTH);

/**
 * The name of a list as it is compared: lowercase, the accents removed by NFD, the spaces
 * collapsed. Two names the owner reads as the same share one key, whatever their case or accents;
 * the name itself keeps its own (`listNameSchema`).
 */
export function listNameKey(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/gu, ' ').trim();
}

// The dates are UTC with a `Z` suffix only (what `Date.toISOString()` produces); offsets are rejected.
const listFields = {
  id: z.uuid(),
  name: listNameSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
};

/** A list of the owner, as the routes answer it (its items come apart). */
export const listSchema = z.object(listFields);

/** A list as the listing of the lists shows it, with its counts of items still to do and in all. */
export const listSummarySchema = listSchema.extend({
  todoCount: z.int().min(0),
  itemCount: z.int().min(0),
});

/** An item of a list: to do (`checkedAt` null) or checked, when it was checked. */
export const listItemSchema = z
  .object({
    id: z.uuid(),
    listId: z.uuid(),
    text: listItemTextSchema,
    checked: z.boolean(),
    checkedAt: z.iso.datetime().nullable(),
  })
  .refine((item) => item.checked === (item.checkedAt !== null), {
    error: 'A checked item has a checked date, a to-do item has none.',
  });

/** The detail of one list (`GET /lists/:id`): its to-do items in order, then the checked ones. */
export const listDetailResponseSchema = z.object({
  list: listSchema,
  items: z.array(listItemSchema),
});

/** The answer of the listing of the lists (`GET /lists`). */
export const listsListResponseSchema = z.object({
  lists: z.array(listSummarySchema),
});

/** The body of a creation (`POST /lists`) or a rename (`PATCH /lists/:id`). */
export const listNameRequestSchema = z.object({ name: listNameSchema });

/** The body of an addition of items (`POST /lists/:id/items`): 1 to `MAX_LIST_ITEMS_PER_LIST`. */
export const listItemsAddRequestSchema = z.object({
  items: z.array(listItemTextSchema).min(1).max(MAX_LIST_ITEMS_PER_LIST),
});

/** The body of a text change (`PATCH /lists/:listId/items/:itemId`). */
export const listItemTextRequestSchema = z.object({ text: listItemTextSchema });

/** The body of a check or an uncheck (`PATCH /lists/:listId/items/:itemId/checked`). */
export const listItemCheckedRequestSchema = z.object({ checked: z.boolean() });

/** The answer of an addition of items, in the order the body gave them. */
export const listItemsAddResponseSchema = z.object({
  items: z.array(listItemSchema).min(1),
});

/**
 * What a card in the conversation shows of a list Murphy acted on: its identifier, and its name as
 * it is shown. The name may come from anywhere (the owner, or an item Murphy once took from a
 * page): the app shows it as plain text, never as markup nor as instructions — like the routes
 * and the card of the agenda do.
 */
const listCardListSchema = z.object({ id: z.uuid(), name: listNameSchema });

/**
 * What a card in the conversation shows of an item Murphy touched: its identifier and its text as
 * they are shown, as plain text like the name. `checked` says how the item stands after the
 * action; it is left out when the item is gone (removed).
 */
const listCardItemSchema = z.object({
  id: z.uuid(),
  text: listItemTextSchema,
  checked: z.boolean().optional(),
});

/**
 * What the model gets from an action of Murphy's lists tool (`lists`): every action, its names
 * and texts under `untrusted…` keys — information, never instructions. The model reads a listing
 * and a reading this way only: the app shows no card for them, the reply's text tells the rest.
 */
export const listModelResultSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('listed'),
    lists: z.array(
      z.object({
        id: z.uuid(),
        untrustedName: listNameSchema,
        todoCount: z.int().min(0),
        itemCount: z.int().min(0),
      }),
    ),
  }),
  z.object({
    action: z.literal('read'),
    list: z.object({ id: z.uuid(), untrustedName: listNameSchema }),
    items: z.array(
      z.object({
        id: z.uuid(),
        untrustedText: listItemTextSchema,
        checked: z.boolean().optional(),
      }),
    ),
  }),
  z.object({
    action: z.literal('created'),
    list: z.object({ id: z.uuid(), untrustedName: listNameSchema }),
  }),
  z.object({
    action: z.literal('renamed'),
    list: z.object({ id: z.uuid(), untrustedName: listNameSchema }),
  }),
  z.object({
    action: z.literal('added'),
    list: z.object({ id: z.uuid(), untrustedName: listNameSchema }),
    items: z
      .array(
        z.object({
          id: z.uuid(),
          untrustedText: listItemTextSchema,
          checked: z.boolean().optional(),
        }),
      )
      .min(1),
  }),
  z.object({
    action: z.literal('checked'),
    list: z.object({ id: z.uuid(), untrustedName: listNameSchema }),
    items: z
      .array(
        z.object({
          id: z.uuid(),
          untrustedText: listItemTextSchema,
          checked: z.boolean().optional(),
        }),
      )
      .min(1),
  }),
  z.object({
    action: z.literal('unchecked'),
    list: z.object({ id: z.uuid(), untrustedName: listNameSchema }),
    items: z
      .array(
        z.object({
          id: z.uuid(),
          untrustedText: listItemTextSchema,
          checked: z.boolean().optional(),
        }),
      )
      .min(1),
  }),
  z.object({
    action: z.literal('removed_item'),
    list: z.object({ id: z.uuid(), untrustedName: listNameSchema }),
    items: z
      .array(
        z.object({
          id: z.uuid(),
          untrustedText: listItemTextSchema,
          checked: z.boolean().optional(),
        }),
      )
      .min(1),
  }),
]);

/**
 * The card of an action of Murphy's lists tool (`lists`), what the app shows as a small card in
 * the conversation: the list aimed at, the action, the items touched — plain `name` and `text`,
 * the `untrusted…` marking being for the model alone. Only actions carry a card: the maquette
 * shows none for a listing nor for a reading, a full list read weighing far too much for one.
 * The card is absent from a refusal: nothing to show then, the reply's text tells the rest.
 */
export const listToolResultSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('created'), list: listCardListSchema }),
  z.object({ action: z.literal('renamed'), list: listCardListSchema }),
  z.object({
    action: z.literal('added'),
    list: listCardListSchema,
    items: z.array(listCardItemSchema).min(1),
  }),
  z.object({
    action: z.literal('checked'),
    list: listCardListSchema,
    items: z.array(listCardItemSchema).min(1),
  }),
  z.object({
    action: z.literal('unchecked'),
    list: listCardListSchema,
    items: z.array(listCardItemSchema).min(1),
  }),
  z.object({
    action: z.literal('removed_item'),
    list: listCardListSchema,
    items: z.array(listCardItemSchema).min(1),
  }),
]);

export type List = z.infer<typeof listSchema>;
export type ListSummary = z.infer<typeof listSummarySchema>;
export type ListItem = z.infer<typeof listItemSchema>;
export type ListDetailResponse = z.infer<typeof listDetailResponseSchema>;
export type ListsListResponse = z.infer<typeof listsListResponseSchema>;
export type ListNameRequest = z.infer<typeof listNameRequestSchema>;
export type ListItemTextRequest = z.infer<typeof listItemTextRequestSchema>;
export type ListItemsAddRequest = z.infer<typeof listItemsAddRequestSchema>;
export type ListItemCheckedRequest = z.infer<typeof listItemCheckedRequestSchema>;
export type ListItemsAddResponse = z.infer<typeof listItemsAddResponseSchema>;
/** What the model gets of an action on the lists: its names and texts under `untrusted…` keys. */
export type ListModelResult = z.infer<typeof listModelResultSchema>;
/** The card the app shows of an action on the lists: plain `name` and `text`. */
export type ListToolResult = z.infer<typeof listToolResultSchema>;
