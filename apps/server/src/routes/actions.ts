import {
  actionDecisionRequestSchema,
  actionResultSchema,
  editActionRequestSchema,
  type Action,
  type ActionProposal,
} from '@murphy/shared';
import type { FastifyBaseLogger, FastifyPluginCallback, FastifyReply } from 'fastify';
import {
  ActionError,
  assertEditable,
  assertReviewable,
  shownAction,
  type ActionOutcome,
  type StoredAction,
} from '../db/actions.js';
import type { Db } from '../db/client.js';
import type { ActionRuns } from '../actions/runs.js';
import type { ActionWatchers } from '../actions/watchers.js';
import { AppError, conflict, invalidRequest, notFound, unavailable } from '../errors.js';
import { ReplyMemory } from '../memory/replyMemory.js';
import {
  buildProposal,
  ProposalGone,
  ProposalRefusal,
  ProposalUnavailable,
  reviewProposal,
  savedArgs,
  withServerArgs,
} from '../tools/proposeAction.js';
import { runUntilAborted, type ToolContext, type ToolDefinition } from '../tools/registry.js';
import { ReplySources } from '../tools/sources.js';
import { systemTimers, type Timers } from '../timers.js';
import { isServiceTool, NOT_RETRIED } from '../mcp/serviceTools.js';
import type { McpTools } from '../mcp/tools.js';
import { parseId } from './params.js';

interface ActionRoutesOptions {
  db: Db;
  /** The tools offered: an action runs only while its tool still is. */
  tools: readonly ToolDefinition[];
  /**
   * The tools of the services (MCP): an action of one runs only while its tool is available and
   * the same as on its card. None: such an action never runs.
   */
  mcp?: McpTools | undefined;
  runs: ActionRuns;
  watchers: ActionWatchers;
  /** The timers of the deadline of a proposal; the global ones by default. */
  timers?: Timers;
}

const INVALID_ACTION_ID = "Identifiant d'action invalide.";
const INVALID_ARGS = 'Arguments invalides.';
const INVALID_DECISION = 'Décision invalide : confirm, cancel ou review.';
const UNAVAILABLE = "Cette action n'est plus disponible.";
const NOT_FOUND = 'Action introuvable.';
const SHUTTING_DOWN = "Le serveur s'arrête. Réessaie dans un instant.";
const NOT_EDITABLE =
  'Une carte d’un outil externe ne se modifie pas : demande à Murphy une nouvelle carte.';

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

/**
 * The refusal of a card the tool could not build, as the HTTP error the app shows: an
 * unavailability may be retried at once, a refusal or a target gone asks for other arguments.
 */
function proposalError(error: unknown): AppError | undefined {
  if (error instanceof ProposalUnavailable) return unavailable(error.forOwner);
  if (error instanceof ProposalGone) return invalidRequest(error.forOwner);
  if (error instanceof ProposalRefusal) return invalidRequest(error.forOwner);
  return undefined;
}

function noop(): void {
  // A confirmed action has no reply streaming for it: nothing to pass on.
}

/**
 * What a confirmed write tool runs with: the action's reply and conversation, the run's signal,
 * the action's identifier as its idempotency key, the actions its reply proposed, and what only a
 * reply in progress fills, left empty (sources, memory card).
 */
function runContext(
  db: Db,
  action: StoredAction,
  signal: AbortSignal,
  timers?: Timers,
): ToolContext {
  const { messageId, conversationId } = action;
  return {
    db,
    conversationId,
    signal,
    sources: new ReplySources(),
    memory: new ReplyMemory({ messageId, facts: [], emit: noop }),
    actions: {
      messageId,
      proposed: noop,
      client: {},
      previousTools: [],
      toolsUsed: () => [],
      // A modification sees the other proposals of its reply: their overlaps, their numbers.
      proposedSoFar: () => db.actions.byMessage(conversationId).get(messageId) ?? [],
    },
    actionId: action.id,
    ...(timers === undefined ? {} : { timers }),
  };
}

/**
 * The signal of a modification or a review: it stops when the client leaves. The deadline of the
 * reading is the proposal's own (`buildProposal`).
 */
export function clientGoneSignal(reply: FastifyReply): AbortSignal {
  const controller = new AbortController();
  // Gone before the reading even started: nothing to wait for.
  if (reply.raw.destroyed) {
    controller.abort(new Error('The client left.'));
    return controller.signal;
  }
  // Never `request.raw`: it emits `close` as soon as the body has been read. The response closes
  // without having been ended only when the client is gone.
  reply.raw.once('close', () => {
    if (!reply.raw.writableEnded) controller.abort(new Error('The client left.'));
  });
  return controller.signal;
}

/** How the tool's run ended, as the action keeps it. */
async function outcomeOf(
  definition: ToolDefinition,
  args: unknown,
  context: ToolContext,
): Promise<ActionOutcome> {
  try {
    const result = await runUntilAborted(definition, args, context);
    if (!result.ok) {
      return result.failure === undefined
        ? { state: 'failed' }
        : {
            state: 'failed',
            failure: result.failure,
            ...(result.halfDone === true && { halfDone: true }),
            ...(result.refusal !== undefined && { refusal: result.refusal }),
            ...(result.serviceError !== undefined && { serviceError: result.serviceError }),
          };
    }
    // The app keeps the label and the address alone; a tool of a service also keeps, for the model
    // alone, what the service answered (#499), bounded and neutralized by the tool.
    const shownResult = actionResultSchema.safeParse(result.value);
    const modelResult =
      isServiceTool(definition.name) && definition.modelValue !== undefined
        ? definition.modelValue(result.value)
        : undefined;
    return {
      state: 'done',
      ...(shownResult.success ? { result: shownResult.data } : {}),
      ...(modelResult === undefined ? {} : { modelResult }),
    };
  } catch {
    // Its message may hold the owner's data: never logged, never answered. A failure without
    // a reason: the tool said nothing of it.
    return { state: 'failed' };
  }
}

