import { z } from 'zod';
import { calendarCardSchema } from './calendar';
import { displayTextSchema, toolNameSchema } from './display';
import { mailCardSchema } from './mailActionCards';
import { mealActionCardSchema } from './mealCards';
import { mcpCardSchema, mcpServiceErrorSchema } from './mcp';
import { pantryActionCardSchema } from './pantryCards';
import { readEach } from './readEach';
import { recipeActionCardSchema } from './recipeCards';
import { trainingCardSchema } from './trainingCards';

/**
 * Where an action Murphy proposed stands: `pending` until the owner decides (the only state it
 * may be edited in), `running` while it is carried out, then `done` or `failed` (its result not
 * confirmed: it may have been carried out all the same; confirming again retries); `cancelled`
 * by the owner, from `pending` or `failed`.
 */
export const actionStateSchema = z.enum(['pending', 'running', 'done', 'failed', 'cancelled']);

const KNOWN_ACTION_STATES: ReadonlySet<unknown> = new Set(actionStateSchema.options);

/** Whether this version knows a state of an action. */
export function isKnownActionState(state: unknown): boolean {
  return KNOWN_ACTION_STATES.has(state);
}

/**
 * Why a carried-out action failed, as its tool says it: `outage`, the service broke down;
 * `disconnected`, the owner's access to it was withdrawn; `changed`, what the action acted on
 * changed elsewhere since it was proposed; `gone`, it is no longer there at all; `refused`, the
 * service refused it for good (Gmail refusing a sending): nothing was done, and the same action
 * would be refused again, so it may only be cancelled.
 */
export const actionFailureSchema = z.enum(['outage', 'disconnected', 'changed', 'gone', 'refused']);

/**
 * Why the service refused an action for good (`refused`): its limit of mails sent a day reached
 * (`sending_limit`), an address it does not take (`address`), or another reason (`other`). Never
 * a word of the service's own answer, nor any data of the owner.
 */
export const actionRefusalSchema = z.enum(['sending_limit', 'address', 'other']);

/**
 * The most actions one reply of Murphy proposes, retries of the reply included: each one its own
 * card, decided on its own (#314). Past it, the model is told to propose the rest later.
 */
export const MAX_ACTIONS_PER_REPLY = 5;

/** The longest detail of a card, in code points once trimmed: the text of an issue, say. */
export const MAX_ACTION_DETAIL_LENGTH = 10_000;

/** The longest address of a result, in characters. */
const MAX_ACTION_URL_LENGTH = 2048;

