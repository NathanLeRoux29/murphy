import {
  addDays,
  calendarDaySchema,
  cleanLine,
  DAYS_IN_A_WEEK,
  leftoversInReach,
  MAX_MEAL_PLAN_LINES,
  MAX_MEAL_TEXT_LENGTH,
  MAX_RECIPES,
  MEAL_LEFTOVERS_DAYS,
  mealPlanContentSchema,
  mealSchema,
  mealServingsSchema,
  mealSlotKeySchema,
  mealSlotShown,
  mealSlotShownSchema,
  recipeSearchKey,
  type ActionProposal,
  type Meal,
  type MealPlanContent,
  type MealPlanLine,
  type MealSlot,
  type MealSlotPutRequest,
} from '@murphy/shared';
import { z } from 'zod';

import type { Db } from '../db/client.js';
import { MealError } from '../db/meals.js';
import { RecipeError } from '../db/recipes.js';
import { frenchDayTitle } from '../greetings/dates.js';
import { mealsToday, mondayOf, slotInReach } from '../meals/week.js';
import { absentIfBlank } from './blankArgument.js';
import { slotName } from './meals.js';
import { canonical, ProposalRefusal } from './proposeAction.js';
import { draftContent, FULL_FOR_OWNER, RECIPES_FULL, recipeDraftSchema } from './recipesSave.js';
import type { ToolContext, ToolDefinition, ToolResult } from './registry.js';

/** The tool's name, as the model calls it. */
export const MEALS_PLAN_TOOL_NAME = 'meals_plan';

// For the model, which tells the owner: fixed, without any title nor text of the week.
export const MEAL_PLAN_OUT_OF_WEEK =
  'Not proposed: every slot must be in the week of start, from today on, and no further than the ' +
  'Sunday of next week. Nothing was done.';
export const MEAL_PLAN_TWICE = 'Not proposed: a slot is named twice. Nothing was done.';
export const MEAL_PLAN_ONE_CONTENT =
  'Not proposed: each slot takes exactly one of recipeId, newRecipe, text or leftoversOf. Nothing ' +
  'was done.';
export const MEAL_PLAN_RECIPE_UNKNOWN =
  'Not proposed: no recipe of that id in the notebook. Find it with recipes (action search), and ' +
  'use the id it gives. Nothing was done.';
export const MEAL_PLAN_KNOWN_TITLE =
  'Not proposed: the notebook already holds a recipe of that title. Use it with its recipeId ' +
  '(recipes, action search) rather than a newRecipe. Nothing was done.';
export const MEAL_PLAN_TEXT_SERVINGS =
  'Not proposed: a meal without recipe (text) has no servings. Nothing was done.';
export const MEAL_PLAN_TEXT = `Not proposed: a meal without recipe is 1 to ${String(MAX_MEAL_TEXT_LENGTH)} characters. Nothing was done.`;
export const MEAL_PLAN_LEFTOVERS =
  'Not proposed: leftovers come from a filled slot or another slot of the card, never from other ' +
  `leftovers, of the ${String(MEAL_LEFTOVERS_DAYS)} days before, or the lunch for the dinner of ` +
  'the same day. Nothing was done.';
export const MEAL_PLAN_HAS_LEFTOVERS =
  'Not proposed: a slot to replace has leftovers planned later, which would go with it. Leave it ' +
  'out, or tell the owner to clear the leftovers first. Nothing was done.';
export const MEAL_PLAN_CHANGED =
  'Not carried out: every slot checked changed since the card. Nothing was written; the owner ' +
  'reviews the card.';
const MEAL_PLAN_UNCHECKED =
  'Not proposed: unchecked is for the owner, on the card. Propose only the slots to fill. Nothing ' +
  'was done.';
const NOTHING_CHECKED = 'Not carried out: the owner unchecked every slot. Nothing was written.';
const NO_ACTION = 'Not carried out: no action to carry out.';

// For the owner, when a modification or a review brings the refusal: French.
const PLAN_FOR_OWNER = 'Cette semaine ne peut plus être proposée telle quelle : redemande-la.';
const UNCHECKED_FOR_OWNER = 'Une case décochée n’est pas sur la carte.';
const EDITED_FOR_OWNER = 'Sur cette carte, on ne peut que décocher des cases.';

