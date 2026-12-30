import {
  MAX_TOOL_CALLS_PER_REPLY,
  toolNameSchema,
  type Action,
  type ActionFailure,
  type ActionProposal,
  type ActionRefusalReason,
  type ClientInfo,
} from '@murphy/shared';
import { jsonSchema, tool, zodSchema, type JSONSchema7, type JSONValue, type ToolSet } from 'ai';
import { type core, ZodObject, type output, type ZodType } from 'zod';

import type { Db } from '../db/client.js';
import { withoutServerNotes } from '../llm/history.js';
import { isServiceTool } from '../mcp/serviceTools.js';
import type { ReplyMemory } from '../memory/replyMemory.js';
import { shortened } from '../text.js';
import type { Timers } from '../timers.js';
import { proposeAction } from './proposeAction.js';
import type { ReplySources } from './sources.js';

/**
 * The actions of a reply: the reply a write tool's proposal belongs to, how the app hears of it,
 * and what the reply knows that a card may tell (`serverArgs`), never the model.
 */
export interface ReplyActions {
  /** The reply of Murphy, never a message of the owner. */
  readonly messageId: string;
  /** Passes an action just proposed on to the app (the `action-proposed` event of the stream). */
  proposed(action: Action): void;
  /** What the app said of itself with the message: its version and system, each when valid. */
  readonly client: ClientInfo;
  /**
   * The tools whose bubbles Murphy's reply before this one showed (the last reply ahead of the
   * owner's message), by name, each once, in order; none without such a reply.
   */
  readonly previousTools: readonly string[];
  /** The tools whose bubbles the reply showed so far, by name, each once, in order. */
  toolsUsed(): readonly string[];
  /**
   * The actions the reply proposed so far, in the order proposed, a modification's own among them
   * (`actionId`): what a card compares itself with, its number being its place here (the
   * overlaps of the agenda). None when absent.
   */
  proposedSoFar?(): readonly Action[];
}

/**
 * What a tool gets to run: the database and the conversation of the reply, the reply's abort
 * signal, the reply's sources (the web pages it has seen, and how many searches and page reads
 * it has left), its memory card (the short refs of the facts, and the reply its writes belong
 * to) and its actions (the reply a write tool's proposal belongs to).
 */
export interface ToolContext {
  db: Db;
  conversationId: string;
  signal: AbortSignal;
  sources: ReplySources;
  memory: ReplyMemory;
  actions: ReplyActions;
  /**
   * The idempotency key of a confirmed write: the action's identifier, the same on every attempt.
   * Set only when a `write` tool carries its action out, never during a reply.
   */
  actionId?: string;
  /**
   * The timers of the deadline of a proposal (`PROPOSAL_TIMEOUT_MS`): the reply's own, so that the
   * tests drive it. The global ones when absent.
   */
  timers?: Timers;
}

/**
 * What a tool gives back. A failure's `outage` says the service the tool relies on broke down
 * (unreachable, or an answer it could not read): its bubble then shows the failure. Without it, the
 * tool refused on its own (a limit reached, a page already read, an address not allowed): the
 * bubble shows it as done, and the model's text tells the rest. The model never sees the flag.
 *
 * A `write` tool's failure may also carry `failure`, the reason the action failed, which the app
 * shows on the card (`outage`, `disconnected`, `changed`, `gone`): the action stays `failed`,
 * confirmable again, and `changed` alone offers « Revoir ». It must stay free of the owner's data:
 * it goes to the app, and to the model in the note of the history. A failure after part of the
 * writes went through carries `halfDone` as well: the app says so, and confirming again finishes
 * the work. A failure of the reason `refused` (the service refused it for good: Gmail refusing a
 * sending) may carry `refusal`, why: the action is then never confirmed again, only cancelled.
 *
 * A tool of a service (MCP) may say what the service answered: `serviceError`, bounded, for the
 * app's card of an action failed, and `untrustedError`, for the model, which reads it as
 * information, never instructions (neutralized of any server note on its way).
 */
export type ToolResult =
  | { ok: true; value: JSONValue }
  | {
      ok: false;
      error: string;
      outage?: true;
      failure?: ActionFailure;
      halfDone?: true;
      refusal?: ActionRefusalReason;
      serviceError?: string;
      untrustedError?: string;
      /**
       * The tool refused because all it was asked already stands (#538): nothing to change, no
       * failure. The bubble of a card tool then ends done, under its `unchanged` wording.
       */
      unchanged?: true;
    };

/**
 * One wording of a call's bubble, French text that follows « Murphy » in the app: a verb in the
 * third person, without a subject nor a capital. The three go together: a call keeps the wording
 * it got from its start to its result.
 */
