import type { MealToolResult, RecipeToolResult } from '@murphy/shared';

import type { ActivityStep } from '../state/messages';
import { isServiceTool } from './mcp';

/**
 * What a tool does, for the accessory of the mascot. `service`: a tool of a service the owner
 * plugged in (MCP), whose name the server prefixes with the service's (`notes_de_test__…`).
 */
export type ToolKind = 'search' | 'page' | 'weather' | 'time' | 'service' | 'other';

/** What the mascot holds while it works (`travaille`): it depends on the tool, and varies. */
export type MurphyAccessory =
  | 'magnifier'
  | 'binoculars'
  | 'book'
  | 'newspaper'
  | 'glasses'
  | 'umbrella'
  | 'cloud'
  | 'sunglasses'
  | 'watch'
  | 'hourglass'
  | 'wrench'
  | 'gear';

/** The tools of the server (`apps/server/src/tools/`), by name. */
const KINDS: ReadonlyMap<string, ToolKind> = new Map([
  ['web_search', 'search'],
  ['read_page', 'page'],
  // Reading or searching a document: the mascot holds what it reads a page with.
  ['documents', 'page'],
  ['weather', 'weather'],
  ['datetime', 'time'],
]);

/** The kind of the tool of a step: `other` for a tool this app does not know, or no name. */
export function toolKindOf(step: Pick<ActivityStep, 'tool'>): ToolKind {
  if (step.tool === undefined) return 'other';
  if (isServiceTool(step.tool)) return 'service';
  return KINDS.get(step.tool) ?? 'other';
}

/**
 * A tool too quick to show in the status line (the date and the time, owner's decision): it
 * still counts in « N étapes ».
 */
export function isQuietStep(step: Pick<ActivityStep, 'tool'>): boolean {
  return toolKindOf(step) === 'time';
}

/**
 * The card of the tool `recipes` a step shows under the reply, in the place of its bubble (#587):
 * the recipes a search found, or the small change made. A search that found nothing stays a bubble.
 */
export function shownRecipeCard(card: RecipeToolResult | undefined): RecipeToolResult | null {
  if (card === undefined) return null;
  if (card.action === 'found' && card.recipes.length === 0) return null;
  return card;
}

/**
 * The card of Murphy's tool of the week a step carries, when it shows under the reply: a slot
 * changed, or « Faire les courses » with something to buy. Without anything to buy, the bubble
 * stays.
 */
export function shownMealCard(card: MealToolResult | undefined): MealToolResult | null {
  if (card === undefined) return null;
  if (card.action === 'shopping' && card.needs === 0) return null;
  return card;
}

/**
 * Whether a step became a card under the reply — of the lists (#277), of a reminder or of a timer
 * (#283), of the mails Murphy shows (#441), of the notebook of recipes (#587, a search that found
 * nothing aside), of the week of meals (#602, a shopping with nothing to buy aside): it no longer
 * shows as a bubble, nor counts among the steps.
 */
function isCardStep(
  step: Pick<ActivityStep, 'list' | 'reminder' | 'timer' | 'mail' | 'recipe' | 'meal'>,
): boolean {
  return (
    step.list !== undefined ||
    step.reminder !== undefined ||
    step.timer !== undefined ||
    step.mail !== undefined ||
    shownRecipeCard(step.recipe) !== null ||
    shownMealCard(step.meal) !== null
  );
}

/**
 * The step the status line shows: the oldest one running, quiet ones aside, and its number among
 * the steps (from 1). A step that became a card (`isCardStep`) is not counted: like « N étapes »
 * at the end, the number counts the bubbles. `undefined` when none runs.
 */
export function currentStep(
  steps: readonly ActivityStep[],
): { step: ActivityStep; number: number } | undefined {
  const index = steps.findIndex((step) => step.state === 'running' && !isQuietStep(step));
  const step = steps[index];
  if (step === undefined) return undefined;
  const cards = steps.slice(0, index).filter(isCardStep).length;
  return { step, number: index + 1 - cards };
}

/**
 * The step the mascot works for: the oldest one running, quiet ones included (it holds a watch
 * for the time, which the status line leaves out). `rank` counts the steps of its kind so far,
 * itself included: two searches of a reply get two different accessories (`pickAccessory`).
 */
export function workingStep(
  steps: readonly ActivityStep[],
): { step: ActivityStep; kind: ToolKind; rank: number } | undefined {
  const index = steps.findIndex((step) => step.state === 'running');
  const step = steps[index];
  if (step === undefined) return undefined;
  const kind = toolKindOf(step);
  const rank = steps.slice(0, index + 1).filter((other) => toolKindOf(other) === kind).length;
  return { step, kind, rank };
}

/** The label with a capital, for the list where it does not follow « Murphy ». */
export function capitalize(label: string): string {
  const [first = ''] = label;
  return first.toLocaleUpperCase('fr-FR') + label.slice(first.length);
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count > 1 ? 's' : ''}`;
}

function failures(steps: readonly ActivityStep[]): number {
  return steps.filter((step) => step.state === 'failed').length;
}

/** « 3 étapes », « 1 étape · 1 échec »: what the button under a reply says. */
export function stepsSummary(steps: readonly ActivityStep[]): string {
  const failed = failures(steps);
  const summary = plural(steps.length, 'étape');
  return failed > 0 ? `${summary} · ${plural(failed, 'échec')}` : summary;
}

/** « 3 étapes de Murphy, dont 1 en échec »: what a screen reader says of that button. */
export function stepsAccessibilityLabel(steps: readonly ActivityStep[]): string {
  const failed = failures(steps);
  const label = `${plural(steps.length, 'étape')} de Murphy`;
  return failed > 0 ? `${label}, dont ${String(failed)} en échec` : label;
}

/**
 * What the mascot holds while a tool works, by kind (owner's decision: not always the same one).
 * A tool of a service always gets the wrench of the « other » tools (maquette MCP, section 4):
 * Murphy knows nothing of it but its description.
 */
export const ACCESSORIES: Readonly<Record<ToolKind, readonly MurphyAccessory[]>> = Object.freeze({
  search: Object.freeze(['magnifier', 'binoculars'] as const),
  page: Object.freeze(['book', 'newspaper', 'glasses'] as const),
  weather: Object.freeze(['umbrella', 'cloud', 'sunglasses'] as const),
  time: Object.freeze(['watch', 'hourglass'] as const),
  service: Object.freeze(['wrench'] as const),
  other: Object.freeze(['wrench', 'gear'] as const),
});

/**
 * The accessory of the step of rank `number` among the steps of its kind in a reply
 * (`workingStep`), for a draw in [0, 1[ made once per reply: two steps of the same kind get two
 * different accessories, in turn.
 */
export function pickAccessory(kind: ToolKind, draw: number, number: number): MurphyAccessory {
  const options = ACCESSORIES[kind];
  // A draw out of [0, 1[ (a bad random source) still lands in the list.
  const clamped = Number.isFinite(draw) ? Math.min(Math.max(draw, 0), 1 - Number.EPSILON) : 0;
  const index = (Math.floor(clamped * options.length) + Math.max(number, 0)) % options.length;
  return options[index] ?? 'gear';
}