/** The key the server arguments live under: the model never sends it. */
const SERVER_ARGS_KEY = 'target';

/** A slot of the card as the model writes it: exactly one content, checked when collected. */
const slotDraftSchema = z.object({
  date: calendarDaySchema,
  meal: mealSchema,
  recipeId: z
    .preprocess(absentIfBlank, z.uuid().nullish())
    .describe('A recipe of the notebook, by the id recipes gave.'),
  newRecipe: recipeDraftSchema
    .nullish()
    .describe(
      'A new recipe you propose, whole, as recipes_save takes it: kept in the notebook if the ' +
        'owner keeps its slot. Two per week at most.',
    ),
  text: z
    .preprocess(absentIfBlank, z.string().nullish())
    .describe('A meal without recipe (« Resto », « Pizza maison »).'),
  leftoversOf: mealSlotKeySchema
    .nullish()
    .describe('The leftovers of another meal: a filled slot, or another slot of this card.'),
  servings: mealServingsSchema
    .nullish()
    .describe('The servings of a recipe or of leftovers; those by default without them.'),
});

/**
 * A line as the confirmation writes it, frozen at the proposal: its slot, its content as the card
 * shows it, what the slot held then (`replaces`: its id, its last change and how the card names
 * it), and the slot the leftovers come from when it is no line of the card (`from`).
 */
const frozenLineSchema = z.object({
  date: calendarDaySchema,
  meal: mealSchema,
  content: mealPlanContentSchema,
  replaces: z
    .object({ id: z.uuid(), updatedAt: z.iso.datetime(), shown: mealSlotShownSchema })
    .nullable(),
  from: z.uuid().nullable(),
});

/** What the server freezes for the card: the week and its lines, by day then lunch first. */
const targetSchema = z.object({
  start: calendarDaySchema,
  lines: z.array(frozenLineSchema).min(1).max(MAX_MEAL_PLAN_LINES),
});

const planParameters = z.object({
  target: targetSchema.optional(),
  start: calendarDaySchema.describe('A day of the week to fill (YYYY-MM-DD).'),
  slots: z
    .array(slotDraftSchema)
    .min(1)
    .max(MAX_MEAL_PLAN_LINES)
    .describe('The slots to fill, one per date and meal.'),
  /** The slots the owner unchecked on the card: never the model's. */
  unchecked: z.array(mealSlotKeySchema).max(MAX_MEAL_PLAN_LINES).optional(),
});

/** The model's schema: neither what the server froze nor what the owner unchecks. */
const modelParameters = planParameters.omit({ target: true, unchecked: true });

type PlanArgs = z.output<typeof planParameters>;
type ModelArgs = z.output<typeof modelParameters>;
type SlotDraft = ModelArgs['slots'][number];
type FrozenLine = z.output<typeof frozenLineSchema>;
type Target = z.output<typeof targetSchema>;

const keyOf = ({ date, meal }: { date: string; meal: Meal }): string => `${date} ${meal}`;
const mealRank = (meal: Meal): number => (meal === 'lunch' ? 0 : 1);

/** Lines by day, then lunch first. */
function byDay<T extends { date: string; meal: Meal }>(lines: readonly T[]): T[] {
  return [...lines].sort((a, b) =>
    a.date === b.date ? mealRank(a.meal) - mealRank(b.meal) : a.date < b.date ? -1 : 1,
  );
}

function refuse(forModel: string): never {
  throw new ProposalRefusal(forModel, PLAN_FOR_OWNER);
}

/** The title a line puts in its slot. */
function titleOf(content: MealPlanContent): string {
  switch (content.kind) {
    case 'recipe':
    case 'leftovers':
      return content.title;
    case 'newRecipe':
      return content.recipe.title;
    case 'text':
      return content.text;
  }
}

/** Whether a slot holds leftovers of it, in the days the leftovers reach. */
function hasLeftovers(db: Db, slot: MealSlot): boolean {
  return db.meals
    .between(slot.date, addDays(slot.date, MEAL_LEFTOVERS_DAYS))
    .some((other) => other.leftoversOf?.slotId === slot.id);
}