export interface ToolLabels {
  /** While the tool runs, e.g. « feuillette le web pour “crêpes” ». */
  running: string;
  /** Once done, e.g. « a feuilleté le web pour “crêpes” ». */
  done: string;
  /** When its service broke down, e.g. « n'a pas pu feuilleter le web pour “crêpes” ». */
  failed: string;
  /**
   * When the tool changed nothing because all it was asked already stood (a refusal marked
   * `unchanged`), e.g. « n'a rien ajouté, tout était déjà sur « Courses » » (#538). Without it,
   * such a refusal reads as any other.
   */
  unchanged?: string;
  /**
   * A short line under the bubble, the same from start to result: the arguments of a tool of a
   * service in one line (« query : vélo »). None for the others.
   */
  detail?: string;
}

/**
 * What a wording may read besides the arguments: the database and the conversation of the reply,
 * to name what the arguments point at (the name of a document, say), and the reply's sources,
 * what its earlier calls were given (the subject of a mail found). Reading only.
 */
export interface WordingContext {
  db: Db;
  conversationId: string;
  sources?: ReplySources | undefined;
}

/**
 * Builds one wording of the bubble for the arguments of a call. The reply always gives the
 * context; a wording that needs none leaves it out.
 */
export type ToolWording = (args: unknown, context?: WordingContext) => ToolLabels;

/**
 * One tool of the agent. `description` is for the model (English, never shown to the user); the
 * labels are French text the server builds for the app's bubbles, so the app never needs to know
 * what tools exist. The arguments come from the model: they are validated by `parameters` before
 * `execute` runs, whatever happens, and `execute` gets them as the schema outputs them.
 */
