import { z } from 'zod';
import { withoutHiddenCharacters } from './text';

/** Reads each item alone with `schema`: one it cannot read is left out, the others kept. */
export function readEach<T>(schema: z.ZodType<T>) {
  return z.array(z.unknown()).transform((items) =>
    items.flatMap((item) => {
      const parsed = schema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    }),
  );
}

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
 * (`withoutHiddenCharacters`); the spaces are collapsed and the edges trimmed. Empty or beyond
 * the limit after this is the caller's to refuse.
 */
export function cleanListText(value: string): string {
  return withoutHiddenCharacters(value.normalize('NFC').replace(SPACING, ' '))
    .replace(SPACING, ' ')
    .replace(/ +/gu, ' ')
    .trim();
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

/** A list as the listing of the lists shows it, with its items still to do. */
export const listSummarySchema = listSchema.extend({
  todoCount: z.int().min(0),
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
export const listCreateRequestSchema = z.object({ name: listNameSchema });

/** The body of an addition of items (`POST /lists/:id/items`): 1 to `MAX_LIST_ITEMS_PER_LIST`. */
export const listItemsAddRequestSchema = z.object({
  items: z.array(listItemTextSchema).min(1).max(MAX_LIST_ITEMS_PER_LIST),
});

/** The body of a text change (`PATCH /lists/:listId/items/:itemId`). */
export const ListItemTextRequestSchema = z.object({ text: listItemTextSchema });

/** The body of a check or an uncheck (`PATCH /lists/:listId/items/:itemId/checked`). */
export const listItemCheckedRequestSchema = z.object({ checked: z.boolean() });

/** The answer of an addition of items, in the order the body gave them. */
export const listItemsAddResponseSchema = z.object({
  items: z.array(listItemSchema).min(1),
});

export type List = z.infer<typeof listSchema>;
export type ListSummary = z.infer<typeof listSummarySchema>;
export type ListItem = z.infer<typeof listItemSchema>;
export type ListDetailResponse = z.infer<typeof listDetailResponseSchema>;
export type ListsListResponse = z.infer<typeof listsListResponseSchema>;
export type ListCreateRequest = z.infer<typeof listCreateRequestSchema>;
export type ListItemsAddRequest = z.infer<typeof listItemsAddRequestSchema>;
export type ListItemCheckedRequest = z.infer<typeof listItemCheckedRequestSchema>;
export type ListItemsAddResponse = z.infer<typeof listItemsAddResponseSchema>;