/** The content of a slot the model wrote, but leftovers, frozen. */
function contentOf(db: Db, draft: SlotDraft, servings: number): MealPlanContent {
  if (draft.recipeId != null) {
    const recipe = db.recipes.get(draft.recipeId);
    if (recipe === undefined) refuse(MEAL_PLAN_RECIPE_UNKNOWN);
    const { prepMinutes, cookMinutes } = recipe;
    return {
      kind: 'recipe',
      recipeId: recipe.id,
      title: recipe.title,
      totalMinutes:
        prepMinutes === null && cookMinutes === null
          ? null
          : (prepMinutes ?? 0) + (cookMinutes ?? 0),
      servings,
    };
  }
  if (draft.newRecipe != null) {
    const recipe = draftContent(draft.newRecipe);
    const key = recipeSearchKey(recipe.title);
    if (db.recipes.origins().some(({ title }) => recipeSearchKey(title) === key)) {
      refuse(MEAL_PLAN_KNOWN_TITLE);
    }
    return { kind: 'newRecipe', recipe, servings };
  }
  const text = cleanLine(draft.text ?? '');
  if (text === '' || Array.from(text).length > MAX_MEAL_TEXT_LENGTH) refuse(MEAL_PLAN_TEXT);
  return { kind: 'text', text };
}

/**
 * What the server freezes for the card, from the slots the model wrote: each checked, its content
 * read from the notebook or put in shape, what its slot holds now, the slot its leftovers come
 * from. Refused when a slot falls out of the week, or the week would not take it.
 */
function collectTarget(args: ModelArgs, db: Db): Target {
  const today = mealsToday(db);
  const start = mondayOf(args.start);
  if (start === undefined) refuse(MEAL_PLAN_OUT_OF_WEEK);
  const end = addDays(start, DAYS_IN_A_WEEK - 1);
  const drafts = byDay(args.slots);
  const keys = new Set<string>();
  for (const draft of drafts) {
    if (draft.date < start || draft.date > end || draft.date < today) refuse(MEAL_PLAN_OUT_OF_WEEK);
    if (!slotInReach(draft.date, today)) refuse(MEAL_PLAN_OUT_OF_WEEK);
    if (keys.has(keyOf(draft))) refuse(MEAL_PLAN_TWICE);
    keys.add(keyOf(draft));
    const given = [draft.recipeId, draft.newRecipe, draft.text, draft.leftoversOf];
    if (given.filter((part) => part != null).length !== 1) refuse(MEAL_PLAN_ONE_CONTENT);
    if (draft.text != null && draft.servings != null) refuse(MEAL_PLAN_TEXT_SERVINGS);
  }
  const defaultServings = db.meals.settings().defaultServings;
  const lines: FrozenLine[] = [];
  for (const draft of drafts) {
    const servings = draft.servings ?? defaultServings;
    const current = db.meals.slot(draft.date, draft.meal);
    if (current !== undefined && hasLeftovers(db, current)) refuse(MEAL_PLAN_HAS_LEFTOVERS);
    const replaces =
      current === undefined
        ? null
        : { id: current.id, updatedAt: current.updatedAt, shown: mealSlotShown(current) };
    if (draft.leftoversOf == null) {
      lines.push({ ...draft, content: contentOf(db, draft, servings), replaces, from: null });
      continue;
    }
    const of = draft.leftoversOf;
    if (!leftoversInReach(of, draft.date, draft.meal)) refuse(MEAL_PLAN_LEFTOVERS);
    // A slot of the card first: it is what the slot will hold.
    const line = lines.find((other) => keyOf(other) === keyOf(of));
    const origin = line === undefined ? db.meals.slot(of.date, of.meal) : undefined;
    if (line?.content.kind === 'leftovers' || (line === undefined && origin === undefined)) {
      refuse(MEAL_PLAN_LEFTOVERS);
    }
    if (origin !== undefined && origin.leftoversOf !== null) refuse(MEAL_PLAN_LEFTOVERS);
    const title =
      line === undefined
        ? origin === undefined
          ? ''
          : mealSlotShown(origin).title
        : titleOf(line.content);
    lines.push({
      date: draft.date,
      meal: draft.meal,
      content: { kind: 'leftovers', of: { date: of.date, meal: of.meal }, title, servings },
      replaces,
      from: origin?.id ?? null,
    });
  }
  const fresh = new Set(
    lines.flatMap(({ content }) =>
      content.kind === 'newRecipe' ? [recipeSearchKey(content.recipe.title)] : [],
    ),
  );
  if (fresh.size > 0 && db.recipes.count() + fresh.size > MAX_RECIPES) {
    throw new ProposalRefusal(RECIPES_FULL, FULL_FOR_OWNER);
  }
  return { start, lines };
}

