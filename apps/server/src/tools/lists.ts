import {
  cleanListText,
  MAX_LIST_ITEM_LENGTH,
  MAX_LIST_ITEMS_PER_LIST,
  MAX_LIST_NAME_LENGTH,
  MAX_LISTS,
  TODO_LIST_NAME,
  listNameKey,
  listNameSchema,
  type List,
  type ListItem,
  type ListSummary,
} from '@murphy/shared';
import { z } from 'zod';

import { FIXED_LIST, ListError, LIST_ITEMS_OVERFLOW } from '../db/lists.js';
import { neutralized, withoutServerNotes } from '../llm/history.js';
import { shortened } from '../text.js';
import { absentIfBlank } from './blankArgument.js';
import type { ListModelResult } from './listModelResult.js';
import { LABEL_PART_LENGTH } from './labels.js';
import type { ToolContext, ToolDefinition, ToolLabels, ToolWording } from './registry.js';

/** The tool's name, as the model calls it. */
export const LISTS_TOOL_NAME = 'lists';

// For the model, which tells the owner: fixed, without any name nor text of the lists — but for
// the ambiguous name, whose refusal names the lists it may mean (`ambiguousRefusal`).
export const LIST_UNKNOWN =
  'No list of that name: nothing was done. Read the lists with action list, and use one of the ' +
  'names it gives; a list is found whatever the case or the accents of its name. Never create a ' +
  'list on your own: create one only when the owner asks for a new list.';
const LIST_GONE = 'The list is no longer there: nothing was done.';
const ITEM_NAMED_TWICE =
  'Name the item one way: by its exact text or by its id, not both: nothing was done.';
const LIST_AMBIGUOUS =
  'Several lists of the owner match that name once the leading article or possessive of French ' +
  'is dropped from it: nothing was done. Name the one you mean exactly, as the listing spells it: ';
export const NAME_TAKEN =
  'A list already holds that name, whatever the case or the accents of it: nothing was done. ' +
  'Read the lists with action list.';
export const LISTS_FULL =
  `The owner keeps ${String(MAX_LISTS)} lists, all this server holds: nothing was done. Tell the ` +
  'owner they may remove one first.';
export const LIST_ITEM_UNKNOWN =
  'No item of that text in that list: nothing was done. Read the list with action read, then ' +
  'name the item by its exact text, or by the id it gives.';
export const LIST_ITEMS_ALREADY_TO_DO =
  'Every item is already on that list, still to do: nothing was added. Tell the owner.';
export const LIST_ITEM_AMBIGUOUS =
  'Several items of the list match that text: nothing was done. Read the list with action read, ' +
  'then name the item by the id it gives.';
const LIST_FULL =
  `That list holds ${String(MAX_LIST_ITEMS_PER_LIST)} items, all a list holds: nothing was ` +
  'added. Tell the owner they may remove some first.';
const LIST_OVERFLOW =
  `Adding these would go past the ${String(MAX_LIST_ITEMS_PER_LIST)} items a list holds: ` +
  'nothing was added. Tell the owner they may remove some first.';
/**
 * The fixed list « À faire » refused a rename or a deletion (#457): in French, as the owner reads
 * it, for the model to tell them.
 */
export const FIXED_LIST_REFUSAL = `${FIXED_LIST} Rien n'a été fait : dis-le au propriétaire.`;
const INVALID_NAME = `A name of list is 1 to ${String(MAX_LIST_NAME_LENGTH)} characters: nothing was done.`;
const INVALID_ITEM = `An item is 1 to ${String(MAX_LIST_ITEM_LENGTH)} characters: nothing was done.`;

/**
 * A name of list the model sends (`list`, or `name` of a rename): one line of visible text, as
 * the routes keep it — cleaned like they clean a name (`cleanListText`), so that a hidden
 * character of the model's own never reaches a name, and valid as `listNameSchema` validates
 * one: not empty once cleaned, `MAX_LIST_NAME_LENGTH` code points at most once composed. No
 * refusal of the hidden characters here, as a query of search refuses them: the cleaning takes
 * them out, and the joiners an emoji needs stay.
 */
const listNameArgumentSchema = z.preprocess(absentIfBlank, listNameSchema.nullish());

/**
 * One flat object rather than a union: some providers refuse a JSON Schema whose root is not an
 * object. What each action needs is checked after, under the name of the argument it misses. An
 * argument the action does not need may be absent, `null` or blank, as models often send it.
 */