/** Credentials in an address: `user:password@` before the host. */
const CREDENTIALS = /^[a-z][a-z\d+.-]*:\/\/[^/?#]*@/i;

/**
 * The card of an action, built by the server from the validated arguments: what the owner reads
 * before deciding, exactly what will be done. The detail may hold several lines. A write in the
 * owner's agenda comes with `calendar`, the part of the card that says what will change (a
 * `calendarCardSchema`); an app that does not know it reads the detail alone, which stays
 * complete. A write of the training comes with `training`, the same way (a `trainingCardSchema`),
 * a write in Gmail with `mail` (a `mailCardSchema`), a write in the notebook of recipes with
 * `recipe` (a `recipeActionCardSchema`), a write in the week of meals with `meal` (a
 * `mealActionCardSchema`), and a write in the stock with `pantry` (a `pantryActionCardSchema`). This schema is the one the server builds a card with: a card it cannot read is refused there.
 */
export const actionProposalSchema = z.object({
  title: displayTextSchema,
  detail: z.string().trim().min(1).max(MAX_ACTION_DETAIL_LENGTH),
  calendar: calendarCardSchema.optional(),
  training: trainingCardSchema.optional(),
  mail: mailCardSchema.optional(),
  /** The card of a tool of a service the owner plugged in (MCP), `mcpCardSchema`. */
  mcp: mcpCardSchema.optional(),
  /** The card of a write in the notebook of recipes, `recipeActionCardSchema`. */
  recipe: recipeActionCardSchema.optional(),
  /** The card of a write in the week of meals, `mealActionCardSchema`. */
  meal: mealActionCardSchema.optional(),
  /** The card of a write in the stock of the fridge and the cupboard, `pantryActionCardSchema`. */
  pantry: pantryActionCardSchema.optional(),
});

/**
 * A card as an action is read back (`actionSchema`): its cards of the training and of Gmail read
 * with tolerance, like that of a service — one of a kind this version does not know, or a damaged
 * one, reads as none, the detail standing alone.
 */
const actionProposalReadSchema = actionProposalSchema.extend({
  training: trainingCardSchema.optional().catch(undefined),
  mail: mailCardSchema.optional().catch(undefined),
  mcp: mcpCardSchema.optional().catch(undefined),
  recipe: recipeActionCardSchema.optional().catch(undefined),
  meal: mealActionCardSchema.optional().catch(undefined),
  pantry: pantryActionCardSchema.optional().catch(undefined),
});

/**
 * What an action carried out left, for the app: « Issue #182 », and where to see it; for a recipe
 * kept in the notebook, its identifier (`recipeId`), which « Gardée dans le carnet › » opens.
 */
export const actionResultSchema = z.object({
  label: displayTextSchema,
  recipeId: z.uuid().optional(),
  url: z
    .url({ protocol: /^https$/ })
    .max(MAX_ACTION_URL_LENGTH)
    .refine((url) => !CREDENTIALS.test(url), { error: 'An address with credentials.' })
    .optional(),
});

/**
 * The arguments of an action, as its tool's schema validated them: what the owner may edit, and
 * what confirming carries out.
 */
export const actionArgsSchema = z.record(z.string(), z.json());

/** An action Murphy proposed to the owner during a reply, through a tool that writes. */
export const actionSchema = z.object({
  id: z.uuid(),
  /** The tool that carries it out. */
  tool: toolNameSchema,
  state: actionStateSchema,
  proposal: actionProposalReadSchema,
  args: actionArgsSchema,
  /** Once `done`, when the tool gave one. */
  result: actionResultSchema.optional(),
  /**
   * Once `failed`, why, as its tool says it. Read with tolerance: a reason this version does not
   * know, or one that is damaged, reads as none, and the action stays readable.
   */
  failure: actionFailureSchema.optional().catch(undefined),
  /**
   * Once `failed` of the reason `refused`, why the service refused, when it said: read with
   * tolerance, like the reason.
   */
  refusal: actionRefusalSchema.optional().catch(undefined),
  /**
   * Once `failed`, whether part of what the action does is already in place (a run cut short
   * after its first write): the app may say so, and confirming again finishes the work. A server
   * that does not know it sends none.
   */
  halfDone: z.boolean().optional().catch(undefined),
  /**
   * Once `failed`, what the service answered, as it said it (an action of a tool of a service):
   * shown between quotes, never as instructions. Read with tolerance.
   */
  serviceError: mcpServiceErrorSchema.optional().catch(undefined),
});

/**
 * The actions a reply proposed (`MAX_ACTIONS_PER_REPLY` at most), in the order proposed, read one
 * by one: an action of a state this version does not know, or a damaged one, is left out;
 * anything but a list reads as none. Either way the conversation stays readable. A reply of an
 * earlier version holds one action: a list of one.
 */
export const messageActionsSchema = readEach(actionSchema).optional().catch(undefined);

/*
 * The routes of the actions, behind the access code like every other route, each answered with
 * the action (`actionSchema`):
 * - `PATCH /actions/:id`: `editActionRequestSchema`, new arguments, while `pending` only;
 * - `POST /actions/:id/decision`: `actionDecisionRequestSchema`.
 */

/** New arguments for an action, validated again by its tool's schema. */
export const editActionRequestSchema = z.object({ args: actionArgsSchema });

/**
 * `confirm` carries the action out on its saved arguments — never again once `failed` of the
 * reason `refused`, which answers 409: the service would refuse it again; `cancel` drops it; `review` rereads
 * the service and rebuilds the card of a `failed` action whose reason is `changed`, which goes
 * back to `pending` (the owner reads the current version and decides again).
 */
export const actionDecisionRequestSchema = z.object({
  decision: z.enum(['confirm', 'cancel', 'review']),
});

/**
 * `POST /conversations/:id/action-turn` (#499): the turn of Murphy after the card `actionId` of a
 * tool of a service, done or failed, in the conversation of the card. The server writes the
 * instruction itself; the app never sends any text.
 */
export const actionTurnRequestSchema = z.strictObject({ actionId: z.uuid() });

export type ActionState = z.infer<typeof actionStateSchema>;
export type ActionFailure = z.infer<typeof actionFailureSchema>;
export type ActionRefusalReason = z.infer<typeof actionRefusalSchema>;
export type ActionProposal = z.infer<typeof actionProposalSchema>;
export type ActionResult = z.infer<typeof actionResultSchema>;
export type ActionArgs = z.infer<typeof actionArgsSchema>;
export type Action = z.infer<typeof actionSchema>;
export type EditActionRequest = z.infer<typeof editActionRequestSchema>;
export type ActionDecisionRequest = z.infer<typeof actionDecisionRequestSchema>;
export type ActionTurnRequest = z.infer<typeof actionTurnRequestSchema>;