/** The slots the owner unchecked, all of them on the card; refused otherwise. */
function uncheckedKeys(args: PlanArgs, target: Target): Set<string> {
  const unchecked = new Set((args.unchecked ?? []).map(keyOf));
  const onCard = new Set(target.lines.map(keyOf));
  for (const key of unchecked) {
    if (!onCard.has(key)) throw new ProposalRefusal(PLAN_FOR_OWNER, UNCHECKED_FOR_OWNER);
  }
  return unchecked;
}

/** The weekday and meal of a slot, as the card of a week says it: « lundi soir ». */
function weekSlotName({ date, meal }: { date: string; meal: Meal }): string {
  return `${frenchDayTitle(date).split(' ')[0] ?? ''} ${meal === 'lunch' ? 'midi' : 'soir'}`;
}

const servingsText = (servings: number): string =>
  servings === 1 ? '1 part' : `${String(servings)} parts`;

/** A line as the detail of the card says it, without an app that knows the card. */
function lineText(line: MealPlanLine): string {
  const { content } = line;
  const what =
    content.kind === 'leftovers'
      ? `restes de « ${content.title} »`
      : content.kind === 'newRecipe'
        ? `« ${content.recipe.title} » (nouvelle)`
        : `« ${titleOf(content)} »`;
  const servings = content.kind === 'text' ? '' : `, ${servingsText(content.servings)}`;
  const replaces = line.replaces === null ? '' : ` (remplace « ${line.replaces.title} »)`;
  return `${weekSlotName(line)} : ${what}${servings}${replaces}${line.checked ? '' : ' (décochée)'}`;
}