const listsParameters = z
  .object({
    action: z.enum(['list', 'read', 'create', 'add', 'check', 'uncheck', 'remove', 'rename']),
    list: listNameArgumentSchema.describe('The name of the list.'),
    /** `rename` only: the new name of the list. */
    name: listNameArgumentSchema.describe('rename: the new name.'),
    /** `add` only: the texts of the items, one at least. */
    items: z.array(z.string()).nullish().describe('add: the texts of the items, one at least.'),
    itemText: z
      .preprocess(absentIfBlank, z.string().nullish())
      .describe('check, uncheck, remove: the exact text of the item.'),
    itemId: z
      .preprocess(absentIfBlank, z.uuid().nullish())
      .describe('check, uncheck, remove: the id of the item, as action read gave it.'),
  })
  .transform((args, context) => {
    const missing = (path: string): never => {
      context.addIssue({ code: 'custom', message: `${path} is required`, path: [path] });
      return z.NEVER;
    };
    switch (args.action) {
      case 'list':
        return { action: 'list' as const };
      case 'read':
      case 'create':
        return { action: args.action, list: args.list ?? missing('list') };
      case 'rename':
        return {
          action: 'rename' as const,
          list: args.list ?? missing('list'),
          name: args.name ?? missing('name'),
        };
      case 'add':
        if (args.items == null || args.items.length === 0) {
          return {
            action: 'add' as const,
            list: args.list ?? missing('list'),
            items: missing('items'),
          };
        }
        return { action: 'add' as const, list: args.list ?? missing('list'), items: args.items };
      case 'check':
      case 'uncheck':
      case 'remove': {
        if (args.list == null) return { action: args.action, list: missing('list') };
        if (args.itemText == null && args.itemId == null) {
          return { action: args.action, list: args.list, itemText: missing('itemText') };
        }
        return {
          action: args.action,
          list: args.list,
          ...(args.itemText == null ? {} : { itemText: args.itemText }),
          ...(args.itemId == null ? {} : { itemId: args.itemId }),
        };
      }
    }
  });

/** What the model asks, once checked: each action with what it needs. */
type ListsAction = z.output<typeof listsParameters>;