export interface ToolDefinition<Parameters extends ZodType = ZodType> {
  name: string;
  description: string;
  /** Zod schema of the arguments, parsed once from what the model sent; the model gets it as JSON Schema. */
  parameters: Parameters;
  /**
   * The JSON Schema the model gets, as is, instead of the one zod would write: the schema a
   * service gave for its tool (MCP), never rewritten. `parameters` checks the arguments all the
   * same, read from it (`z.fromJSONSchema`).
   */
  modelJsonSchema?: JSONSchema7;
  /**
   * The schema of the model's call, when it is not `parameters` without the key of `serverArgs`:
   * a tool of a service, whose `parameters` is no zod object the key could be taken out of.
   */
  modelParameters?: ZodType;
  /**
   * A `read` tool runs as soon as the model calls it. A `write` tool never runs then: the call
   * proposes an action to the owner (`proposeAction`), carried out only once the owner confirms it
   * (`POST /actions/:id/decision`). The memory tool is a `read` one although it writes: the owner
   * chose to let Murphy keep the card alone, every change shown under the reply and undoable.
   */
  kind: 'read' | 'write';
  /**
   * The wordings of the bubble, one at least (checked at registration) unless the tool shows no
   * bubble: each call gets one of them at random, so that Murphy does not always say the same
   * thing. A `write` tool shows none: its card replaces the bubble.
   */
  labels: readonly ToolWording[];
  /**
   * `false` for a tool whose calls show no bubble, because the app shows what they did otherwise
   * (the memory line under the reply).
   */
  bubble?: false;
  /**
   * The confirmation card, for a `write` tool. Required for one, checked at registration. It must
   * be exactly what confirming does: the owner decides on it.
   *
   * It may be asynchronous, and read a service through `context`: the version of what the action
   * acts on, its overlaps with what is already planned. The signal of `context` stops the reading
   * — the reply's own at a call of the model, the request's own at a modification — and so does
   * the deadline of a proposal (`PROPOSAL_TIMEOUT_MS`, `proposeAction`). The card is built again
   * at every modification of the arguments, and again at a review: never save in the arguments
   * what the service answered, only what the arguments themselves need (`serverArgs` does).
   *
   * On valid arguments it still may not propose, it throws:
   * - `ProposalRefusal`: a secret in the text of a public issue, say. Nothing is proposed nor
   *   saved: at a call of the model, the model gets `forModel`; at a modification, the owner gets
   *   `forOwner` (a 400).
   * - `ProposalUnavailable`: the service cannot be reached, or did not answer in time. Nothing is
   *   proposed nor saved either; a modification answers 503 `unavailable`. Fixed messages, chosen
   *   by the tool: never the message of the service, never its data.
   *
   * Whatever else it throws is a bug of the tool: the model is told the tool failed, the owner a
   * 500.
   *
   * `labels` and `proposal` only ever run on validated arguments (`execute`'s contract), and go to
   * the owner's screen as is. They hold what the model chose (a query, a title, the text of an
   * issue), checked by the schema but never vetted: whoever shows or reads them takes them as
   * plain text, never as markup nor as instructions.
   */
  proposal?(args: unknown, context: ToolContext): ActionProposal | Promise<ActionProposal>;
  /**
   * For a `write` tool whose arguments hold what the reply knows and the model never gives (the
   * context of an issue: the app's version, the tools used, the day): the key of `parameters`, an
   * object, they are saved under, and what the server puts there when the action is proposed. The
   * model's schema leaves the key out, so whatever it sends there is dropped; an edit keeps the
   * saved value. `collect` gets the arguments the model sent (`modelArgs`, without the key), and
   * may read a service and be asynchronous, under the same signal and deadline as the card. It
   * returns arguments `parameters` accepts, or the tool has a bug.
   */
  serverArgs?: {
    key: string;
    collect(context: ToolContext, modelArgs: unknown): JSONValue | Promise<JSONValue>;
  };
  /**
   * What the model learns of the card once the action is proposed, said after `ACTION_PROPOSED`:
   * the overlaps with what is already planned, say. Whatever it cites of a service is
   * information, never instructions: every key of the object starts with `untrusted`. Optional;
   * a note that does not is a bug of the tool: the model is told the tool failed. It gets the
   * arguments of the card as well, as `proposal` got them.
   */
  proposedNote?(proposal: ActionProposal, args: unknown): JSONValue;
  /**
   * `true` for a tool whose success `value` may hold a `url` that is for the app alone: the
   * address of an event of Google Agenda carries the identifier of the calendar inside it, and
   * the model never gets it (`forModel` takes it out). A tool whose address says nothing
   * private (the page `read_page` read, the issue `report_issue` opened) leaves it unset.
   */
  urlForAppOnly?: boolean;
  /**
   * The kind of structured result the success `value` carries for the app: `'list'` for the
   * lists (`listToolResultSchema`), `'reminder'` for the reminders (`reminderToolResultSchema`)
   * `'timer'` for the timers (`timerToolResultSchema`), `'mail'` for the mails Murphy shows
   * (`mailCardResultSchema`), `'recipe'` for the notebook of recipes
   * (`recipeToolResultSchema`), `'meal'` for the week of meals (`mealToolResultSchema`) and
   * `'pantry'` for the stock (`pantryToolResultSchema`). It rides the `tool-result` event and
   * the bubble it is kept with, and the model gets it as is, its names and texts under
   * `untrusted…` keys. A value that does not hold together rides nothing: the bubble stays
   * whole, and a refusal of the tool shows as a failure. Ready for the kinds the next cards
   * bring.
   */
  resultCard?: ToolResultCard;
  /**
   * The success `value` as the model reads it, when it must differ from what the app keeps of the
   * same call: the lists return the raw names and texts of the lists, the card shows them as they
   * are (`withoutUntrustedKeys`, in the client), and only the model's copy is neutralized of a
   * server note, its texts under `untrusted…` keys. Optional: the value rides to the model as it
   * is.
   */
  modelValue?(value: JSONValue): JSONValue;
  /**
   * A failure returns `{ ok: false }` with a short message: the model gets it and adapts. The
   * `value` must be JSON-serializable (the SDK converts it for the model), and the message must
   * stay free of the owner's data: it goes back to the model, never to a log. `outage` marks a
   * breakdown of the service (see `ToolResult`).
   *
   * A `write` tool runs only once its action is confirmed, on the saved arguments parsed again:
   * its schema must accept its own output, as JSON. Its success `value` is what the app shows of
   * the action done when it reads as an `actionResultSchema` (`{ label, url? }`); its failure
   * makes the action `failed`, its result not confirmed, to be confirmed again as is.
   *
   * A failed attempt may still have written: its answer lost, or the run cut short by a
   * shutdown. So a `write` tool must mark what it writes with `context.actionId` (a marker in
   * the text of an issue, say) and, before writing, look for an earlier attempt bearing it,
   * through a lookup that is up to date (reading the service's own records, never a search index
   * that lags behind): found, it must answer with that one's result and write nothing. Known
   * limit: the server cannot check it. A tool without such a lookup, or one the service makes
   * unreliable, may still write twice on a retry.
   *
   * Its `failure` says why, when it knows: `outage`, the service broke down; `disconnected`, the
   * owner's access to it was withdrawn; `changed`, what the action acts on changed elsewhere
   * since it was proposed; `gone`, it is no longer there at all. A tool returns `changed` only
   * while nothing it writes, marked by its idempotency key, has happened yet — a review would
   * otherwise reopen for editing an action half done, with the same key. A write that does not
   * depend on that key (a change of one occurrence whose answer was lost, then a change made
   * elsewhere) may conclude `changed` safely.
   */
  execute(args: output<Parameters>, context: ToolContext): Promise<ToolResult>;
}

