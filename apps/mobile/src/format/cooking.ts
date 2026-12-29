import {
  cookingCommand,
  formatQuantity,
  MAX_RECIPE_SERVINGS,
  MAX_REMINDER_TEXT_LENGTH,
  MIN_RECIPE_SERVINGS,
  scaleQuantity,
  stepIngredients,
  type Recipe,
  type RecipeIngredient,
  type Timer,
} from '@murphy/shared';

import { runningTimers } from './reminders';
import { ingredientQuantityLabel, stepDurationLabel } from './recipes';

/*
 * The texts of the cooking mode (#588, mockup of the notebook, section 3): the servings chosen on
 * the recipe, « Pour cette étape », the timers launched from the mode, and what the voice says and
 * understands. The commands are recognised on the phone (`cookingCommand`), never by the model.
 */

/** Said aloud when « précédent » is asked on the first step. */
export const FIRST_STEP = 'C’est la première étape.';
/** Said aloud when « suivant » is asked on the last step: « Terminé » stays a touch. */
export const LAST_STEP = 'C’est la dernière étape. Touche « Terminé » quand c’est prêt.';
/** Said aloud when « lance le minuteur » is asked on a step without a duration. */
export const NO_TIMER = 'Cette étape n’a pas de minuteur.';
/** Said aloud for a phrase that is no command (design, « À voix haute »). */
export const COOKING_NOT_UNDERSTOOD =
  'Je n’ai pas compris. Dis « suivant », « répète » ou « combien de… ».';

/** Said aloud once the timer of the step is launched: « Minuteur de 5 min lancé. ». */
export function timerLaunched(seconds: number): string {
  return `Minuteur de ${stepDurationLabel(seconds)} lancé.`;
}

/**
 * The servings of the cooking mode: those chosen on the recipe's screen (`?servings=2`), or the
 * recipe's own when the parameter is missing or out of bounds.
 */
export function cookingServings(param: string | string[] | undefined, own: number): number {
  if (typeof param !== 'string' || !/^\d{1,2}$/u.test(param)) return own;
  const servings = Number(param);
  return servings >= MIN_RECIPE_SERVINGS && servings <= MAX_RECIPE_SERVINGS ? servings : own;
}

/** How a unit is said aloud: its singular, its plural and whether it is feminine. */
interface SpokenUnit {
  one: string;
  many: string;
  feminine: boolean;
}

function unit(one: string, feminine = false, many = `${one}s`): SpokenUnit {
  return { one, many, feminine };
}

/** The units `parseIngredientLine` writes, as the voice says them. */
const SPOKEN_UNITS: Readonly<Record<string, SpokenUnit>> = {
  g: unit('gramme'),
  kg: unit('kilo'),
  mg: unit('milligramme'),
  ml: unit('millilitre'),
  cl: unit('centilitre'),
  dl: unit('décilitre'),
  l: unit('litre'),
  'c. à s.': unit('cuillère à soupe', true, 'cuillères à soupe'),
  'c. à c.': unit('cuillère à café', true, 'cuillères à café'),
  pincée: unit('pincée', true),
  gousse: unit('gousse', true),
  tranche: unit('tranche', true),
  sachet: unit('sachet'),
  pot: unit('pot'),
  boîte: unit('boîte', true),
  verre: unit('verre'),
  tasse: unit('tasse', true),
  botte: unit('botte', true),
  brin: unit('brin'),
  feuille: unit('feuille', true),
  poignée: unit('poignée', true),
  noix: unit('noix', true, 'noix'),
  filet: unit('filet'),
  morceau: unit('morceau', false, 'morceaux'),
};

/** The fractions `formatQuantity` writes as one character, in words. */
const FRACTION_WORDS: Readonly<Record<string, string>> = {
  '¼': 'un quart',
  '⅓': 'un tiers',
  '½': 'un demi',
  '⅔': 'deux tiers',
  '¾': 'trois quarts',
};

/** The names of the kitchen whose « h » is aspirated: « de haricots », never « d’haricots ». */
const ASPIRATED_H = /^h(?:aricot|achis|omard|areng|addock|oumous|ampe)/iu;