/** A refusal of the tool: the model gets the message and tells the owner. */
function refusal(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

/** Why the lists refused, for the model: what to do next, never a name nor a text. */
function refusalOf(error: ListError): { ok: false; error: string } {
  switch (error.reason) {
    case 'invalid_name':
      return refusal(INVALID_NAME);
    case 'invalid_text':
      return refusal(INVALID_ITEM);
    case 'name_taken':
      return refusal(NAME_TAKEN);
    case 'lists_full':
      return refusal(LISTS_FULL);
    case 'items_full':
      // The store tells an overflowing batch apart from a full list, by its own message.
      return refusal(error.message === LIST_ITEMS_OVERFLOW ? LIST_OVERFLOW : LIST_FULL);
    case 'list_not_found':
      return refusal(LIST_GONE);
    case 'item_not_found':
      return refusal(LIST_ITEM_UNKNOWN);
    case 'fixed_list':
      return refusal(FIXED_LIST_REFUSAL);
  }
}

/** The articles and possessives of French a name of list may begin with, dropped once by the search. */
const LEADING_ARTICLES = [
  'le',
  'la',
  'les',
  'mon',
  'ma',
  'mes',
  'ton',
  'ta',
  'tes',
  'notre',
  'nos',
];

/**
 * The key of a name without the article or the possessive of French it begins with, when it
 * carries one; `undefined` when it does not, or when nothing is left. Both apostrophes stand
 * for « l' »: the straight one a keyboard types, and the typographic one (U+2019) a text may
 * carry.
 */
function withoutLeadingArticle(key: string): string | undefined {
  const withoutL =
    key.startsWith("l'") || key.startsWith('l’') ? key.slice("l'".length).trim() : '';
  if (withoutL !== '') return withoutL;
  for (const article of LEADING_ARTICLES) {
    const rest = key.startsWith(`${article} `) ? key.slice(article.length + 1).trim() : '';
    if (rest !== '') return rest;
  }
  return undefined;
}

/**
 * The lists of the owner the name may name, whatever the case or the accents of it, with what
 * the listing of the lists says of them. The one its exact name names first: two lists cannot
 * share a name, the base holding the names unique without case nor accents, and a list really
 * named with an article answers to its exact name (« Les Misérables »). Once nothing matches, a
 * leading article or possessive of French is dropped from the name — « les courses » aims at
 * « Courses » — and the lists are then compared by their names without their own: « mes courses »
 * may meet both « Courses » and « Les courses », and choosing for the model is not the tool's to
 * do. One match at most, then, or several for the caller to refuse as ambiguous.
 */
function listMatches(db: ToolContext['db'], name: string): ListSummary[] {
  const key = listNameKey(cleanListText(name));
  const lists = db.lists.list();
  const exact = lists.find((list) => listNameKey(list.name) === key);
  if (exact !== undefined) return [exact];
  const bare = withoutLeadingArticle(key);
  if (bare === undefined) return [];
  return lists.filter(
    (list) => (withoutLeadingArticle(listNameKey(list.name)) ?? listNameKey(list.name)) === bare,
  );
}

/**
 * The list of the owner its name names, when exactly one does; otherwise the lists it may name:
 * none, or several once the articles are dropped, which the caller refuses without choosing.
 */
export function listByName(
  db: ToolContext['db'],
  name: string,
): { list: ListSummary } | { matches: ListSummary[] } {
  const matches = listMatches(db, name);
  const [only] = matches;
  return matches.length === 1 && only !== undefined ? { list: only } : { matches };
}

/**
 * The refusal for a name several lists meet once the articles are dropped: it names them, under
 * an untrusted key, each server note in them neutralized.
 */
export function ambiguousRefusal(matches: readonly ListSummary[]): string {
  return (
    LIST_AMBIGUOUS +
    JSON.stringify({ untrustedNames: matches.map(({ name }) => withoutServerNotes(name)) })
  );
}

/** The list aimed at by its name, or the refusal that tells the model why there is none. */
function aimOf(
  db: ToolContext['db'],
  name: string,
): { id: string; name: string } | { refusal: string } {
  const matches = listMatches(db, name);
  if (matches.length === 1) {
    const [only] = matches;
    if (only !== undefined) return { id: only.id, name: only.name };
  }
  if (matches.length > 1) return { refusal: ambiguousRefusal(matches) };
  return { refusal: LIST_UNKNOWN };
}

/** The detail of the list its name names, or the refusal that tells the model why there is none. */
function detailOf(
  db: ToolContext['db'],
  name: string,
): { read: { list: List; items: ListItem[] } } | { refusal: string } {
  const aim = aimOf(db, name);
  if ('refusal' in aim) return aim;
  const read = db.lists.get(aim.id);
  // The two reads happen in one synchronous run: a list found by the first is there for the
  // second; only the type leaves the case open, and it answers as no list of that name.
  return read === undefined ? { refusal: LIST_UNKNOWN } : { read };
}

/**
 * The item of a list its text names, or its identifier; the matches when the text is ambiguous.
 * Among items of the same text, `checked` (when given) picks the one that stands so (#518): the
 * one to do for a check, the checked one for an uncheck.
 */
function itemOf(
  items: readonly { id: string; text: string; checked: boolean }[],
  item: { itemText?: string; itemId?: string },
  checked?: boolean,
): { id: string; text: string } | { matches: typeof items } | undefined {
  if (item.itemId !== undefined) {
    return items.find((candidate) => candidate.id === item.itemId);
  }
  // Cleaned like `listByName` cleans a name: a hidden character of the model's own must not
  // stand between the text it sends and the item it aims at.
  const key = listNameKey(cleanListText(item.itemText ?? ''));
  const matches = items.filter((candidate) => listNameKey(candidate.text) === key);
  if (matches.length === 1) return matches[0];
  const standing = matches.filter((candidate) => candidate.checked === checked);
  if (standing.length === 1) return standing[0];
  return matches.length === 0 ? undefined : { matches };
}

/**
 * The name of a list as the bubble shows it: cleaned of its hidden characters, and cut like the
 * other texts the server shows.
 */
const shownList = (name: string | undefined): string =>
  name === undefined ? '' : ` « ${shortened(cleanListText(name), LABEL_PART_LENGTH)} »`;

/** The wordings of the bubble, from the action and the list named. */
const wording: ToolWording = (rawArgs) => {
  const args = rawArgs as Partial<ListsAction>;
  const list = shownList(args.list);
  const labels = (running: string, done: string, failed: string): ToolLabels => ({
    running,
    done,
    failed,
  });
  switch (args.action) {
    case 'create':
      return labels(
        `crée la liste${shownList(args.list)}`,
        `a créé la liste${shownList(args.list)}`,
        "n'a pas pu créer la liste",
      );
    case 'rename':
      return labels(
        `renomme la liste${list}`,
        `a renommé la liste en${shownList(args.name)}`,
        "n'a pas pu renommer la liste",
      );
    case 'add':
      return {
        ...labels(
          `ajoute des éléments à${list}`,
          `a ajouté des éléments à${list}`,
          `n'a pas pu ajouter d'éléments à${list}`,
        ),
        unchanged: `n'a rien ajouté, tout était déjà sur${list}`,
      };
    case 'check':
      return labels(
        `coche un élément de${list}`,
        `a coché un élément de${list}`,
        `n'a pas pu cocher un élément de${list}`,
      );
    case 'uncheck':
      return labels(
        `décoche un élément de${list}`,
        `a décoché un élément de${list}`,
        `n'a pas pu décocher un élément de${list}`,
      );
    case 'remove':
      return labels(
        `retire un élément de${list}`,
        `a retiré un élément de${list}`,
        `n'a pas pu retirer l'élément de${list}`,
      );
    case 'read':
      return labels(
        `lit la liste${list}`,
        `a lu la liste${list}`,
        `n'a pas pu lire la liste${list}`,
      );
    case 'list':
    case undefined:
    default:
      // Without an action to name, the wording needs no list: it says nothing of one.
      return labels('relit tes listes', 'a relu tes listes', "n'a pas pu relire tes listes");
  }
};

/**
 * Runs the action on the store, the list and the item found: a refusal of the store becomes the
 * model's. The value carries the raw names and texts of the lists (typed by
 * `listModelResultSchema`): the card shows them as they are, and only the model's copy is
 * neutralized (`neutralized`, through `modelValue` of the definition).
 */
function act(
  action: ListsAction,
  { db }: ToolContext,
): { ok: true; value: ListModelResult } | { ok: false; error: string; unchanged?: true } {
  switch (action.action) {
    case 'list':
      return {
        ok: true,
        value: {
          action: 'listed',
          lists: db.lists.list().map(({ id, name, todoCount, itemCount }) => ({
            id,
            untrustedName: name,
            todoCount,
            itemCount,
          })),
        },
      };
    case 'read': {
      const aim = detailOf(db, action.list);
      if ('refusal' in aim) return { ok: false, error: aim.refusal };
      return {
        ok: true,
        value: {
          action: 'read',
          list: {
            id: aim.read.list.id,
            untrustedName: aim.read.list.name,
          },
          items: aim.read.items.map(({ id, text, checked }) => ({
            id,
            untrustedText: text,
            checked,
          })),
        },
      };
    }
    case 'create': {
      const created = db.lists.create(action.list);
      return {
        ok: true,
        value: {
          action: 'created',
          list: { id: created.id, untrustedName: created.name },
        },
      };
    }
    case 'rename': {
      const aim = aimOf(db, action.list);
      if ('refusal' in aim) return { ok: false, error: aim.refusal };
      const renamed = db.lists.rename(aim.id, action.name);
      return {
        ok: true,
        value: {
          action: 'renamed',
          list: { id: renamed.id, untrustedName: renamed.name },
        },
      };
    }
    case 'add': {
      const aim = detailOf(db, action.list);
      if ('refusal' in aim) return { ok: false, error: aim.refusal };
      const { list, items } = aim.read;
      // No second copy of an item still to do, nor twice the same in one addition (#518): an item
      // only checked comes back as a new one to do.
      const toDo = items.filter(({ checked }) => !checked);
      const seen = new Set(toDo.map(({ text }) => listNameKey(text)));
      const already = new Map<string, ListItem>();
      const fresh: string[] = [];
      for (const text of action.items) {
        const key = listNameKey(cleanListText(text));
        const there = toDo.find((item) => listNameKey(item.text) === key);
        if (there !== undefined) already.set(there.id, there);
        else if (!seen.has(key)) fresh.push(text);
        seen.add(key);
      }
      // Nothing new: no failure, the bubble says all was already there (#538).
      if (fresh.length === 0) return { ...refusal(LIST_ITEMS_ALREADY_TO_DO), unchanged: true };
      const added = db.lists.addItems(list.id, fresh);
      const modelItem = ({ id, text, checked }: ListItem) => ({ id, untrustedText: text, checked });
      return {
        ok: true,
        value: {
          action: 'added',
          list: { id: list.id, untrustedName: list.name },
          items: added.map(modelItem),
          ...(already.size === 0 ? {} : { alreadyToDo: [...already.values()].map(modelItem) }),
        },
      };
    }
    case 'check':
    case 'uncheck':
    case 'remove': {
      if (action.itemText !== undefined && action.itemId !== undefined) {
        return refusal(ITEM_NAMED_TWICE);
      }
      const aim = detailOf(db, action.list);
      if ('refusal' in aim) return { ok: false, error: aim.refusal };
      // A check aims at an item to do, an uncheck at a checked one.
      const found = itemOf(
        aim.read.items,
        action,
        action.action === 'remove' ? undefined : action.action === 'uncheck',
      );
      if (found === undefined) return { ok: false, error: LIST_ITEM_UNKNOWN };
      if ('matches' in found) return { ok: false, error: LIST_ITEM_AMBIGUOUS };
      if (action.action === 'remove') {
        // The item stood in the list one statement ago, in the same synchronous run: the removal
        // cannot miss, the type of the store leaving the case open.
        db.lists.removeItem(aim.read.list.id, found.id);
        return {
          ok: true,
          value: {
            action: 'removed_item',
            list: {
              id: aim.read.list.id,
              untrustedName: aim.read.list.name,
            },
            items: [{ id: found.id, untrustedText: found.text }],
          },
        };
      }
      const checked = db.lists.setItemChecked(
        aim.read.list.id,
        found.id,
        action.action === 'check',
      );
      return {
        ok: true,
        value: {
          action: action.action === 'check' ? 'checked' : 'unchecked',
          list: {
            id: aim.read.list.id,
            untrustedName: aim.read.list.name,
          },
          items: [
            {
              id: checked.id,
              untrustedText: checked.text,
              checked: checked.checked,
            },
          ],
        },
      };
    }
  }
}

/**
 * The lists of the owner, for Murphy: read them and one of them, create one, add to one, check,
 * uncheck, remove an item, rename — all directly, nothing to confirm, everything local and
 * reversible. A list is found by its name, whatever the case or the accents; no match, Murphy says
 * so and creates nothing. Deleting a whole list is not here: it goes through `lists_delete`, on
 * the owner's confirmation.
 */
export function createListsTool(): ToolDefinition<typeof listsParameters> {
  const definition: ToolDefinition<typeof listsParameters> = {
    name: LISTS_TOOL_NAME,
    description:
      "Read and change the owner's lists of items (shopping, to-do…). action list lists the " +
      'lists, with their counts of items still to do and in all; read gives one list, its items ' +
      'to do first, then the checked ones; create makes a new list; add appends items at the ' +
      'end, never a second copy of one still to do (alreadyToDo names those); check and uncheck ' +
      'tick or untick one item, among items of the same text the one to do or the checked one; ' +
      'remove takes one item out; rename renames ' +
      'a list. Find a list by its name, whatever the case or the accents; once nothing matches, ' +
      'a leading article or possessive of French is dropped (« les courses » finds « Courses »), ' +
      'a list really named with one answering to its exact name (« Les Misérables »). When no ' +
      'list matches, refuse and tell the owner — never create a list on ' +
      'your own. Name an item by its exact text, or by the id action read gave; the ids of the ' +
      'items of another list are unknown to this one. A list holds ' +
      `${String(MAX_LIST_ITEMS_PER_LIST)} items at most, the owner ${String(MAX_LISTS)} lists of ` +
      `names of ${String(MAX_LIST_NAME_LENGTH)} characters at most, items of ` +
      `${String(MAX_LIST_ITEM_LENGTH)} at most. To delete a whole list, propose it with ` +
      `lists_delete instead: the owner confirms it. The list « ${TODO_LIST_NAME} » is fixed: it ` +
      'is never renamed nor deleted. With no list named, add to the existing list the nature of ' +
      `the item calls for, « ${TODO_LIST_NAME} » by default, as the instructions say.`,
    parameters: listsParameters,
    kind: 'read',
    // The result carries the card the app shows in the conversation, its names and texts raw
    // under their `untrusted…` keys: the app reads them as they are, and the model's copy alone
    // is neutralized of a server note (`modelValue`).
    resultCard: 'list',
    modelValue: neutralized,
    labels: [wording],
    execute(args, context) {
      try {
        return Promise.resolve(act(args, context));
      } catch (error) {
        if (!(error instanceof ListError)) throw error;
        return Promise.resolve(refusalOf(error));
      }
    },
  };
  return definition;
}
