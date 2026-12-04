import {
  actionDecisionRequestSchema,
  actionProposalSchema,
  actionResultSchema,
  editActionRequestSchema,
  type Action,
} from '@murphy/shared';
import type { FastifyBaseLogger, FastifyPluginCallback } from 'fastify';
import {
  ActionError,
  assertEditable,
  shownAction,
  type ActionOutcome,
  type StoredAction,
} from '../db/actions.js';
import type { Db } from '../db/client.js';
import type { ActionRuns } from '../actions/runs.js';
import type { ActionWatchers } from '../actions/watchers.js';
import { AppError, conflict, invalidRequest, notFound } from '../errors.js';
import { ReplyMemory } from '../memory/replyMemory.js';
import { ProposalRefusal, savedArgs, withServerArgs } from '../tools/proposeAction.js';
import { runUntilAborted, type ToolContext, type ToolDefinition } from '../tools/registry.js';
import { ReplySources } from '../tools/sources.js';
import { parseId } from './params.js';

interface ActionRoutesOptions {
  db: Db;
  /** The tools offered: an action runs only while its tool still is. */
  tools: readonly ToolDefinition[];
  runs: ActionRuns;
  watchers: ActionWatchers;
}

const INVALID_ACTION_ID = "Identifiant d'action invalide.";
const INVALID_ARGS = 'Arguments invalides.';
const INVALID_DECISION = 'Décision invalide : confirm ou cancel.';
const UNAVAILABLE = "Cette action n'est plus disponible.";
const NOT_FOUND = 'Action introuvable.';
const SHUTTING_DOWN = "Le serveur s'arrête. Réessaie dans un instant.";

/** A refusal of the store as the HTTP error the app shows. */
function httpError(error: ActionError): AppError {
  return error.reason === 'conflict' ? conflict(error.message) : notFound(error.message);
}

/** Runs a change of the store, its refusal turned into the HTTP error. */
function change<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof ActionError) throw httpError(error);
    throw error;
  }
}

function noop(): void {
  // A confirmed action has no reply streaming for it: nothing to pass on.
}

/**
 * What a confirmed write tool runs with: the action's reply and conversation, the run's signal,
 * the action's identifier as its idempotency key, and what only a reply in progress fills, left
 * empty (sources, memory card, actions).
 */
function runContext(db: Db, action: StoredAction, signal: AbortSignal): ToolContext {
  const { messageId, conversationId } = action;
  return {
    db,
    conversationId,
    signal,
    sources: new ReplySources(),
    memory: new ReplyMemory({ messageId, facts: [], emit: noop }),
    actions: { messageId, proposed: noop, client: {}, previousTools: [], toolsUsed: () => [] },
    actionId: action.id,
  };
}

/** How the tool's run ended, as the action keeps it. */
async function outcomeOf(
  definition: ToolDefinition,
  args: unknown,
  context: ToolContext,
): Promise<ActionOutcome> {
  try {
    const result = await runUntilAborted(definition, args, context);
    if (!result.ok) return { state: 'failed' };
    const shownResult = actionResultSchema.safeParse(result.value);
    return shownResult.success ? { state: 'done', result: shownResult.data } : { state: 'done' };
  } catch {
    // Its message may hold the owner's data: never logged, never answered.
    return { state: 'failed' };
  }
}

export const actionRoutes: FastifyPluginCallback<ActionRoutesOptions> = (
  app,
  { db, tools, runs, watchers },
  done,
) => {
  /** The action, or a 404. */
  function requireAction(id: string): StoredAction {
    const action = db.actions.get(id);
    if (action === undefined) throw notFound(NOT_FOUND);
    return action;
  }

  /** The tool of the action, or a 409 when it is no longer offered. */
  function toolOf(action: StoredAction): ToolDefinition {
    const definition = tools.find((tool) => tool.name === action.tool && tool.kind === 'write');
    if (definition === undefined) throw conflict(UNAVAILABLE);
    return definition;
  }

  /** Passes the action, as a decision just left it, on to its reply if it still streams. */
  function decided(action: StoredAction): Action {
    const visible = shownAction(action);
    watchers.decided(action.messageId, visible);
    return visible;
  }

  /**
   * Carries the action out on its saved arguments, parsed again by the tool's schema: never on
   * anything the model would send anew. Whatever happens to the run, the action leaves `running`.
   */
  async function carryOut(
    action: StoredAction,
    definition: ToolDefinition,
    log: FastifyBaseLogger,
  ): Promise<StoredAction | undefined> {
    const args = definition.parameters.safeParse(action.args);
    if (!args.success) throw conflict(UNAVAILABLE);
    if (runs.closed) throw conflict(SHUTTING_DOWN);
    const running = change(() => db.actions.start(action.id));
    decided(running);
    const startedAt = performance.now();
    // The outcome is saved within the run: a shutdown waits for it, not only for the tool.
    const run = runs.run(async (signal) =>
      db.actions.finish(
        action.id,
        await outcomeOf(definition, args.data, runContext(db, running, signal)),
      ),
    );
    const finished =
      run === undefined ? db.actions.finish(action.id, { state: 'failed' }) : await run;
    // One line per run, never the arguments nor the result.
    log.info(
      {
        actionId: action.id,
        tool: action.tool,
        state: finished?.state ?? 'gone',
        durationMs: Math.round(performance.now() - startedAt),
      },
      'action run ended',
    );
    return finished;
  }

  app.patch('/actions/:id', (request): Action => {
    const id = parseId(request.params, INVALID_ACTION_ID);
    const body = editActionRequestSchema.safeParse(request.body);
    if (!body.success) throw invalidRequest(INVALID_ARGS);
    const action = requireAction(id);
    // Its state first: arguments for an action no longer pending would change nothing.
    change(() => {
      assertEditable(action);
    });
    const definition = toolOf(action);
    // What the server filled when the action was proposed stays as it was.
    const key = definition.serverArgs?.key;
    const parsed = definition.parameters.safeParse(
      withServerArgs(definition, body.data.args, key === undefined ? undefined : action.args[key]),
    );
    if (!parsed.success) {
      const path = parsed.error.issues[0]?.path.join('.') ?? '';
      throw invalidRequest(path === '' ? INVALID_ARGS : `Arguments invalides (${path}).`);
    }
    let proposal;
    try {
      proposal = actionProposalSchema.parse(definition.proposal?.(parsed.data));
    } catch (error) {
      if (error instanceof ProposalRefusal) throw invalidRequest(error.forOwner);
      throw error;
    }
    const args = savedArgs(definition, parsed.data);
    return shownAction(change(() => db.actions.edit(id, { args, proposal })));
  });

  app.post('/actions/:id/decision', async (request): Promise<Action> => {
    const id = parseId(request.params, INVALID_ACTION_ID);
    const body = actionDecisionRequestSchema.safeParse(request.body);
    if (!body.success) throw invalidRequest(INVALID_DECISION);
    if (body.data.decision === 'cancel') return decided(change(() => db.actions.cancel(id)));
    const action = requireAction(id);
    const finished = await carryOut(action, toolOf(action), request.log);
    // Only `finish` could miss it, and nothing else ends a running action: never, in practice.
    if (finished === undefined) throw notFound(NOT_FOUND);
    return decided(finished);
  });

  done();
};