/**
 * « de » before a name, « d’ » before a vowel or a silent « h »: « de farine », « d’huile »,
 * « d’œufs », « de haricots ».
 */
function of(name: string): string {
  const plain = name.normalize('NFD');
  const elided = /^[aeiouœæ]/iu.test(plain) || (/^h/iu.test(plain) && !ASPIRATED_H.test(plain));
  return elided ? `d’${name}` : `de ${name}`;
}

/** A quantity and its unit as the voice says them: « 20 centilitres », « une demi-cuillère à soupe ». */
function spokenAmount(quantity: number, unitName: string | null): string {
  const written = formatQuantity(quantity);
  const fraction = FRACTION_WORDS[written];
  if (unitName === null) return fraction ?? written;
  const known = SPOKEN_UNITS[unitName];
  if (known === undefined) return `${fraction ?? written} ${unitName}`;
  if (written === '½') return `${known.feminine ? 'une' : 'un'} demi-${known.one}`;
  if (fraction !== undefined) return `${fraction} de ${known.one}`;
  if (quantity === 1) return `${known.feminine ? 'une' : 'un'} ${known.one}`;
  return `${written} ${quantity >= 2 ? known.many : known.one}`;
}

/**
 * An ingredient at a quantity, written as « Pour cette étape » shows it (« 300 g de blancs de
 * poulet ») or, `spoken`, as the voice says it (« 300 grammes de blancs de poulet »). Without a
 * quantity, its name alone.
 */
export function ingredientPhrase(
  ingredient: RecipeIngredient,
  quantity: number | null,
  { spoken = false }: { spoken?: boolean } = {},
): string {
  if (quantity === null) return ingredient.name;
  const amount = spoken
    ? spokenAmount(quantity, ingredient.unit)
    : ingredientQuantityLabel(quantity, ingredient.unit);
  return ingredient.unit === null
    ? `${amount} ${ingredient.name}`
    : `${amount} ${of(ingredient.name)}`;
}

/** The quantity of an ingredient for the servings chosen. */
function scaled(ingredient: RecipeIngredient, recipe: Recipe, servings: number): number | null {
  return scaleQuantity(ingredient.quantity, ingredient.unit, recipe.servings, servings);
}

/** « Pour cette étape »: the ingredients the step names (`stepIngredients`), at the servings chosen. */
export function stepUses(step: string, recipe: Recipe, servings: number): string[] {
  return stepIngredients(step, recipe.ingredients).map((ingredient) =>
    ingredientPhrase(ingredient, scaled(ingredient, recipe, servings)),
  );
}

/** The text with its first letter in capital. */
function capitalized(text: string): string {
  return text.charAt(0).toLocaleUpperCase('fr-FR') + text.slice(1);
}

/**
 * The answer to « combien de … ? », from the ingredients at the servings chosen: « 20 centilitres
 * de lait de coco. ». An ingredient named exactly comes alone; otherwise every ingredient whose
 * name holds the words asked, or is held in them. `name` comes folded from `cookingCommand`.
 */
export function howMuchAnswer(name: string, recipe: Recipe, servings: number): string {
  const asked: RecipeIngredient = { quantity: null, unit: null, name, detail: null };
  const holds = (ingredient: RecipeIngredient) =>
    stepIngredients(ingredient.name, [asked]).length > 0;
  const heldIn = (ingredient: RecipeIngredient) => stepIngredients(name, [ingredient]).length > 0;
  const exact = recipe.ingredients.filter((one) => holds(one) && heldIn(one));
  const found =
    exact.length > 0 ? exact : recipe.ingredients.filter((one) => holds(one) || heldIn(one));
  if (found.length === 0) return `Je ne trouve pas ${name} dans la recette.`;
  const said = found.map((ingredient) => {
    const quantity = scaled(ingredient, recipe, servings);
    if (quantity !== null) return ingredientPhrase(ingredient, quantity, { spoken: true });
    return `${ingredient.name} : ${ingredient.detail ?? 'pas de quantité dans la recette'}`;
  });
  return `${capitalized(said.join(' et '))}.`;
}