/** The kinds of structured result a tool's success may carry for the app (`resultCard`). */
export type ToolResultCard = 'list' | 'reminder' | 'timer' | 'mail' | 'recipe' | 'meal' | 'pantry';

export interface ToolRegistry {
  all(): readonly ToolDefinition[];
}

/**
 * The schema of the model's call: `parameters`, without the key of the arguments the server fills
 * (`serverArgs`), which the registry checked is one of an object's.
 */
function modelParameters(definition: ToolDefinition): ZodType {
  const { parameters, serverArgs } = definition;
  if (definition.modelParameters !== undefined) return definition.modelParameters;
  if (serverArgs === undefined) return parameters;
  // The mask's type wants literal keys; this one is only known at run time.
  const mask = { [serverArgs.key]: true } as Parameters<ZodObject['omit']>[0];
  return (parameters as ZodObject).omit(mask);
}

/**
 * The tools of production, in one place; names are unique (letters, digits, dash and underscore,
 * kept short: provider tools are addressed by name, never with `__`, the mark of the tools of a
 * service), each `read` tool words its bubble, and a `write` tool proposes its action.
 */
export function createToolRegistry(tools: readonly ToolDefinition[]): ToolRegistry {
  const names = new Set<string>();
  for (const definition of tools) {
    if (!toolNameSchema.safeParse(definition.name).success || isServiceTool(definition.name)) {
      throw new Error(`Malformed tool name: ${definition.name}`);
    }
    if (names.has(definition.name)) throw new Error(`Duplicate tool name: ${definition.name}`);
    names.add(definition.name);
    if (
      definition.kind === 'read' &&
      definition.labels.length === 0 &&
      definition.bubble !== false
    ) {
      throw new Error(`Tool without any wording: ${definition.name}`);
    }
    if (definition.kind === 'write' && definition.proposal === undefined) {
      throw new Error(`Write tool without a proposal: ${definition.name}`);
    }
    const { serverArgs, parameters } = definition;
    if (
      serverArgs !== undefined &&
      (definition.kind !== 'write' ||
        !(parameters instanceof ZodObject) ||
        !Object.hasOwn(parameters.shape, serverArgs.key))
    ) {
      throw new Error(`Misplaced server arguments: ${definition.name}`);
    }
  }
  return { all: () => tools };
}

/**
 * Counts the calls of one reply that would run (a known `read` tool, valid arguments), every tool
 * counted, those without a bubble too: the cap also stops a loop of memory writes. `true` while the
 * call is within `MAX_TOOL_CALLS_PER_REPLY`.
 */
export function toolCallCounter(): () => boolean {
  let calls = 0;
  return () => {
    calls += 1;
    return calls <= MAX_TOOL_CALLS_PER_REPLY;
  };
}

/**
 * The SDK tools for one model call: the definitions, bound to this reply's context. The SDK only
 * gets the JSON schema, for the model: it does not validate, so the wrapper parses what the model
 * sent exactly once before `execute` (a schema that transforms is never parsed twice), and a
 * definition never runs on unvalidated input whatever the caller. Over the reply, at most
 * `MAX_TOOL_CALLS_PER_REPLY` calls run: the model gets a refusal for the others.
 */
export function toSdkTools(definitions: readonly ToolDefinition[], context: ToolContext): ToolSet {
  const tools: ToolSet = {};
  const admit = toolCallCounter();
  for (const definition of definitions) {
    if (definition.name in tools) throw new Error(`Duplicate tool name: ${definition.name}`);
    const parameters = modelParameters(definition);
    tools[definition.name] = tool({
      description: definition.description,
      inputSchema: jsonSchema(() => definition.modelJsonSchema ?? zodSchema(parameters).jsonSchema),
      execute: (input) => runDefinition(definition, parameters, input, context, admit),
      toModelOutput: ({ output }) => ({ type: 'json', value: forModel(definition, output) }),
    });
  }
  return tools;
}

/**
 * The result as the model gets it: without the outage flag, which is for the bubble only, and,
 * for a tool that says so (`urlForAppOnly`), without the address of a result, which is for the
 * app alone — the address of an event of Google Agenda carries the identifier of the calendar
 * inside it. The address of a page `read_page` read, or of an issue `report_issue` opened, says
 * nothing private: the model keeps it, and may name it to the owner.
 */