export const actionRoutes: FastifyPluginCallback<ActionRoutesOptions> = (
  app,
  { db, tools, mcp, runs, watchers, timers = systemTimers },
  done,
) => {
  /** The action, or a 404. */
  function requireAction(id: string): StoredAction {
    const action = db.actions.get(id);
    if (action === undefined) throw notFound(NOT_FOUND);
    return action;
  }

  /**
   * The tool of the action, or a 409 when it is no longer offered: for a tool of a service, when
   * it is no longer available, or no longer the one of the card.
   */
  function toolOf(action: StoredAction): ToolDefinition {
    if (isServiceTool(action.tool)) {
      const found = mcp?.forAction(action.tool, action.args);
      if (found === undefined) throw conflict(UNAVAILABLE);
      if ('refusal' in found) throw conflict(found.refusal);
      return found.definition;
    }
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

  app.patch('/actions/:id', async (request, reply): Promise<Action> => {
    const id = parseId(request.params, INVALID_ACTION_ID);
    const body = editActionRequestSchema.safeParse(request.body);
    if (!body.success) throw invalidRequest(INVALID_ARGS);
    const action = requireAction(id);
    // Its state first: arguments for an action no longer pending would change nothing.
    change(() => {
      assertEditable(action);
    });
    // The card of a tool of a service is what goes, exactly: another one is asked for instead.
    if (isServiceTool(action.tool)) throw conflict(NOT_EDITABLE);
    const definition = toolOf(action);
    // What the server filled when the action was proposed stays as it was: the owner decided on
    // what it found. Only the card is built again, possibly by reading a service anew.
    const key = definition.serverArgs?.key;
    const parsed = definition.parameters.safeParse(
      withServerArgs(definition, body.data.args, key === undefined ? undefined : action.args[key]),
    );
    if (!parsed.success) {
      const path = parsed.error.issues[0]?.path.join('.') ?? '';
      throw invalidRequest(path === '' ? INVALID_ARGS : `Arguments invalides (${path}).`);
    }
    const signal = clientGoneSignal(reply);
    let proposal: ActionProposal;
    try {
      proposal = await buildProposal(
        definition,
        parsed.data,
        runContext(db, action, signal, timers),
      );
    } catch (error) {
      const mapped = proposalError(error);
      if (mapped !== undefined) throw mapped;
      throw error;
    }
    const args = savedArgs(definition, parsed.data);
    // The state may have changed while the service was read: the store refuses (409).
    return shownAction(
      change(() => db.actions.edit(id, { args, proposal, readAt: action.updatedAt })),
    );
  });

  /**
   * Rebuilds the card of a failed action whose target changed elsewhere, from what the service
   * says now: the server arguments collected anew, the action back to `pending`, without any
   * reason. The reading comes first, then the transition of the store: whatever changed the
   * action meanwhile refuses the review (409).
   */
  async function review(action: StoredAction, reply: FastifyReply): Promise<Action> {
    change(() => {
      assertReviewable(action);
    });
    const definition = toolOf(action);
    const parsed = definition.parameters.safeParse(action.args);
    if (!parsed.success) throw conflict(UNAVAILABLE);
    const signal = clientGoneSignal(reply);
    let built;
    try {
      built = await reviewProposal(definition, action.args, runContext(db, action, signal, timers));
    } catch (error) {
      if (error instanceof ProposalGone) {
        return decided(change(() => db.actions.markGone(action.id, action.updatedAt)));
      }
      const mapped = proposalError(error);
      if (mapped !== undefined) throw mapped;
      throw error;
    }
    const args = savedArgs(definition, built.args);
    return decided(
      change(() =>
        db.actions.review(action.id, { args, proposal: built.proposal, readAt: action.updatedAt }),
      ),
    );
  }

  app.post('/actions/:id/decision', async (request, reply): Promise<Action> => {
    const id = parseId(request.params, INVALID_ACTION_ID);
    const body = actionDecisionRequestSchema.safeParse(request.body);
    if (!body.success) throw invalidRequest(INVALID_DECISION);
    if (body.data.decision === 'cancel') return decided(change(() => db.actions.cancel(id)));
    const action = requireAction(id);
    if (body.data.decision === 'review') return review(action, reply);
    // A tool of a service is never run again once failed (it may have done part of the work), nor
    // looked at once its action is decided.
    if (isServiceTool(action.tool)) {
      if (action.state === 'failed') throw conflict(NOT_RETRIED);
      change(() => {
        assertEditable(action);
      });
    }
    const finished = await carryOut(action, toolOf(action), request.log);
    // Only `finish` could miss it, and nothing else ends a running action: never, in practice.
    if (finished === undefined) throw notFound(NOT_FOUND);
    return decided(finished);
  });

  done();
};