/** A step as the voice reads it: « Étape 2 sur 4. Faire revenir l’oignon… ». */
export function spokenStep(index: number, total: number, text: string): string {
  return `Étape ${String(index + 1)} sur ${String(total)}. ${text}`;
}

/** How many words of a step name its timer. */
const TIMER_WORDS = 4;

/** Separates the recipe's title from the start of the step, in a timer's label. */
const TIMER_SEPARATOR = ' · ';

/**
 * The label of a timer launched from the cooking mode (design): « <titre> · <début de l'étape> »,
 * cut to what the server accepts (`MAX_REMINDER_TEXT_LENGTH`), never in the middle of a character.
 */
export function cookingTimerLabel(title: string, step: string): string {
  const words = step.split(/\s+/u).filter((word) => word !== '');
  const start =
    words.length > TIMER_WORDS ? `${words.slice(0, TIMER_WORDS).join(' ')}…` : words.join(' ');
  const label = `${title}${TIMER_SEPARATOR}${start}`;
  if (label.length <= MAX_REMINDER_TEXT_LENGTH) return label;
  const characters = Array.from(label);
  let cut = '';
  for (const character of characters) {
    if (cut.length + character.length > MAX_REMINDER_TEXT_LENGTH - 1) break;
    cut += character;
  }
  return `${cut.trimEnd()}…`;
}

/** A timer of the mode as its row names it: its label without the title, already at the top. */
export function cookingTimerName(label: string | null, title: string): string {
  if (label === null) return 'Minuteur';
  const prefix = `${title}${TIMER_SEPARATOR}`;
  return label.startsWith(prefix) ? label.slice(prefix.length) : label;
}

/**
 * The timers of this recipe still running (their label starts with its title), the next to ring
 * first: those launched from the mode, found again when it opens anew.
 */
export function cookingTimers(timers: readonly Timer[], title: string, now: number): Timer[] {
  const prefix = `${title}${TIMER_SEPARATOR}`;
  return runningTimers(timers, now).filter((one) => one.label?.startsWith(prefix) === true);
}

/** The first message of the discussion « Demander à Murphy » opens (design, « À voix haute »). */
export function askMurphyMessage(title: string, phrase: string): string {
  return `À propos de la recette « ${title} » : ${phrase}`;
}

/** The button that asks Murphy a phrase the voice did not understand. */
export function askMurphyLabel(phrase: string): string {
  return `Demander à Murphy : « ${phrase} »`;
}

/** Where the cooking mode stands, for a phrase heard. */
export interface CookingPlace {
  recipe: Recipe;
  servings: number;
  /** The step on screen, from 0. */
  index: number;
}

/**
 * What a phrase heard while cooking does: go to a step, say something, launch the step's timer,
 * stop the voice, or nothing understood (a question for Murphy).
 */
export type CookingAction =
  | { kind: 'go'; index: number }
  | { kind: 'say'; text: string }
  | { kind: 'timer'; seconds: number }
  | { kind: 'stop' }
  | { kind: 'unknown' };

/** What a phrase heard does, at `place` (`cookingCommand` reads it, on the phone). */
export function cookingReply(
  text: string,
  { recipe, servings, index }: CookingPlace,
): CookingAction {
  const command = cookingCommand(text);
  const steps = recipe.steps;
  const step = steps[index];
  if (command === null || step === undefined) return { kind: 'unknown' };
  if (typeof command === 'object') {
    return { kind: 'say', text: howMuchAnswer(command.howMuch, recipe, servings) };
  }
  switch (command) {
    case 'next':
      return index + 1 < steps.length
        ? { kind: 'go', index: index + 1 }
        : { kind: 'say', text: LAST_STEP };
    case 'previous':
      return index > 0 ? { kind: 'go', index: index - 1 } : { kind: 'say', text: FIRST_STEP };
    case 'repeat':
      return { kind: 'say', text: spokenStep(index, steps.length, step.text) };
    case 'timer':
      return step.durationSeconds === null
        ? { kind: 'say', text: NO_TIMER }
        : { kind: 'timer', seconds: step.durationSeconds };
    case 'stop':
      return { kind: 'stop' };
  }
}