/** The Monday of the week as the title of the card says it: « 4 janv. ». */
function weekTitle(start: string): string {
  return new Intl.DateTimeFormat('fr-FR', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${start}T00:00:00Z`));
}

/** The week and the slots the model asked, as they read whatever their order and their keys'. */
function askedOf(args: unknown): string {
  const { start, slots } = modelParameters.parse(args);
  return canonical({ start, slots: byDay(slots) });
}

/**
 * The model's call proposes the card: it never unchecks a slot. The app's edit of the action only
 * unchecks: its week and its slots stay the ones saved, or the card is refused.
 */
function checkEdit(args: PlanArgs, { db, actionId }: ToolContext): void {
  if (actionId === undefined) {
    if (args.unchecked !== undefined) refuse(MEAL_PLAN_UNCHECKED);
    return;
  }
  const saved = db.actions.get(actionId);
  if (saved === undefined || askedOf(saved.args) !== askedOf(args)) {
    throw new ProposalRefusal(PLAN_FOR_OWNER, EDITED_FOR_OWNER);
  }
}

/** The card « Remplir la semaine du … ? », its lines checked but those the owner left out. */
function proposalOf(args: PlanArgs, context: ToolContext): ActionProposal {
  const target = args.target;
  if (target === undefined) throw new Error(`No server arguments: ${MEALS_PLAN_TOOL_NAME}`);
  checkEdit(args, context);
  const unchecked = uncheckedKeys(args, target);
  const lines: MealPlanLine[] = target.lines.map((line) => ({
    date: line.date,
    meal: line.meal,
    checked: !unchecked.has(keyOf(line)),
    content: line.content,
    replaces: line.replaces?.shown ?? null,
  }));
  return {
    title: `Remplir la semaine du ${weekTitle(target.start)} ?`,
    detail: lines.map(lineText).join('\n'),
    meal: { kind: 'plan', start: target.start, lines },
  };
}

/** Whether a slot holds what the line puts there: written by an earlier attempt of this action. */
function holds(slot: MealSlot, content: MealPlanContent): boolean {
  switch (content.kind) {
    case 'recipe':
      return slot.recipe?.id === content.recipeId && slot.recipe.servings === content.servings;
    case 'newRecipe':
      return (
        slot.recipe !== null &&
        recipeSearchKey(slot.recipe.title) === recipeSearchKey(content.recipe.title) &&
        slot.recipe.servings === content.servings
      );
    case 'text':
      return slot.text === content.text;
    case 'leftovers':
      return (
        slot.leftoversOf?.date === content.of.date &&
        slot.leftoversOf.meal === content.of.meal &&
        slot.leftoversOf.servings === content.servings
      );
  }
}

/** The result of the confirmation, as the owner and the model read it. */
function resultLabel(filled: number, added: number, skipped: readonly string[]): string {
  const parts = [filled === 1 ? '1 case remplie' : `${String(filled)} cases remplies`];
  if (added > 0) {
    parts.push(
      added === 1 ? '1 recette ajoutée au carnet' : `${String(added)} recettes ajoutées au carnet`,
    );
  }
  const head = parts.join(', ');
  if (skipped.length === 0) return head;
  const left = skipped.length === 1 ? 'laissée telle quelle' : 'laissées telles quelles';
  return `${head} ; ${left} : ${skipped.join(', ')}`;
}

/** Why a confirmation stops before writing anything. */
class Stop extends Error {
  constructor(readonly result: ToolResult) {
    super('stopped');
  }
}

/**
 * Writes the lines kept, in one transaction: the new recipes enter the notebook as their slot is
 * written, a recipe of the same title already there taken instead (the write of an earlier attempt
 * whose answer got lost). A slot that changed since the card, whose recipe is gone, or whose
 * leftovers lost their meal is left as it is, and named; one that already holds what its line puts
 * there counts as filled.
 */
function write(db: Db, target: Target, unchecked: ReadonlySet<string>): ToolResult {
  const today = mealsToday(db);
  const kept = target.lines.filter((line) => !unchecked.has(keyOf(line)));
  if (kept.length === 0) return { ok: false, error: NOTHING_CHECKED };
  try {
    return db.transaction(() => {
      const titles = new Map(
        db.recipes.origins().map(({ id, title }) => [recipeSearchKey(title), id]),
      );
      const fresh = new Set(
        kept.flatMap(({ content }) =>
          content.kind === 'newRecipe' && !titles.has(recipeSearchKey(content.recipe.title))
            ? [recipeSearchKey(content.recipe.title)]
            : [],
        ),
      );
      if (fresh.size > 0 && db.recipes.count() + fresh.size > MAX_RECIPES) {
        throw new Stop({ ok: false, error: RECIPES_FULL });
      }
      const written = new Map<string, string>();
      let added = 0;
      const skipped: string[] = [];
      let filled = 0;
      for (const line of kept) {
        const key = keyOf(line);
        const current = db.meals.slot(line.date, line.meal);
        if (current !== undefined && holds(current, line.content)) {
          written.set(key, current.id);
          filled++;
          continue;
        }
        const same =
          current === undefined
            ? line.replaces === null
            : current.id === line.replaces?.id && current.updatedAt === line.replaces.updatedAt;
        // A new recipe and its slot, together or not at all: a slot the week refuses keeps none.
        let done: WrittenLine | undefined;
        try {
          done = same ? db.transaction(() => writeLine(db, line, written, titles)) : undefined;
        } catch (error) {
          if (!(error instanceof MealError)) throw error;
        }
        if (done === undefined) {
          skipped.push(slotName(line.date, line.meal, today));
          continue;
        }
        written.set(key, done.slotId);
        // Only a recipe this confirmation created counts: one an earlier attempt kept does not.
        if (done.created) added++;
        filled++;
      }
      if (filled === 0) throw new Stop({ ok: false, error: MEAL_PLAN_CHANGED, failure: 'changed' });
      return { ok: true, value: { label: resultLabel(filled, added, skipped) } };
    });
  } catch (error) {
    if (error instanceof Stop) return error.result;
    if (error instanceof RecipeError && error.reason === 'recipes_full') {
      return { ok: false, error: RECIPES_FULL };
    }
    throw error;
  }
}

/** A line written: the id of its slot, and whether a new recipe entered the notebook with it. */
interface WrittenLine {
  slotId: string;
  created: boolean;
}

/**
 * Writes one line, a new recipe kept in the notebook first; `undefined` when the line can no
 * longer be written — its recipe gone, its leftovers without their meal. A refusal of the week
 * (`MealError`) throws: the caller's savepoint takes the new recipe back with it. `titles` learns a
 * new recipe once its slot is written.
 */
function writeLine(
  db: Db,
  line: FrozenLine,
  written: ReadonlyMap<string, string>,
  titles: Map<string, string>,
): WrittenLine | undefined {
  const { content } = line;
  let body: MealSlotPutRequest | undefined;
  let created: [string, string] | undefined;
  switch (content.kind) {
    case 'recipe':
      body =
        db.recipes.get(content.recipeId) === undefined
          ? undefined
          : { recipeId: content.recipeId, servings: content.servings };
      break;
    case 'newRecipe': {
      const key = recipeSearchKey(content.recipe.title);
      let id = titles.get(key);
      if (id === undefined) {
        id = db.recipes.create(content.recipe, { kind: 'murphy' }).id;
        created = [key, id];
      }
      body = { recipeId: id, servings: content.servings };
      break;
    }
    case 'text':
      body = { text: content.text };
      break;
    case 'leftovers': {
      const origin =
        line.from === null
          ? written.get(keyOf(content.of))
          : db.meals.slot(content.of.date, content.of.meal)?.id === line.from
            ? line.from
            : undefined;
      body = origin === undefined ? undefined : { leftoversOf: origin, servings: content.servings };
      break;
    }
  }
  if (body === undefined) return undefined;
  const slot = db.meals.put(line.date, line.meal, body);
  if (created !== undefined) titles.set(...created);
  return { slotId: slot.id, created: created !== undefined };
}

/**
 * The tool that proposes to fill several slots of a week (« Remplir la semaine du … ? », #599). A
 * `write` tool: the call of the model only proposes it, its lines frozen on the card, each checked;
 * the owner unchecks the ones to leave out. Confirmed, the lines kept are written in one
 * transaction, the new recipes entering the notebook (origin murphy); a slot changed since the card
 * is left as it is, and the result names it.
 */
export function createMealsPlanTool(): ToolDefinition<typeof planParameters> {
  return {
    name: MEALS_PLAN_TOOL_NAME,
    description:
      'Propose to fill several slots of one week of meals: the owner reads one line per slot on a ' +
      'card, unchecks the ones to leave out, and confirms. start is a day of the week; each slot ' +
      'has its date and meal (lunch, dinner) and one of: recipeId (a recipe of the notebook), ' +
      'newRecipe (a whole new recipe, as recipes_save takes it: two per week at most, kept in the ' +
      'notebook with its slot), text (a meal without recipe), leftoversOf (the date and meal of a ' +
      `filled slot or of another slot of the card, of the ${String(MEAL_LEFTOVERS_DAYS)} days ` +
      'before, or the lunch for the dinner); servings for a recipe or leftovers. A filled slot is ' +
      'replaced, and the card says so. Read the week with meals first. Never say it is done: the ' +
      'owner confirms the card first; the result names the slots left as they were, changed since ' +
      'the card or holding leftovers of a meal left out.',
    parameters: planParameters,
    modelParameters,
    kind: 'write',
    labels: [],
    serverArgs: {
      key: SERVER_ARGS_KEY,
      collect: (context, modelArgs) => collectTarget(modelParameters.parse(modelArgs), context.db),
    },
    proposal: (rawArgs, context) => proposalOf(rawArgs as PlanArgs, context),
    execute: (args: PlanArgs, context: ToolContext): Promise<ToolResult> => {
      const target = args.target;
      if (context.actionId === undefined || target === undefined) {
        return Promise.resolve({ ok: false, error: NO_ACTION });
      }
      const onCard = new Set(target.lines.map(keyOf));
      const unchecked = new Set((args.unchecked ?? []).map(keyOf).filter((key) => onCard.has(key)));
      return Promise.resolve(write(context.db, target, unchecked));
    },
  };
}
