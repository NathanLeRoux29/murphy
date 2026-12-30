import {
  alwaysInStock,
  guessPlace,
  ingredientNameKey,
  MAX_PANTRY_CARD_LINES,
  MAX_PANTRY_ITEMS,
  MAX_PANTRY_NAME_LENGTH,
  MAX_RECIPE_QUANTITY,
  mergePantryAmount,
  pantryNameSchema,
  pantryPlaceSchema,
  pantryUnit,
  pantryUnitSchema,
  type ActionProposal,
  type Amount,
  type PantryAddLine,
  type PantryItem,
  type PantryPlace,
} from '@murphy/shared';
import { z } from 'zod';

import type { Db } from '../db/client.js';
import { PantryError } from '../db/pantry.js';
import { absentIfBlank } from './blankArgument.js';
import { PANTRY_FULL_FOR_MODEL, PANTRY_STAPLE } from './pantry.js';
import { canonical, ProposalRefusal } from './proposeAction.js';
import type { ToolContext, ToolDefinition, ToolResult } from './registry.js';

/** The tool's name, as the model calls it. */
export const PANTRY_ADD_TOOL_NAME = 'pantry_add';

// For the model, which tells the owner: fixed, without any name of the stock.
export const PANTRY_ADD_TWICE =
  'Not proposed: a product is named twice at the same place, in units that add up: put it on ' +
  'one line, its quantities added. Nothing was done.';
export const PANTRY_ADD_INVALID =
  `Not proposed: each product has a name of 1 to ${String(MAX_PANTRY_NAME_LENGTH)} characters, ` +
  'a positive quantity or none, and a unit only with a quantity. Nothing was done.';
const PANTRY_ADD_UNCHECKED =
  'Not proposed: unchecked is for the owner, on the card. Propose every product, food false for ' +
  'what is not food. Nothing was done.';
const NOTHING_CHECKED = 'Not carried out: the owner unchecked every product. Nothing was added.';
const NO_ACTION = 'Not carried out: no action to carry out.';

// For the owner, when a modification or a review brings the refusal: French.
const ADD_FOR_OWNER = 'Cet ajout ne peut plus être proposé tel quel : redemande-le.';
const UNCHECKED_FOR_OWNER = 'Une case décochée n’est pas sur la carte.';
const EDITED_FOR_OWNER = 'Sur cette carte, on ne peut que cocher ou décocher des cases.';
const FULL_FOR_OWNER = `Le placard ne peut pas dépasser ${String(MAX_PANTRY_ITEMS)} produits : retires-en d'abord.`;

/** The key the server arguments live under: the model never sends it. */
const SERVER_ARGS_KEY = 'target';

/** A product as the model writes it, read on a photo or said by the owner. */
const lineDraftSchema = z.object({
  name: z.string().describe('The name of the product, as the receipt or the owner says it.'),
  quantity: z
    .number()
    .positive()
    .max(MAX_RECIPE_QUANTITY)
    .nullish()
    .describe('How much, when it is known (« 2 » for 2 l of milk, « 6 » for 6 eggs).'),
  unit: z
    .preprocess(absentIfBlank, z.string().nullish())
    .describe('g, kg, cl, l, tranches… only with a quantity; none for « 6 œufs ».'),
  place: z
    .preprocess(absentIfBlank, pantryPlaceSchema.nullish())
    .describe('fridge, freezer or pantry (the cupboard): where it is kept; guessed without one.'),
  food: z
    .boolean()
    .nullish()
    .describe('false for what is not food (a bag, soap): its line comes unchecked.'),
});

/** A line as the card shows it and the confirmation writes it, frozen at the proposal. */
const frozenLineSchema = z.object({
  name: pantryNameSchema,
  quantity: z.number().positive().max(MAX_RECIPE_QUANTITY).nullable(),
  unit: pantryUnitSchema.nullable(),
  place: pantryPlaceSchema,
  food: z.boolean(),
});

/** What the server freezes for the card: its lines, in the order the model gave them. */
const targetSchema = z.object({
  lines: z.array(frozenLineSchema).min(1).max(MAX_PANTRY_CARD_LINES),
});

const addParameters = z.object({
  target: targetSchema.optional(),
  items: z
    .array(lineDraftSchema)
    .min(1)
    .max(MAX_PANTRY_CARD_LINES)
    .describe('The products to add, one per line, in the order of the receipt or the photo.'),
  /** The lines the owner left out, by index from 0: never the model's. */
  unchecked: z.array(z.int().min(0)).max(MAX_PANTRY_CARD_LINES).optional(),
});

/** The model's schema: neither what the server froze nor what the owner unchecks. */
const modelParameters = addParameters.omit({ target: true, unchecked: true });

type AddArgs = z.output<typeof addParameters>;
type ModelArgs = z.output<typeof modelParameters>;
type FrozenLine = z.output<typeof frozenLineSchema>;
type Target = z.output<typeof targetSchema>;

