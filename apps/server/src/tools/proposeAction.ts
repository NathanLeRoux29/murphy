import { actionArgsSchema, actionProposalSchema, type ActionArgs } from '@murphy/shared';
import { ActionError, shownAction } from '../db/actions.js';
import type { ToolContext, ToolDefinition, ToolResult } from './registry.js';

// For the model, which tells the owner: fixed, without the arguments.
export const ACTION_PROPOSED =
  'Proposed to the owner: nothing is done yet. The owner confirms, edits or cancels it on a card ' +
  'under your reply. Never say it is done; a later message tells you what became of it.';
export const ONE_ACTION_PER_REPLY =
  'Not proposed: a reply proposes one action at most, and this one already did. Tell the owner ' +
  'to decide on the card first; propose the next one in a later message.';
export const ACTION_UNAVAILABLE = 'Not proposed: the conversation is gone. Nothing was done.';

/**
 * The arguments as they are saved: their JSON (an `undefined` field goes), which must be an object
 * the tool's own schema accepts again, for confirming and editing parse them once more. A tool
 * whose schema does not is a bug: this throws.
 */
export function savedArgs(definition: ToolDefinition, args: unknown): ActionArgs {
  const saved = actionArgsSchema.parse(JSON.parse(JSON.stringify(args)));
  if (!definition.parameters.safeParse(saved).success) {
    throw new Error(`Arguments the tool refuses once saved: ${definition.name}`);
  }
  return saved;
}

/**
 * What a write tool does when the model calls it, on validated arguments: never its `execute`. The
 * action is saved `pending` with the reply, its card built from the arguments, and passed on to
 * the app; the model learns that nothing is done. One action per reply: a second one is refused.
 * A card or arguments the app could not read are a bug of the tool: this throws.
 */
export function proposeAction(
  definition: ToolDefinition,
  args: unknown,
  { db, actions }: ToolContext,
): ToolResult {
  if (definition.proposal === undefined) throw new Error(`No proposal: ${definition.name}`);
  const proposal = actionProposalSchema.parse(definition.proposal(args));
  let action;
  try {
    action = db.actions.propose({
      messageId: actions.messageId,
      tool: definition.name,
      args: savedArgs(definition, args),
      proposal,
    });
  } catch (error) {
    if (!(error instanceof ActionError)) throw error;
    return {
      ok: false,
      error: error.reason === 'already_proposed' ? ONE_ACTION_PER_REPLY : ACTION_UNAVAILABLE,
    };
  }
  try {
    actions.proposed(shownAction(action));
  } catch {
    // The stream is broken: nothing listens any more. The card shows on reload.
  }
  return { ok: true, value: ACTION_PROPOSED };
}
