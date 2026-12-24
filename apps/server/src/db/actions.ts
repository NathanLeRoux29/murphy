import {
  actionSchema,
  MAX_ACTIONS_PER_REPLY,
  type Action,
  type ActionArgs,
  type ActionFailure,
  type ActionProposal,
  type ActionRefusalReason,
  type ActionResult,
  type ActionState,
} from '@murphy/shared';
import type { JSONValue } from 'ai';
import { and, asc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { isServiceTool, NOT_RETRIED, SERVICE_TOOL_MARK } from '../mcp/serviceTools.js';
import type { DrizzleDb } from './client';
import { readJson } from './json';
import { actions, messages } from './schema';

/**
 * Why the store refused: no reply of Murphy (`message`) or no action of that identifier, a reply
 * that already proposed `MAX_ACTIONS_PER_REPLY` of them, or a transition its state does not allow.
 */
export type ActionRefusal = 'message_not_found' | 'too_many' | 'not_found' | 'conflict';

/** A change the store refused, nothing written: its message is French, for the owner. */
export class ActionError extends Error {
  constructor(
    readonly reason: ActionRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'ActionError';
  }
}

/** An action, with the reply it belongs to: what the server needs besides what the app shows. */
export interface StoredAction extends Action {
  messageId: string;
  conversationId: string;
  /**
   * The version of the row, moved by every change of it: what a modification or a review read
   * before waiting for its service, to refuse the write if the action changed meanwhile.
   */
  updatedAt: number;
}

/**
 * The keys of the arguments the server filled itself (`serverArgs`), which the app never reads:
 * the Google id of a calendar, say, which the app only ever sees as its reference. Set once the
 * tools are known, before the server listens; the run keeps the whole arguments for itself.
 */
let hiddenArgKeys: ReadonlySet<string> = new Set();

export function hideArgKeys(keys: readonly (string | undefined)[]): void {
  hiddenArgKeys = new Set(keys.filter((key): key is string => key !== undefined));
}

/** The arguments as the app reads them: without the keys the server filled itself. */
function argsForApp(args: ActionArgs): ActionArgs {
  if (hiddenArgKeys.size === 0) return args;
  return Object.fromEntries(Object.entries(args).filter(([key]) => !hiddenArgKeys.has(key)));
}

/** The action as the app reads it: without the reply it belongs to, nor the server's keys. */
export function shownAction({
  id,
  tool,
  state,
  proposal,
  args,
  result,
  failure,
  refusal,
  halfDone,
  serviceError,
}: StoredAction): Action {
  return {
    id,
    tool,
    state,
    proposal,
    args: argsForApp(args),
    ...(result === undefined ? {} : { result }),
    ...(failure === undefined ? {} : { failure }),
    ...(failure === 'refused' && refusal !== undefined ? { refusal } : {}),
    // The flag says what a retry will find: it means something on a failed action alone.
    ...(state === 'failed' && halfDone === true ? { halfDone } : {}),
    ...(state === 'failed' && serviceError !== undefined ? { serviceError } : {}),
  };
}

/**
 * How a run ended: done, with what it left for the app, or failed, its result not confirmed (the
 * service broke down or the run was cut short, after writing or not), with the reason the tool
 * gave, when it knows one, and whether part of the writes went through before (`halfDone`). A
 * failure of the reason `refused` says why the service refused (`refusal`), when it said. A failure
 * of a tool of a service may keep what the service answered (`serviceError`), already bounded. A
 * success of a tool of a service keeps what the model reads of its result (`modelResult`), already
 * bounded and neutralized: never the app's.
 */
export type ActionOutcome =
  | { state: 'done'; result?: ActionResult; modelResult?: JSONValue }
  | {
      state: 'failed';
      failure?: ActionFailure;
      halfDone?: boolean;
      refusal?: ActionRefusalReason;
      serviceError?: string;
    };

export interface ActionStore {
  /**
   * Murphy proposes an action during the reply `messageId`: saved `pending`, after the ones the
   * reply proposed before. `MAX_ACTIONS_PER_REPLY` per reply, whatever the attempts: a retry of
   * the reply cannot propose more.
   */
  propose(input: {
    messageId: string;
    tool: string;
    args: ActionArgs;
    proposal: ActionProposal;
  }): StoredAction;
  get(id: string): StoredAction | undefined;
  /**
   * New arguments, and the card built from them, while `pending` only: the state stays. A failed
   * action is refused, its result not being confirmed. With `readAt`, the version the route read
   * before waiting for its service: the edit is refused if the action changed since (an edit
   * that would win over another one, made meanwhile).
   */
  edit(
    id: string,
    change: { args: ActionArgs; proposal: ActionProposal; readAt?: number },
  ): StoredAction;
  /**
   * `pending` or `failed` → `running`, in one statement: of two confirmations at once, only one
   * gets the action to run. Never a failed action of the reason `refused`: the service would
   * refuse it again, it may only be cancelled.
   */
  start(id: string): StoredAction;
  /** `running` → `done` or `failed`; `undefined`, nothing changed, for an action not running. */
  finish(id: string, outcome: ActionOutcome): StoredAction | undefined;
  /** `pending` or `failed` → `cancelled`. */
  cancel(id: string): StoredAction;
  /**
   * Turns every `running` action into `failed`. Only at startup, when nothing can run: an action
   * still running then was cut short by a hard stop of the server, and may be confirmed again.
   */
  failRunning(): void;
  /**
   * A review: `failed` of the reason `changed` → `pending`, with the arguments collected again
   * and the card built again, its reason gone, in one statement: whatever changed the action
   * meanwhile (a confirmation, a cancellation, another review) refuses it. With `readAt`, the
   * version the route read before waiting for its service, refused too if it moved.
   */
  review(
    id: string,
    change: { args: ActionArgs; proposal: ActionProposal; readAt?: number },
  ): StoredAction;
  /**
   * A failed action of the reason `changed` whose target is no longer there: the reason `gone`.
   * With `readAt`, refused if the action changed since the route read it.
   */
  markGone(id: string, readAt?: number): StoredAction;
  /**
   * Whether an action of the conversation is running: its tool may be writing outside, so the
   * conversation must stay until the action ends.
   */
  runningIn(conversationId: string): boolean;
  /**
   * Cancels the actions of the tools of a service (`<prefix>__…`) still to answer, `pending` or
   * `failed`, when the service is removed: their identifiers, oldest first. Running ones finish.
   */
  cancelOfService(prefix: string): string[];
  /** The actions of the replies of a conversation, by message, as the app reads them. */
  byMessage(conversationId: string): Map<string, Action[]>;
  /**
   * What the model reads of the result of the done actions of a conversation that keep one (the
   * tools of a service), by action: for the history alone, never for the app (#499).
   */
  modelResults(conversationId: string): Map<string, JSONValue>;
  /**
   * The actions of a tool still to answer or under way (`pending`, `running`), in every
   * conversation, oldest first, with all their arguments: what a card checks it would not
   * propose twice.
   */
  openOf(tool: string): Action[];
}

type Row = typeof actions.$inferSelect;

const NOT_FOUND = 'Action introuvable.';
const MESSAGE_NOT_FOUND = 'Message introuvable.';
const TOO_MANY = `Cette réponse a déjà proposé ${String(MAX_ACTIONS_PER_REPLY)} actions.`;

/** Why a transition is refused, by the state the action is in. */
const CONFLICTS: Record<ActionState, string> = {
  pending: 'Cette action attend encore ta décision.',
  running: 'Cette action est déjà en cours.',
  done: 'Cette action est déjà faite.',
  failed: "Le résultat de cette action n'est pas confirmé.",
  cancelled: 'Cette action est annulée.',
};

/** Why a failed action of the reason `refused` is never started again: Gmail's own refusal. */
const REFUSED = 'Gmail a refusé cet envoi : il ne peut pas être réessayé.';

/** A review, or the reason `gone`, found another state than the one the service was read for. */
const REVIEW_CHANGED = "Cette action a changé d'état pendant la relecture. Réessaie.";

/** The states an action may be confirmed or cancelled from. */
const OPEN: ActionState[] = ['pending', 'failed'];

/**
 * The only state an action may be edited in. A failed one keeps its idempotency key: edited, its
 * retry would find the earlier write and pass as done under arguments it never ran with.
 */
const EDITABLE: ActionState[] = ['pending'];

/** Why an edit is refused, by state: a failed action is cancelled, then asked for again. */
const EDIT_CONFLICTS: Record<ActionState, string> = {
  ...CONFLICTS,
  failed:
    "Le résultat de cette action n'est pas confirmé : annule-la, puis redemande-la si besoin.",
};

/** Why a review is refused, by state: only a failed action of the reason changed may be reopened. */
const REVIEW_CONFLICTS: Record<ActionState, string> = {
  ...CONFLICTS,
  failed: "Cette action n'est pas en échec d'un changement.",
};

/** A write the route had read the action for, and that changed while its service was read. */
const EDIT_RACED = 'Cette action a changé pendant la lecture du service. Réessaie.';

/**
 * Refuses an action that may no longer be edited, as the store would: for a route to answer with
 * its state before looking at anything else of the request.
 */
export function assertEditable(action: Action): void {
  if (!EDITABLE.includes(action.state)) {
    throw new ActionError('conflict', EDIT_CONFLICTS[action.state]);
  }
}

/**
 * Refuses an action a review may not reopen, as the store would: the route answers with its
 * state before reading the service again.
 */
export function assertReviewable(action: Action): void {
  if (action.state !== 'failed' || action.failure !== 'changed') {
    throw new ActionError('conflict', REVIEW_CONFLICTS[action.state]);
  }
}

/** The action as the app reads it, `undefined` when a column does not parse. */
function toAction(row: Row): Action | undefined {
  const result = row.result === null ? undefined : readJson(row.result);
  const parsed = actionSchema.safeParse({
    id: row.id,
    tool: row.tool,
    state: row.state,
    proposal: readJson(row.proposal),
    args: readJson(row.args),
    ...(result === undefined ? {} : { result }),
    ...(row.failure === null ? {} : { failure: row.failure }),
    ...(row.refusal === null ? {} : { refusal: row.refusal }),
    ...(row.halfDone === null ? {} : { halfDone: row.halfDone }),
    ...(row.serviceError === null ? {} : { serviceError: row.serviceError }),
  });
  return parsed.success ? parsed.data : undefined;
}

export function createActionStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
): ActionStore {
  function rowOf(id: string): Row | undefined {
    return db.select().from(actions).where(eq(actions.id, id)).get();
  }

  /** The reply's conversation; `undefined` for a message of the owner or one that is gone. */
  function conversationOf(messageId: string): string | undefined {
    return db
      .select({ conversationId: messages.conversationId })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.role, 'assistant')))
      .get()?.conversationId;
  }

  /** The row as the server works with it. A row this version cannot read is a bug: it throws. */
  function stored(row: Row): StoredAction {
    const action = toAction(row);
    const conversationId = conversationOf(row.messageId);
    if (action === undefined || conversationId === undefined) {
      throw new Error('Unreadable action.');
    }
    return { ...action, messageId: row.messageId, conversationId, updatedAt: row.updatedAt };
  }

  /**
   * The version an action's row takes at every change: the clock's time, but strictly increasing,
   * even when two changes fall in the same millisecond — the version is what a modification or a
   * review read before waiting for its service, and two changes sharing one would confuse them.
   */
  let lastVersion = 0;
  function version(): number {
    const at = now();
    lastVersion = at > lastVersion ? at : lastVersion + 1;
    return lastVersion;
  }

  /** The action, or the refusal of a transition from the state it is in. */
  function refuse(id: string, conflicts: Record<ActionState, string>): never {
    const row = rowOf(id);
    if (row === undefined) throw new ActionError('not_found', NOT_FOUND);
    throw new ActionError('conflict', conflicts[row.state]);
  }

  /** A review, or a reason `gone`, that found the action other than it was read as. */
  function refuseReview(id: string): never {
    const row = rowOf(id);
    if (row === undefined) throw new ActionError('not_found', NOT_FOUND);
    throw new ActionError('conflict', REVIEW_CHANGED);
  }

  /** An edit that found the action other than it was read as. */
  function refuseEdit(id: string): never {
    const row = rowOf(id);
    if (row === undefined) throw new ActionError('not_found', NOT_FOUND);
    // A state other than `pending` speaks for itself; a lost edit on an action still `pending`
    // is a race: what the route had read changed while its service was being read.
    throw new ActionError(
      'conflict',
      row.state === 'pending' ? EDIT_RACED : EDIT_CONFLICTS[row.state],
    );
  }

  /** Changes an action in one of `from`, and returns it; refuses otherwise. */
  function transition(
    id: string,
    from: ActionState[],
    set: Partial<Row>,
    conflicts = CONFLICTS,
  ): StoredAction {
    const [row] = db
      .update(actions)
      .set({ ...set, updatedAt: version() })
      .where(and(eq(actions.id, id), inArray(actions.state, from)))
      .returning()
      .all();
    if (row === undefined) refuse(id, conflicts);
    return stored(row);
  }

  return {
    propose({ messageId, tool, args, proposal }) {
      return db.transaction(() => {
        if (conversationOf(messageId) === undefined) {
          throw new ActionError('message_not_found', MESSAGE_NOT_FOUND);
        }
        const taken = db
          .select({ id: actions.id })
          .from(actions)
          .where(eq(actions.messageId, messageId))
          .all();
        if (taken.length >= MAX_ACTIONS_PER_REPLY) throw new ActionError('too_many', TOO_MANY);
        const timestamp = version();
        const row = db
          .insert(actions)
          .values({
            id: newId(),
            messageId,
            tool,
            state: 'pending',
            args: JSON.stringify(args),
            proposal: JSON.stringify(proposal),
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .returning()
          .get();
        return stored(row);
      });
    },
    get(id) {
      const row = rowOf(id);
      return row === undefined ? undefined : stored(row);
    },
    edit(id, { args, proposal, readAt }) {
      const [row] = db
        .update(actions)
        .set({
          args: JSON.stringify(args),
          proposal: JSON.stringify(proposal),
          updatedAt: version(),
        })
        .where(
          and(
            eq(actions.id, id),
            inArray(actions.state, EDITABLE),
            ...(readAt === undefined ? [] : [eq(actions.updatedAt, readAt)]),
          ),
        )
        .returning()
        .all();
      if (row === undefined) refuseEdit(id);
      return stored(row);
    },
    start(id) {
      // A new attempt knows no reason of failure yet: the last one goes with it. What was half
      // done stays: the cut an earlier attempt made is still in place, nothing undoes it. A
      // refusal of the service for good is never tried again, nor a failed tool of a service
      // (MCP), whatever the failure: it may have done part of the work.
      const [row] = db
        .update(actions)
        .set({
          state: 'running',
          failure: null,
          refusal: null,
          serviceError: null,
          updatedAt: version(),
        })
        .where(
          and(
            eq(actions.id, id),
            inArray(actions.state, OPEN),
            or(isNull(actions.failure), ne(actions.failure, 'refused')),
            or(ne(actions.state, 'failed'), sql`instr(${actions.tool}, ${SERVICE_TOOL_MARK}) = 0`),
          ),
        )
        .returning()
        .all();
      if (row !== undefined) return stored(row);
      const refused = rowOf(id);
      if (refused?.state === 'failed' && isServiceTool(refused.tool)) {
        throw new ActionError('conflict', NOT_RETRIED);
      }
      if (refused?.failure === 'refused') throw new ActionError('conflict', REFUSED);
      return refuse(id, CONFLICTS);
    },
    finish(id, outcome) {
      const result = outcome.state === 'done' ? outcome.result : undefined;
      const failure = outcome.state === 'failed' ? outcome.failure : undefined;
      // Why the service refused stands with the reason `refused` alone.
      const refusal =
        outcome.state === 'failed' && failure === 'refused' ? outcome.refusal : undefined;
      const serviceError = outcome.state === 'failed' ? outcome.serviceError : undefined;
      const modelResult = outcome.state === 'done' ? outcome.modelResult : undefined;
      // On a failure, the flag of an earlier attempt stands until the action ends: this attempt
      // may have stopped before the cut it tells of, which is still there all the same.
      const previous = rowOf(id);
      const halfDone =
        outcome.state === 'failed'
          ? outcome.halfDone === true || previous?.halfDone === true
            ? true
            : null
          : null;
      const [row] = db
        .update(actions)
        .set({
          state: outcome.state,
          result: result === undefined ? null : JSON.stringify(result),
          failure: failure ?? null,
          refusal: refusal ?? null,
          halfDone,
          serviceError: serviceError ?? null,
          modelResult: modelResult === undefined ? null : JSON.stringify(modelResult),
          updatedAt: version(),
        })
        .where(and(eq(actions.id, id), eq(actions.state, 'running')))
        .returning()
        .all();
      return row === undefined ? undefined : stored(row);
    },
    cancel(id) {
      // Nothing of a failed attempt is left: its reason goes with it.
      return transition(id, OPEN, {
        state: 'cancelled',
        failure: null,
        refusal: null,
        halfDone: null,
        serviceError: null,
      });
    },
    failRunning() {
      db.update(actions).set({ state: 'failed' }).where(eq(actions.state, 'running')).run();
    },
    review(id, change) {
      const [row] = db
        .update(actions)
        .set({
          state: 'pending',
          args: JSON.stringify(change.args),
          proposal: JSON.stringify(change.proposal),
          failure: null,
          halfDone: null,
          serviceError: null,
          updatedAt: version(),
        })
        .where(
          and(
            eq(actions.id, id),
            eq(actions.state, 'failed'),
            eq(actions.failure, 'changed'),
            ...(change.readAt === undefined ? [] : [eq(actions.updatedAt, change.readAt)]),
          ),
        )
        .returning()
        .all();
      if (row === undefined) refuseReview(id);
      return stored(row);
    },
    markGone(id, readAt) {
      const [row] = db
        .update(actions)
        .set({ failure: 'gone', halfDone: null, updatedAt: version() })
        .where(
          and(
            eq(actions.id, id),
            eq(actions.state, 'failed'),
            eq(actions.failure, 'changed'),
            ...(readAt === undefined ? [] : [eq(actions.updatedAt, readAt)]),
          ),
        )
        .returning()
        .all();
      if (row === undefined) refuseReview(id);
      return stored(row);
    },
    runningIn(conversationId) {
      const running = db
        .select({ id: actions.id })
        .from(actions)
        .innerJoin(messages, eq(actions.messageId, messages.id))
        .where(and(eq(messages.conversationId, conversationId), eq(actions.state, 'running')))
        .get();
      return running !== undefined;
    },
    cancelOfService(prefix) {
      const marker = `${prefix}__`;
      return db.transaction(() => {
        const open = db
          .select({ id: actions.id, tool: actions.tool })
          .from(actions)
          .where(inArray(actions.state, OPEN))
          .orderBy(asc(actions.createdAt))
          .all()
          .filter(({ tool }) => tool.startsWith(marker))
          .map(({ id }) => id);
        if (open.length > 0) {
          db.update(actions)
            .set({
              state: 'cancelled',
              failure: null,
              refusal: null,
              halfDone: null,
              serviceError: null,
              updatedAt: version(),
            })
            .where(inArray(actions.id, open))
            .run();
        }
        return open;
      });
    },
    byMessage(conversationId) {
      const rows = db
        .select({ action: actions })
        .from(actions)
        .innerJoin(messages, eq(actions.messageId, messages.id))
        .where(eq(messages.conversationId, conversationId))
        .orderBy(asc(messages.seq), asc(actions.createdAt))
        .all();
      const byMessage = new Map<string, Action[]>();
      for (const { action: row } of rows) {
        // A row this version cannot read is left out, never the whole conversation.
        const action = toAction(row);
        if (action === undefined) continue;
        byMessage.set(row.messageId, [
          ...(byMessage.get(row.messageId) ?? []),
          // As the app reads it: without the keys the server filled itself.
          { ...action, args: argsForApp(action.args) },
        ]);
      }
      return byMessage;
    },
    modelResults(conversationId) {
      const rows = db
        .select({ id: actions.id, modelResult: actions.modelResult })
        .from(actions)
        .innerJoin(messages, eq(actions.messageId, messages.id))
        .where(
          and(
            eq(messages.conversationId, conversationId),
            eq(actions.state, 'done'),
            isNotNull(actions.modelResult),
          ),
        )
        .all();
      const results = new Map<string, JSONValue>();
      for (const { id, modelResult } of rows) {
        // A value this version cannot read is left out.
        const value = modelResult === null ? undefined : readJson(modelResult);
        if (value !== undefined) results.set(id, value as JSONValue);
      }
      return results;
    },
    openOf(tool) {
      const rows = db
        .select()
        .from(actions)
        .where(and(eq(actions.tool, tool), inArray(actions.state, ['pending', 'running'])))
        .orderBy(asc(actions.createdAt))
        .all();
      // A row this version cannot read is left out, as in a conversation.
      return rows.flatMap((row) => toAction(row) ?? []);
    },
  };
}
