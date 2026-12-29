import { listNameSchema } from '@murphy/shared';
import { z } from 'zod';

import { FIXED_LIST } from '../db/lists.js';
import { listByName } from '../db/lists.js';
import { ambiguousRefusal, FIXED_LIST_REFUSAL } from './lists.js';
import { ProposalGone } from './proposeAction.js';
import type { ToolDefinition, ToolResult } from './registry.js';

/** The tool's name, as the model calls it. */
export const LISTS_DELETE_TOOL_NAME = 'lists_delete';

// For the model, which tells the owner: fixed, without the name of the list.
export const LIST_DELETE_UNKNOWN =
  'Not proposed: no list of that name. Read the lists with lists (action list), and name one of ' +
  'them, whatever the case or the accents of its name. Never create a list on your own.';
const LIST_DELETE_UNKNOWN_FOR_OWNER = 'Aucune liste ne porte ce nom.';
const LIST_DELETE_AMBIGUOUS_FOR_OWNER = 'Plusieurs listes répondent à ce nom.';
const NO_ACTION = 'Not carried out: no action to carry out.';
// For the model, at the confirmation: fixed, without the name of the list.
const LIST_DELETE_GONE = 'Not deleted: the list is no longer there.';
const LIST_DELETE_CHANGED =
  'Not deleted: the list changed since it was proposed. Read it with lists, and propose its ' +
  'deletion again.';

/** The key the server arguments live under: the model never sends it. */
const SERVER_ARGS_KEY = 'target';

/**
 * The list the deletion acts on, frozen at the proposal: its identifier, its name as the card
 * showed it, and the identifiers of its items — what the confirmation checks the list against,
 * so that it deletes what the owner read, never what the list became. The identifiers, sorted,
 * and not a version of the list: a check, an uncheck or a reorder do not change what the owner
 * read, and must not stand between the owner and the deletion they confirmed.
 */
const targetSchema = z.object({
  id: z.uuid(),
  name: listNameSchema,
  items: z.array(z.uuid()).describe('The ids of the items of the list, sorted.'),
});

const deleteParameters = z.object({
  target: targetSchema.optional(),
  list: z
    .string()
    .min(1)
    .describe(
      'The name of the list to delete, whatever its case or its accents, as an earlier result of ' +
        'lists gave it.',
    ),
});

type DeleteArgs = z.output<typeof deleteParameters>;
type Target = z.output<typeof targetSchema>;

/**
 * The title of the card, as the maquette writes it under « Supprimer la liste » (the app's
 * heading): the list, then how much it holds — « Idées cadeaux · 5 éléments ».
 */
function deleteTitle(target: Target): string {
  const itemCount = target.items.length;
  const held =
    itemCount === 0 ? 'vide' : itemCount === 1 ? '1 élément' : `${String(itemCount)} éléments`;
  return `${target.name} · ${held}`;
}

/** What the owner reads of the list that will go: what is removed, then the finality of it. */
function deleteDetail(target: Target): string {
  const list = `La liste « ${target.name} »`;
  const itemCount = target.items.length;
  const removed =
    itemCount === 0
      ? `${list} sera supprimée. Elle est vide.`
      : itemCount === 1
        ? `${list} et son seul élément seront supprimés.`
        : `${list} et ses ${String(itemCount)} éléments seront supprimés.`;
  return `${removed} Cette action est définitive.`;
}

/**
 * The tool that proposes to delete a whole list of the owner, its items with it. A `write` tool:
 * the call of the model only proposes it; confirmed, the list is removed — the very one the card
 * showed, checked against the version and the shape it was frozen with. Nothing to read from a
 * service, the list being local.
 */
export function createListsDeleteTool(): ToolDefinition<typeof deleteParameters> {
  const definition: ToolDefinition<typeof deleteParameters> = {
    name: LISTS_DELETE_TOOL_NAME,
    description:
      'Propose to delete a whole list of the owner, its items with it. Nothing is deleted: the ' +
      'owner reads it on a card, and deletes it. Name the list by its name, whatever its case or ' +
      'its accents, one an earlier result of lists gave; read the lists with lists first. Never ' +
      'say it is done: the owner confirms it on the card first.',
    parameters: deleteParameters,
    kind: 'write',
    labels: [],
    serverArgs: {
      key: SERVER_ARGS_KEY,
      collect: (context, modelArgs) => {
        const { list } = modelArgs as { list: string };
        const aimed = listByName(context.db.lists, list);
        if ('matches' in aimed) {
          // Several lists meet the name once the articles are dropped: the tool never chooses
          // which to delete, the model names one exactly.
          if (aimed.matches.length > 1) {
            throw new ProposalGone(
              ambiguousRefusal(aimed.matches),
              LIST_DELETE_AMBIGUOUS_FOR_OWNER,
            );
          }
          // Gone before anything was proposed, at a call of the model as at a review: nothing
          // stands for the card to act on.
          throw new ProposalGone(LIST_DELETE_UNKNOWN, LIST_DELETE_UNKNOWN_FOR_OWNER);
        }
        const found = aimed.list;
        // « À faire » is fixed (#457): no card to delete it, the model tells the owner why.
        if (found.fixed) throw new ProposalGone(FIXED_LIST_REFUSAL, FIXED_LIST);
        return {
          id: found.id,
          name: found.name,
          items: (context.db.lists.get(found.id)?.items ?? [])
            .map(({ id: itemId }) => itemId)
            .sort(),
        };
      },
    },
    proposal: (rawArgs) => {
      const args = rawArgs as DeleteArgs;
      const target = args.target;
      if (target === undefined) throw new Error(`No server arguments: ${LISTS_DELETE_TOOL_NAME}`);
      return {
        title: deleteTitle(target),
        detail: deleteDetail(target),
      };
    },
    execute: (args, context): Promise<ToolResult> => {
      const { actionId } = context;
      if (actionId === undefined) return Promise.resolve({ ok: false, error: NO_ACTION });
      const target = args.target;
      if (target === undefined) return Promise.resolve({ ok: false, error: NO_ACTION });
      const read = context.db.lists.get(target.id);
      // Gone between the proposal and the confirmation, whatever brought it there: the list the
      // card showed is no longer the one to delete.
      if (read === undefined) {
        return Promise.resolve({ ok: false, error: LIST_DELETE_GONE, failure: 'gone' });
      }
      // Fixed since the card, by the upgrade that made « À faire » of it (#457): never deleted.
      if (read.list.fixed) {
        return Promise.resolve({ ok: false, error: FIXED_LIST_REFUSAL, failure: 'changed' });
      }
      // Renamed, or its items added to or taken from since the card: the owner read another
      // list. The frozen name and the set of the ids of the items say what the card showed; a
      // check, an uncheck or a reorder change none of them, and do not stand in the way.
      const items = read.items.map(({ id }) => id).sort();
      const sameItems =
        items.length === target.items.length &&
        target.items.every((itemId, index) => itemId === items[index]);
      if (read.list.name !== target.name || !sameItems) {
        return Promise.resolve({ ok: false, error: LIST_DELETE_CHANGED, failure: 'changed' });
      }
      context.db.lists.remove(target.id);
      return Promise.resolve({ ok: true, value: { label: 'Liste supprimée' } });
    },
  };
  return definition;
}
