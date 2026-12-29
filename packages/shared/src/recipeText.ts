import { MAX_RECIPE_QUANTITY, MAX_RECIPE_STEP_SECONDS, type RecipeIngredient } from './recipes';
import { cleanLine } from './text';

/** The apostrophes a phone or a page may write. */
const APOSTROPHES = /[’‘ʼ`´]/gu;

/**
 * The text folded character for character, each UTF-16 unit into one: lowercase, without its
 * accents, the apostrophes straight. The places of the folded text are those of the text, so that
 * what a pattern finds in the one is cut from the other.
 */
function foldInPlace(text: string): string {
  let folded = '';
  for (let index = 0; index < text.length; index++) {
    // The base letter of the unit, lowercased; one unit always, even for a letter whose lowercase
    // takes two.
    folded += text.charAt(index).normalize('NFD').charAt(0).toLowerCase().charAt(0);
  }
  return folded.replace(APOSTROPHES, "'");
}

/** The text as it is compared: lowercase, without accents, `œ` and `æ` spelled out. */
function foldKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/œ/gu, 'oe')
    .replace(/æ/gu, 'ae')
    .replace(APOSTROPHES, "'");
}

/**
 * A text of a recipe as the search compares it (`GET /recipes?query`): one line, lowercase,
 * without accents, `œ` and `æ` spelled out, the apostrophes straight.
 */
export function recipeSearchKey(text: string): string {
  return foldKey(cleanLine(text));
}

const VULGAR_FRACTIONS: Readonly<Record<string, number>> = {
  '¼': 1 / 4,
  '½': 1 / 2,
  '¾': 3 / 4,
  '⅓': 1 / 3,
  '⅔': 2 / 3,
  '⅛': 1 / 8,
};

const VULGAR = '[¼½¾⅓⅔⅛]';

/** A quantity at the start of a line, folded: mixed numbers, fractions, decimals, « un », « une ». */
const QUANTITY = `(?:\\d+\\s+\\d+/\\d+|\\d+\\s*${VULGAR}|\\d+/\\d+|\\d+(?:[.,]\\d+)?|${VULGAR}|une?(?=\\s))`;

/**
 * The units read, folded, each with the way it is written back. A unit is a whole word: what
 * follows is never a letter.
 */
const UNITS: readonly (readonly [string, string])[] = [
  // « c. à s. », « c à s », « cs ».
  ['c\\.?\\s*(?:a\\.?\\s*)?s\\.?', 'c. à s.'],
  ['c\\.?\\s*(?:a\\.?\\s*)?c\\.?', 'c. à c.'],
  ['cuill?(?:ere|eree|iere)?s?\\.?\\s+a\\s+soupe', 'c. à s.'],
  ['cuill?(?:ere|eree|iere)?s?\\.?\\s+a\\s+cafe', 'c. à c.'],
  ['kilogrammes?|kilos?|kg', 'kg'],
  ['milligrammes?|mg', 'mg'],
  ['grammes?|gr|g', 'g'],
  ['millilitres?|ml', 'ml'],
  ['centilitres?|cl', 'cl'],
  ['decilitres?|dl', 'dl'],
  ['litres?|l', 'l'],
  ['pincees?', 'pincée'],
  ['gousses?', 'gousse'],
  ['tranches?', 'tranche'],
  ['sachets?', 'sachet'],
  ['pots?', 'pot'],
  ['boites?', 'boîte'],
  ['verres?', 'verre'],
  ['tasses?', 'tasse'],
  ['bottes?', 'botte'],
  ['brins?', 'brin'],
  ['feuilles?', 'feuille'],
  ['poignees?', 'poignée'],
  ['noix', 'noix'],
  ['filets?', 'filet'],
  ['morceaux?', 'morceau'],
];

/** A quantity, then a multiplier (« 2 x 250 ») or an interval (« 2 à 3 »), if any. */
const LINE_START = new RegExp(
  `^(${QUANTITY})(?:\\s*[x×]\\s*(${QUANTITY})|(\\s*(?:-|–|a)\\s*)(${QUANTITY}))?(?![\\p{N}/])`,
  'u',
);

const UNIT_PATTERNS = UNITS.map(
  ([pattern, unit]) => [new RegExp(`^\\s*(?:${pattern})(?!\\p{L})`, 'u'), unit] as const,
);

/**
 * A unit as `parseIngredientLine` writes it back (« cs », « c à s » and « cuillères à soupe » are
 * « c. à s. », « grammes » is « g », « pots » is « pot »), the whole text being one unit of
 * `UNITS`; `null` for any other text. The one table of the units: the shopping compares by it.
 */
export function canonicalUnit(unit: string): string | null {
  const folded = foldInPlace(cleanLine(unit));
  for (const [pattern, written] of UNIT_PATTERNS) {
    if (pattern.exec(folded)?.[0].length === folded.length && folded !== '') return written;
  }
  return null;
}

/** « de », « des », « d' » before the name. */
const OF = /^\s*(?:(?:de|des)(?:\s+|$)|d')/u;

/** The value of a quantity as `QUANTITY` reads it, folded; `NaN` or infinite when it is none. */
function quantityValue(text: string): number {
  if (text === 'un' || text === 'une') return 1;
  const mixed = /^(\d+)\s+(\d+)\/(\d+)$/u.exec(text);
  if (mixed !== null) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  const fraction = /^(\d+)\/(\d+)$/u.exec(text);
  if (fraction !== null) return Number(fraction[1]) / Number(fraction[2]);
  const vulgar = VULGAR_FRACTIONS[text.slice(-1)];
  // `Number('')` is 0: « ½ » alone.
  if (vulgar !== undefined) return Number(text.slice(0, -1).trim()) + vulgar;
  return Number(text.replace(',', '.'));
}

function unparsed(line: string): RecipeIngredient {
  return { quantity: null, unit: null, name: line, detail: null };
}

/**
 * An ingredient read from a line: « 250 g de farine » gives `{ 250, 'g', 'farine' }`. It reads
 * decimals with a comma or a point, fractions (« 1/2 », « ½ », « 1 ½ ») and « un », « une »; a
 * closed list of units and their plurals (`UNITS`), written back in one form (« cuillères à
 * soupe » is « c. à s. »); it removes « de », « d' », « des » before the name. A multiplier
 * gives the product (« 2 x 250 g » is 500 g). An interval
 * (« 2 à 3 ») keeps its first value and goes whole to the detail. A unit with nothing after it is
 * the name (« 3 noix »). A line it does not understand is the name, whole, without quantity.
 */
export function parseIngredientLine(text: string): RecipeIngredient {
  const line = cleanLine(text);
  const folded = foldInPlace(line);
  const start = LINE_START.exec(folded);
  if (start === null) return unparsed(line);
  const [matched, first = '', factor, , second] = start;
  // « un peu de sel » is no quantity.
  if (
    (first === 'un' || first === 'une') &&
    /^\s+peu(?!\p{L})/u.test(folded.slice(matched.length))
  ) {
    return unparsed(line);
  }
  const quantity = quantityValue(first) * (factor === undefined ? 1 : quantityValue(factor));
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > MAX_RECIPE_QUANTITY) {
    return unparsed(line);
  }
  if (second !== undefined && !Number.isFinite(quantityValue(second))) return unparsed(line);
  const detail = second === undefined ? null : line.slice(0, matched.length);
  const rest = matched.length;
  for (const [pattern, unit] of UNIT_PATTERNS) {
    const found = pattern.exec(folded.slice(rest));
    if (found === null) continue;
    const name = nameAfter(line, folded, rest + found[0].length);
    if (name !== '') return { quantity, unit, name, detail };
    break;
  }
  const name = nameAfter(line, folded, rest);
  if (name === '') return unparsed(line);
  return { quantity, unit: null, name, detail };
}

/** The name from `from` on, without the « de » that may come first. */
function nameAfter(line: string, folded: string, from: number): string {
  const of = OF.exec(folded.slice(from));
  return line.slice(from + (of?.[0].length ?? 0)).trim();
}

/**
 * A duration, folded: a number, a fraction as the ingredients read them (`QUANTITY`, without « un »)
 * or an interval, its first value kept, then a unit of time. Never a part of a number or a fraction:
 * the « 2 » of « 1/2 » is none.
 */
const NUMBER = `(?:\\d+\\s+\\d+/\\d+|\\d+\\s*${VULGAR}|\\d+/\\d+|\\d+(?:[.,]\\d+)?|${VULGAR})`;

const DURATION = new RegExp(
  `(?<![\\p{L}\\p{N}/¼½¾⅓⅔⅛])(${NUMBER})(?:\\s*(?:-|–|a)\\s*${NUMBER})?\\s*(heures?|h|minutes?|mins?|mn|secondes?|sec|s)(?!\\p{L})`,
  'u',
);

/** What may follow hours: « 30 », « 30 min », « et demie ». */
const AFTER_HOURS = /^\s*(?:et\s+(demie?)|(\d{1,2})(?:\s*(?:minutes?|mins?|mn))?(?![\p{L}\p{N}]))/u;

/**
 * The first duration a step gives (« 20 min », « 1 h 30 », « 1h », « 45 secondes », « 2 heures »),
 * in seconds; `null` when there is none, or beyond a day, which no timer runs.
 */
export function stepDuration(text: string): number | null {
  const folded = foldInPlace(cleanLine(text));
  const found = DURATION.exec(folded);
  if (found === null) return null;
  const [matched, number = '', unit = ''] = found;
  const value = quantityValue(number);
  if (!Number.isFinite(value)) return null;
  let seconds: number;
  if (unit.startsWith('h')) {
    seconds = value * 3600;
    const after = AFTER_HOURS.exec(folded.slice(found.index + matched.length));
    if (after?.[1] !== undefined) seconds += 1800;
    else if (after?.[2] !== undefined && Number(after[2]) < 60) seconds += Number(after[2]) * 60;
  } else if (unit.startsWith('m')) {
    seconds = value * 60;
  } else {
    seconds = value;
  }
  const rounded = Math.round(seconds);
  return rounded > 0 && rounded <= MAX_RECIPE_STEP_SECONDS ? rounded : null;
}

/**
 * The words of a text, folded, each in the singular: a final `s` or `x` dropped from a word of
 * more than two letters. Letters and digits make the words; anything else (spaces, apostrophes,
 * punctuation) parts them.
 */
function singularWords(text: string): string[] {
  return foldKey(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '')
    .map((word) => (word.length > 2 ? word.replace(/[sx]$/u, '') : word));
}

/**
 * The words of the name of an ingredient as they are compared, without case, accents nor simple
 * plural (`singularWords`): « Pommes de terre » and « pomme de terre » give the same ones.
 */
export function ingredientWords(name: string): string[] {
  return singularWords(name);
}

/** The name of an ingredient as two recipes or a list are compared: its words, one space apart. */
export function ingredientNameKey(name: string): string {
  return singularWords(name).join(' ');
}

/** Whether `words` holds `name`, its words in a row. */
function holds(words: readonly string[], name: readonly string[]): boolean {
  if (name.length === 0) return false;
  for (let start = 0; start + name.length <= words.length; start++) {
    if (name.every((word, index) => words[start + index] === word)) return true;
  }
  return false;
}

/**
 * The ingredients a step names, in their own order, each once: those whose name appears in the
 * text as whole words in a row, without case nor accents, in the singular or with a simple plural.
 * No pattern is built from a name: the words are compared one by one.
 */
export function stepIngredients(
  step: string,
  ingredients: readonly RecipeIngredient[],
): RecipeIngredient[] {
  const words = singularWords(step);
  return ingredients.filter((ingredient) => holds(words, singularWords(ingredient.name)));
}

/** What the voice may ask while cooking. */
export type CookingCommand =
  'next' | 'previous' | 'repeat' | 'timer' | 'stop' | { howMuch: string } | null;

/** The words of politeness and the fillers, removed before the phrase is read. */
const FILLERS =
  /\b(?:s il te plait|s il vous plait|stp|svp|merci|please|est ce que tu peux|tu peux|peux tu|ok|okay|d accord|alors|euh|bon|vas y|allez|murphy)\b/gu;

const COMMANDS = new Map<string, Exclude<CookingCommand, null | { howMuch: string }>>(
  Object.entries({
    suivant: 'next',
    suivante: 'next',
    'etape suivante': 'next',
    'l etape suivante': 'next',
    apres: 'next',
    'et apres': 'next',
    'la suite': 'next',
    precedent: 'previous',
    precedente: 'previous',
    'etape precedente': 'previous',
    'l etape precedente': 'previous',
    retour: 'previous',
    reviens: 'previous',
    'en arriere': 'previous',
    repete: 'repeat',
    repetes: 'repeat',
    repeter: 'repeat',
    encore: 'repeat',
    'encore une fois': 'repeat',
    redis: 'repeat',
    minuteur: 'timer',
    'le minuteur': 'timer',
    'lance le minuteur': 'timer',
    'demarre le minuteur': 'timer',
    'mets le minuteur': 'timer',
    stop: 'stop',
    stoppe: 'stop',
    arrete: 'stop',
    arretes: 'stop',
    arreter: 'stop',
    'arrete toi': 'stop',
  } as const),
);

const HOW_MUCH =
  /^(?:il (?:me )?faut )?combien (?:faut il |il (?:me )?faut )?(?:de |d )(.+?)(?: (?:il (?:me )?faut|faut il|je mets|je dois mettre))?$/u;

/** « combien de temps » asks for a time, not for an ingredient: a question for Murphy. */
const NOT_INGREDIENTS = /^(?:temps|minutes?|heures?)(?: |$)/u;

/**
 * The command a phrase heard while cooking gives: `next`, `previous`, `repeat`, `timer`, `stop`,
 * `{ howMuch: name }` (« combien de lait de coco ? », the name folded), or `null` for anything
 * else, which is a question for Murphy. Read without case, accents, punctuation, words of
 * politeness nor fillers; a command is the whole phrase, never a word inside a question.
 */
export function cookingCommand(text: string): CookingCommand {
  const phrase = foldKey(text)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(FILLERS, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (phrase === '') return null;
  const command = COMMANDS.get(phrase);
  if (command !== undefined) return command;
  const howMuch = HOW_MUCH.exec(phrase)?.[1];
  if (howMuch === undefined || NOT_INGREDIENTS.test(howMuch)) return null;
  return { howMuch };
}