function refuse(forModel: string, forOwner = ADD_FOR_OWNER): never {
  throw new ProposalRefusal(forModel, forOwner);
}

/** The products of the stock a line would join: the same name and place, units that add up. */
function joined(items: readonly PantryItem[], line: FrozenLine): PantryItem | undefined {
  const key = ingredientNameKey(line.name);
  return items.find(
    (item) =>
      item.place === line.place &&
      ingredientNameKey(item.name) === key &&
      mergePantryAmount(item, line) !== undefined,
  );
}

/**
 * What the server freezes for the card, from the products the model wrote: each name cleaned, its
 * unit as the stock writes it, its place guessed when not given. Refused: a staple, an invalid
 * product, the same product twice at one place in units that add up.
 */
function collectTarget(args: ModelArgs): Target {
  const lines: FrozenLine[] = [];
  for (const draft of args.items) {
    const name = pantryNameSchema.safeParse(draft.name);
    const quantity = draft.quantity ?? null;
    const unit = draft.unit == null ? null : pantryUnitSchema.safeParse(draft.unit);
    if (!name.success || unit?.success === false || (unit !== null && quantity === null)) {
      refuse(PANTRY_ADD_INVALID);
    }
    if (alwaysInStock(name.data)) refuse(PANTRY_STAPLE);
    const line: FrozenLine = {
      name: name.data,
      quantity,
      unit: pantryUnit(unit?.data ?? null),
      place: draft.place ?? guessPlace(name.data),
      food: draft.food ?? true,
    };
    const key = ingredientNameKey(line.name);
    const twice = lines.some(
      (other) =>
        other.place === line.place &&
        ingredientNameKey(other.name) === key &&
        mergePantryAmount(other, line) !== undefined,
    );
    if (twice) refuse(PANTRY_ADD_TWICE);
    lines.push(line);
  }
  return { lines };
}

/**
 * The lines left out: those the owner unchecked when they said it (`[]`, every line checked), else
 * those that are not food. Refused: a line that is not on the card.
 */
function uncheckedLines(args: AddArgs, target: Target): Set<number> {
  if (args.unchecked === undefined) {
    return new Set(target.lines.flatMap((line, index) => (line.food ? [] : [index])));
  }
  for (const index of args.unchecked) {
    if (index >= target.lines.length) throw new ProposalRefusal(ADD_FOR_OWNER, UNCHECKED_FOR_OWNER);
  }
  return new Set(args.unchecked);
}

/**
 * The model's call proposes the card: it never unchecks a line. The app's edit of the action only
 * checks or unchecks: its products stay the ones saved, in their order, or the card is refused.
 */
function checkEdit(args: AddArgs, { db, actionId }: ToolContext): void {
  if (actionId === undefined) {
    if (args.unchecked !== undefined) refuse(PANTRY_ADD_UNCHECKED);
    return;
  }
  const saved = db.actions.get(actionId);
  const asked = (value: unknown) => canonical(modelParameters.parse(value).items);
  if (saved === undefined || asked(saved.args) !== asked(args)) {
    throw new ProposalRefusal(ADD_FOR_OWNER, EDITED_FOR_OWNER);
  }
}

const PLACE_NAMES: Readonly<Record<PantryPlace, string>> = {
  fridge: 'frigo',
  freezer: 'congélateur',
  pantry: 'placard',
};

/** An amount as the detail of the card writes it: « 2 l », « 6 ». */
function amountText({ quantity, unit }: Amount): string {
  if (quantity === null) return 'sans quantité';
  const number = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 3 }).format(quantity);
  return unit === null ? number : `${number} ${unit}`;
}

/** A line as the detail of the card says it, without an app that knows the card. */
function lineText(line: PantryAddLine): string {
  const amount = line.quantity === null ? '' : `, ${amountText(line)}`;
  const notes = [
    PLACE_NAMES[line.place],
    ...(line.merge === null
      ? []
      : [`déjà ${amountText(line.merge.before)} → ${amountText(line.merge.after)}`]),
    ...(line.food ? [] : ['pas un aliment']),
    ...(line.checked ? [] : ['décochée']),
  ];
  return `${line.name}${amount} (${notes.join(', ')})`;
}

/** Whether the checked lines that would be new products fit in the stock. */
function fits(db: Db, lines: readonly FrozenLine[]): boolean {
  const items = db.pantry.list();
  const fresh = lines.filter((line) => joined(items, line) === undefined).length;
  return fresh === 0 || items.length + fresh <= MAX_PANTRY_ITEMS;
}

/**
 * The card « Ajouter N produits au placard ? », its lines checked but those left out, each saying
 * what it joins in the stock as it stands.
 */