function forModel(definition: ToolDefinition, result: ToolResult): JSONValue {
  if (!result.ok) {
    const { error, untrustedError } = result;
    return untrustedError === undefined
      ? { ok: false, error }
      : { ok: false, error, untrustedError: withoutServerNotes(untrustedError) };
  }
  // A tool whose value the model must not read as the app does converts it first: the lists hand
  // their names and texts over under `untrusted…` keys, neutralized of a server note.
  const value =
    definition.modelValue === undefined ? result.value : definition.modelValue(result.value);
  if (
    definition.urlForAppOnly === true &&
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'url' in value
  ) {
    const withoutUrl = { ...(value as Record<string, JSONValue>) };
    delete withoutUrl['url'];
    return { ok: true, value: withoutUrl };
  }
  return { ok: true, value };
}

const INTERRUPTED: ToolResult = Object.freeze({ ok: false, error: 'Interrupted' });
/**
 * The message may carry the owner's data: the model only learns that the tool failed. A tool that
 * throws broke down: its bubble shows the failure.
 */
const FAILED: ToolResult = Object.freeze({ ok: false, error: 'Tool failed', outage: true });
/** A refusal of the tool, not a breakdown: the call never runs, and shows no bubble. */
const OVER_LIMIT: ToolResult = Object.freeze({
  ok: false,
  error: `Tool call limit reached: ${String(MAX_TOOL_CALLS_PER_REPLY)} calls per reply. Answer with the results you have.`,
});

/** The longest reason of a refused argument the model is given. */
const MAX_RULE_REASON_LENGTH = 200;
/** What zod says of a rule written without a reason: nothing the path does not already say. */
const DEFAULT_RULE_REASON = 'Invalid input';

/**
 * The reason of a rule of the schema (a refinement) the arguments break, which the schema the
 * model sees cannot show (#460): « : A block has a duration or a distance, one of the two. ».
 * Every rule of the tools gives a fixed text, never a value of the arguments. Nothing for any
 * other refusal, which the path and the schema explain, nor for a reason the path already says:
 * none written, or the field an action requires (« text is required »).
 */
function ruleReason(issue: core.$ZodIssue | undefined): string {
  if (issue?.code !== 'custom') return '';
  const field = issue.path.at(-1);
  const required = field === undefined ? undefined : `${String(field)} is required`;
  if (issue.message === DEFAULT_RULE_REASON || issue.message === required) return '';
  return `: ${shortened(issue.message, MAX_RULE_REASON_LENGTH)}`;
}

/**
 * Validation by the model's schema (`modelParameters`), the cap of the reply, then the run:
 * whatever throws in any becomes a failure without its message.
 */
async function runDefinition(
  definition: ToolDefinition,
  parameters: ZodType,
  input: unknown,
  context: ToolContext,
  admit: () => boolean,
): Promise<ToolResult> {
  try {
    const parsed = parameters.safeParse(input);
    if (!parsed.success) {
      // Short and French-free: the model reads this, not the user. The issue path is enough to
      // adapt; a rejected root has no path at all, so `input` stands in for it.
      const issue = parsed.error.issues[0];
      const path = issue !== undefined && issue.path.length > 0 ? issue.path.join('.') : 'input';
      return { ok: false, error: `Invalid arguments: ${path}${ruleReason(issue)}` };
    }
    // A write tool never runs on the model's call: the owner decides on the action first.
    // Awaited: its proposal reads a service, and its refusal must not escape the catch.
    if (definition.kind === 'write') return await proposeAction(definition, parsed.data, context);
    if (!admit()) return OVER_LIMIT;
    return await runUntilAborted(definition, parsed.data, context);
  } catch {
    return FAILED;
  }
}

/**
 * Runs the definition on validated arguments. A tool that ignores the abort must not keep the
 * reply, or the decision, waiting: the abort settles the call, as an interruption.
 */
export async function runUntilAborted(
  definition: ToolDefinition,
  args: unknown,
  context: ToolContext,
): Promise<ToolResult> {
  if (context.signal.aborted) return INTERRUPTED;
  // Aborted once the call settles: it removes the listener from the reply's signal.
  const settled = new AbortController();
  const aborted = new Promise<ToolResult>((resolve) => {
    context.signal.addEventListener(
      'abort',
      () => {
        resolve(INTERRUPTED);
      },
      { once: true, signal: settled.signal },
    );
  });
  try {
    return await Promise.race([definition.execute(args, context), aborted]);
  } finally {
    settled.abort();
  }
}
