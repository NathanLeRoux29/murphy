import { listNameSchema } from '@murphy/shared';
import { z } from 'zod';

import { listByName } from './lists.js';
import { ProposalRefusal } from './proposeAction.js';
import type { ToolDefinition, ToolResult } from './registry.js';

/** The tool's name, as the model calls it. */
export const LISTS_DELETE_TOOL_NAME = 'lists_delete';

// For the model, which tells the owner: fixed, without the name of the list.
export const LIST_DELETE_UNKNOWN =
  'Not proposed: no list of that name. Read the lists with lists (action list), and name one of ' +
  'them, whatever the case or the accents of its name. Never create a list on your own.';
export const LIST_DELETE_UNKNOWN_FOR_OWNER = 'Aucune liste ne porte ce nom.';
export const LIST_DELETE_AMBIGUOUS_FOR_MODEL =
  'Not proposed: several lists stand under that name. This should not happen; ask the owner to ' +
  'rename one of them.';
const LIST_DELETE_AMBIGUOUS_FOR_OWNER =
  'Plusieurs listes portent ce nom : renomme d’abord l’une d’elles.';
const NO_ACTION = 'Not carried out: no action to carry out.';

/** The key the server arguments live under: the model never sends it. */
const SERVER_ARGS_KEY = 'target';

/** The list the deletion acts on, frozen at the proposal: its id, its name, its items. */
const targetSchema = z.object({
  id: z.uuid(),
  name: listNameSchema,
  itemCount: z.number().int().min(0),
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

/** What the owner reads of the list that will go: what is removed, then the finality of it. */
function deleteDetail(target: Target): string {
  const list = `La liste « ${target.name} »`;
  const removed =
    target.itemCount === 0
      ? `${list} sera supprimée. Elle est vide.`
      : target.itemCount === 1
        ? `${list} et son seul élément seront supprimés.`
        : `${list} et ses ${String(target.itemCount)} éléments seront supprimés.`;
  return `${removed} Cette action est définitive.`;
}

/**
 * The tool that proposes to delete a whole list of the owner, its items with it. A `write` tool:
 * the call of the model only proposes it; confirmed, the list is removed. Nothing to read from a
 * service, the list being local; and the deletion is idempotent — a list already gone at the
 * confirmation answers done, for that was asked.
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
        const found = listByName(context.db, list);
        if (found === 'ambiguous') {
          throw new ProposalRefusal(
            LIST_DELETE_AMBIGUOUS_FOR_MODEL,
            LIST_DELETE_AMBIGUOUS_FOR_OWNER,
          );
        }
        if (found === undefined) {
          throw new ProposalRefusal(LIST_DELETE_UNKNOWN, LIST_DELETE_UNKNOWN_FOR_OWNER);
        }
        return {
          id: found.id,
          name: found.name,
          itemCount: context.db.lists.get(found.id)?.items.length ?? 0,
        };
      },
    },
    proposal: (rawArgs) => {
      const args = rawArgs as DeleteArgs;
      const target = args.target;
      if (target === undefined) throw new Error(`No server arguments: ${LISTS_DELETE_TOOL_NAME}`);
      return {
        title: `Supprimer la liste « ${target.name} » ?`,
        detail: deleteDetail(target),
      };
    },
    execute: (args, context): Promise<ToolResult> => {
      const { actionId } = context;
      if (actionId === undefined) return Promise.resolve({ ok: false, error: NO_ACTION });
      const target = args.target;
      if (target === undefined) return Promise.resolve({ ok: false, error: NO_ACTION });
      // Gone before the confirmation, whatever brought it there: that was asked, nothing is left.
      context.db.lists.remove(target.id);
      return Promise.resolve({ ok: true, value: { label: 'Liste supprimée' } });
    },
  };
  return definition;
}