function proposalOf(args: AddArgs, context: ToolContext): ActionProposal {
  const target = args.target;
  if (target === undefined) throw new Error(`No server arguments: ${PANTRY_ADD_TOOL_NAME}`);
  checkEdit(args, context);
  const unchecked = uncheckedLines(args, target);
  const kept = target.lines.filter((_, index) => !unchecked.has(index));
  if (!fits(context.db, kept)) throw new ProposalRefusal(PANTRY_FULL_FOR_MODEL, FULL_FOR_OWNER);
  const items = context.db.pantry.list();
  const lines: PantryAddLine[] = target.lines.map((line, index) => {
    const there = joined(items, line);
    const after = there === undefined ? undefined : mergePantryAmount(there, line);
    return {
      ...line,
      checked: !unchecked.has(index),
      merge:
        there === undefined || after === undefined
          ? null
          : { before: { quantity: there.quantity, unit: there.unit }, after },
    };
  });
  const count = lines.length;
  return {
    title: `Ajouter ${String(count)} ${count === 1 ? 'produit' : 'produits'} au placard ?`,
    detail: lines.map(lineText).join('\n'),
    pantry: { kind: 'add', lines },
  };
}

/** The result of the confirmation, as the owner and the model read it. */
function resultLabel(added: number, merged: number): string {
  const head =
    added === 1 ? '1 produit ajouté au placard' : `${String(added)} produits ajoutés au placard`;
  if (merged === 0) return head;
  return merged === 1
    ? `${head}, dont 1 additionné à un produit déjà là`
    : `${head}, dont ${String(merged)} additionnés à des produits déjà là`;
}

/**
 * Adds the lines kept, in one transaction: each joins a product of the same name and place whose
 * unit goes with it, or is a new line; a stock that would go beyond its cap takes none.
 */
function write(db: Db, target: Target, unchecked: ReadonlySet<number>): ToolResult {
  const kept = target.lines.filter((_, index) => !unchecked.has(index));
  if (kept.length === 0) return { ok: false, error: NOTHING_CHECKED };
  try {
    const merged = db.transaction(
      () =>
        kept.filter(
          (line) =>
            db.pantry.add({
              name: line.name,
              quantity: line.quantity,
              unit: line.unit,
              place: line.place,
              expiresOn: null,
            }).merged,
        ).length,
    );
    return { ok: true, value: { label: resultLabel(kept.length, merged) } };
  } catch (error) {
    if (error instanceof PantryError && error.reason === 'full') {
      return { ok: false, error: PANTRY_FULL_FOR_MODEL };
    }
    if (error instanceof PantryError && error.reason === 'always_in_stock') {
      return { ok: false, error: PANTRY_STAPLE };
    }
    throw error;
  }
}

/**
 * The tool that proposes to add many products to the stock at once (« Ajouter N produits au
 * placard ? », #618): what Murphy read on a photo of the fridge or of a receipt, or more products
 * than it adds directly. A `write` tool: the call of the model only proposes it, its lines frozen
 * on the card, each checked but those that are not food; the owner checks or unchecks them.
 * Confirmed, the lines kept are added in one transaction, without any date: none is guessed.
 *
 * Known limit: a confirmation whose answer got lost, confirmed again, adds the products twice —
 * nothing marks an earlier attempt in the stock.
 */
export function createPantryAddTool(): ToolDefinition<typeof addParameters> {
  return {
    name: PANTRY_ADD_TOOL_NAME,
    description:
      "Propose to add many products to the owner's stock of food at once: what you read on a " +
      'photo of the fridge or of a receipt, or more products than pantry adds directly. The ' +
      `owner reads one line per product on a card (${String(MAX_PANTRY_CARD_LINES)} at most), ` +
      'unchecks the wrong ones, and confirms. Each product has its name, its quantity and unit ' +
      'when known, its place (fridge, freezer, pantry: the cupboard; guessed without one), and ' +
      'food false for what is not food (a bag, soap), which comes unchecked. Never give a date: ' +
      'none is guessed. Leave out the staples (salt, pepper, oil, vinegar, spices, sugar, ' +
      'flour), never in the stock. A product already there is added to, and the card says so. ' +
      'Never say it is done: the owner confirms the card first.',
    parameters: addParameters,
    modelParameters,
    kind: 'write',
    labels: [],
    serverArgs: {
      key: SERVER_ARGS_KEY,
      collect: (_context, modelArgs) => collectTarget(modelParameters.parse(modelArgs)),
    },
    proposal: (rawArgs, context) => proposalOf(rawArgs as AddArgs, context),
    execute: (args: AddArgs, context: ToolContext): Promise<ToolResult> => {
      const target = args.target;
      if (context.actionId === undefined || target === undefined) {
        return Promise.resolve({ ok: false, error: NO_ACTION });
      }
      const unchecked = uncheckedLines(
        {
          ...args,
          unchecked: args.unchecked?.filter((index) => index < target.lines.length),
        },
        target,
      );
      return Promise.resolve(write(context.db, target, unchecked));
    },
  };
}
