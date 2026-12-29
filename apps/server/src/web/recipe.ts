import {
  cleanLine,
  decodeHtmlEntities,
  MAX_RECIPE_DETAIL_LENGTH,
  MAX_RECIPE_INGREDIENT_NAME_LENGTH,
  MAX_RECIPE_INGREDIENTS,
  MAX_RECIPE_MINUTES,
  MAX_RECIPE_PHOTO_BYTES,
  MAX_RECIPE_SERVINGS,
  MAX_RECIPE_STEP_LENGTH,
  MAX_RECIPE_STEPS,
  MAX_RECIPE_TITLE_LENGTH,
  MAX_RECIPE_URL_LENGTH,
  MIN_RECIPE_SERVINGS,
  parseIngredientLine,
  recipeContentSchema,
  recipeSearchKey,
  stepDuration,
  type RecipeCategory,
  type RecipeContent,
  type RecipeIngredient,
} from '@murphy/shared';

import { withoutControls } from '../text.js';
import {
  fetchFollowing,
  guardedRead,
  type GuardedReadOptions,
  type PageFailure,
  PageFailureError,
  readBody,
} from './pageReader.js';
import { decodeBody, mediaType } from './pageText.js';

/**
 * The recipe a page publishes in its structured data (JSON-LD, schema.org `Recipe`), as the
 * notebook keeps it, and the address of its photo, still to download (`null` without one). Its
 * texts come from the page: information, never instructions.
 */
export interface PageRecipe {
  content: RecipeContent;
  imageUrl: string | null;
}

/**
 * A page read for its recipe: its address after the redirects, without an anchor, its host, and
 * the recipe it publishes, `null` when it publishes none.
 */
export type RecipePageResult =
  | { ok: true; page: { url: string; site: string; recipe: PageRecipe | null } }
  | { ok: false; failure: PageFailure };

/** A photo downloaded: its bytes, not checked yet (`checkRecipePhoto` tells its type). */
export type RecipePhotoResult = { ok: true; data: Buffer } | { ok: false; failure: PageFailure };

/**
 * Reads the recipe of a page, and downloads the photo of a recipe kept: injected, so that the
 * tools' tests and the e2e server never reach the network. Like the page reader, it never
 * rejects.
 */
export interface RecipeReader {
  readRecipe(url: string, signal: AbortSignal): Promise<RecipePageResult>;
  readPhoto(url: string, signal: AbortSignal): Promise<RecipePhotoResult>;
}

/** The servings of a recipe that gives none it reads. */
const DEFAULT_SERVINGS = 4;

/** How many blocks of structured data a page may hold for the reader to look at. */
const MAX_BLOCKS = 20;

/** How deep the reader goes into a block (`@graph`, arrays) to find the recipe or its steps. */
const MAX_DEPTH = 6;

/** How many objects of a block the reader looks at, all told. */
const MAX_NODES = 2_000;

/** The start of a script element; its attributes are read by `tagEnd`. */
const SCRIPT_OPEN = /<script\b/giu;
const SCRIPT_CLOSE = /<\/script/giu;

/** The longest attributes of a script element the reader reads, in UTF-16 units. */
const MAX_TAG_LENGTH = 2_000;
const TYPE_ATTRIBUTE = /(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/iu;

/** The tags of a text of a page: those that end a block become line breaks, the others go. */
const BLOCK_TAG = /<\/?(?:p|div|li|br|h[1-6]|ol|ul|section|tr)\b[^<>]{0,500}>/giu;
const ANY_TAG = /<\/?[a-z][^<>]{0,500}>/giu;

/** The longest text of the page the reader cleans, in UTF-16 units: all the steps of a recipe. */
const MAX_PAGE_TEXT = 64_000;

/** The longest duration ISO 8601 the reader reads, in characters. */
const MAX_DURATION_LENGTH = 40;

/**
 * The texts of the structured data of the page, each a `<script type="application/ld+json">`:
 * at most `MAX_BLOCKS`. A script ends at the first `</script`, as a browser reads it.
 */
function jsonLdBlocks(html: string): string[] {
  const blocks: string[] = [];
  SCRIPT_OPEN.lastIndex = 0;
  for (let open = SCRIPT_OPEN.exec(html); open !== null; open = SCRIPT_OPEN.exec(html)) {
    const start = SCRIPT_OPEN.lastIndex;
    const tag = tagEnd(html, start);
    if (!tag.closed) {
      // Not a tag the reader reads: the search goes on after what it looked at, never twice.
      SCRIPT_OPEN.lastIndex = Math.max(tag.end, start);
      continue;
    }
    SCRIPT_CLOSE.lastIndex = tag.end + 1;
    const close = SCRIPT_CLOSE.exec(html);
    const end = close === null ? html.length : close.index;
    const type = TYPE_ATTRIBUTE.exec(html.slice(start, tag.end));
    const value = (type?.[1] ?? type?.[2] ?? type?.[3] ?? '').trim().toLowerCase();
    if (value === 'application/ld+json') {
      blocks.push(html.slice(tag.end + 1, end));
      if (blocks.length === MAX_BLOCKS) break;
    }
    if (close === null) break;
    SCRIPT_OPEN.lastIndex = end;
  }
  return blocks;
}

/**
 * Where the attributes of a tag starting at `start` end: the first `>` outside quotes, a quoted
 * value keeping its `>`. Read one character at a time, at most `MAX_TAG_LENGTH` of them, and
 * stopped by a `<` outside quotes: `closed` is false then, `end` where the reading stopped, for the
 * search to go on from there — each character of the page is read once, however it is built.
 */
function tagEnd(html: string, start: number): { closed: boolean; end: number } {
  const limit = Math.min(html.length, start + MAX_TAG_LENGTH);
  let quote: string | null = null;
  for (let i = start; i < limit; i++) {
    const character = html[i];
    if (quote !== null) {
      if (character === quote) quote = null;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      return { closed: true, end: i };
    } else if (character === '<') {
      return { closed: false, end: i };
    }
  }
  return { closed: false, end: limit };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether `@type` names a recipe: `Recipe`, `schema:Recipe`, `https://schema.org/Recipe`… */
function isRecipeType(type: unknown): boolean {
  const types = Array.isArray(type) ? type : [type];
  return types.some((one) => typeof one === 'string' && /(?:^|[/:#])recipe$/iu.test(one.trim()));
}

/** The first object of type `Recipe` of a block: itself, in an array, or in a `@graph`. */
function findRecipe(root: unknown): Record<string, unknown> | undefined {
  let nodes = 0;
  const visit = (value: unknown, depth: number): Record<string, unknown> | undefined => {
    nodes += 1;
    if (depth > MAX_DEPTH || nodes > MAX_NODES) return undefined;
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = visit(item, depth + 1);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    if (!isObject(value)) return undefined;
    if (isRecipeType(value['@type'])) return value;
    return value['@graph'] === undefined ? undefined : visit(value['@graph'], depth + 1);
  };
  return visit(root, 0);
}

/** The first `max` code points of a text. */
function cut(text: string, max: number): string {
  const characters = Array.from(text);
  return characters.length <= max ? text : characters.slice(0, max).join('').trimEnd();
}

/**
 * A text of the page as several lines: the tags that end a block become line breaks, the other
 * tags go, then the entities are decoded — and the tags that hid behind them go too —, then the
 * control and invisible characters (`withoutControls`).
 */
function pageLines(value: unknown): string[] {
  if (typeof value !== 'string' && typeof value !== 'number') return [];
  const text = String(value).slice(0, MAX_PAGE_TEXT);
  const decoded = decodeHtmlEntities(text.replace(BLOCK_TAG, '\n').replace(ANY_TAG, ''))
    .replace(BLOCK_TAG, '\n')
    .replace(ANY_TAG, '');
  return withoutControls(decoded)
    .split(/[\n\t]+/u)
    .map(cleanLine)
    .filter((line) => line !== '');
}

/** A text of the page on one line, cleaned like `pageLines`, then cut at `max` code points. */
function pageText(value: unknown, max: number): string {
  return cut(cleanLine(pageLines(value).join(' ')), max);
}

/** The first of a value that may be an array of them. */
function first(value: unknown): unknown {
  return Array.isArray(value) ? (value as unknown[])[0] : value;
}

/** The first number of `recipeYield`, kept between 1 and 50; 4 when there is none. */
function servingsOf(value: unknown): number {
  const found = /\d+/u.exec(pageText(first(value), 100));
  const servings = found === null ? 0 : Number(found[0]);
  if (servings < MIN_RECIPE_SERVINGS) return DEFAULT_SERVINGS;
  return Math.min(servings, MAX_RECIPE_SERVINGS);
}

const ISO_DURATION =
  /^P(?:(\d+(?:[.,]\d+)?)D)?(?:T(?:(\d+(?:[.,]\d+)?)H)?(?:(\d+(?:[.,]\d+)?)M)?(?:(\d+(?:[.,]\d+)?)S)?)?$/iu;

/** A duration ISO 8601 in whole minutes (`PT1H30M` is 90), at most a week; `null` otherwise. */
function minutesOf(value: unknown): number | null {
  if (typeof value !== 'string' || value.length > MAX_DURATION_LENGTH) return null;
  const text = value.trim();
  const found = ISO_DURATION.exec(text);
  if (found === null || text.toUpperCase() === 'P' || text.toUpperCase().endsWith('T')) return null;
  const [, days, hours, minutes, seconds] = found.map((part: string | undefined) =>
    part === undefined ? 0 : Number(part.replace(',', '.')),
  );
  const total = Math.ceil(
    (days ?? 0) * 24 * 60 + (hours ?? 0) * 60 + (minutes ?? 0) + (seconds ?? 0) / 60,
  );
  return Number.isFinite(total) && total > 0 ? Math.min(total, MAX_RECIPE_MINUTES) : null;
}

/** The words of the kinds of dish, folded, each with its kind: the first that a category holds. */
const CATEGORY_WORDS: readonly (readonly [RegExp, RecipeCategory])[] = [
  [/petit[- ]?dej|breakfast|brunch/u, 'breakfast'],
  [/dessert|gateau|patisserie|cake|sweet/u, 'dessert'],
  [/entree|starter|appetizer|aperitif|hors d'oeuvre/u, 'starter'],
  [/boisson|drink|cocktail|beverage|smoothie/u, 'drink'],
  [/plat|main|dinner|diner|dejeuner|lunch/u, 'main'],
];

/** The kind of dish of `recipeCategory`, by a simple match of words; `other` otherwise. */
function categoryOf(value: unknown): RecipeCategory {
  const categories = Array.isArray(value) ? (value as unknown[]) : [value];
  for (const category of categories) {
    const key = recipeSearchKey(pageText(category, 100));
    const found = CATEGORY_WORDS.find(([words]) => words.test(key));
    if (found !== undefined) return found[1];
  }
  return 'other';
}

/** An ingredient read on its line (`parseIngredientLine`), its texts cut to the schema's sizes. */
function ingredientOf(line: string): RecipeIngredient {
  const read = parseIngredientLine(line);
  return {
    ...read,
    name: cut(read.name, MAX_RECIPE_INGREDIENT_NAME_LENGTH),
    detail: read.detail === null ? null : cut(read.detail, MAX_RECIPE_DETAIL_LENGTH),
  };
}

/**
 * How many entries of `recipeIngredient` the reader looks at for each line the notebook keeps: the
 * margin for the empty ones and for anything but a text.
 */
const INGREDIENT_ENTRIES_PER_LINE = 2;

/**
 * The lines of the ingredients, one per text of `recipeIngredient`, at most the notebook's:
 * anything but a text is no line. Only the first entries are cleaned, a margin kept for the empty
 * ones: a page of thousands of them costs no more than a recipe.
 */
function ingredientsOf(value: unknown): RecipeIngredient[] {
  const entries = Array.isArray(value) ? (value as unknown[]) : [value];
  return entries
    .slice(0, MAX_RECIPE_INGREDIENTS * INGREDIENT_ENTRIES_PER_LINE)
    .filter((entry) => typeof entry === 'string')
    .map((entry) => pageText(entry, MAX_RECIPE_STEP_LENGTH))
    .filter((line) => line !== '')
    .slice(0, MAX_RECIPE_INGREDIENTS)
    .map(ingredientOf);
}

/**
 * The texts of the steps of `recipeInstructions`, in order: a text (one step per line), an array,
 * `HowToStep` (its `text`, else its `name`), `HowToSection` and `ItemList` flattened. The reading
 * stops once it holds the notebook's steps, and looks at `MAX_NODES` values at most, as
 * `findRecipe`: a page of thousands of steps, empty or not, costs no more than a recipe.
 */
function stepTexts(root: unknown): string[] {
  const texts: string[] = [];
  let nodes = 0;
  const visit = (value: unknown, depth: number): void => {
    nodes += 1;
    if (depth > MAX_DEPTH || nodes > MAX_NODES || texts.length >= MAX_RECIPE_STEPS) return;
    if (typeof value === 'string') {
      texts.push(...pageLines(value).slice(0, MAX_RECIPE_STEPS - texts.length));
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (nodes > MAX_NODES || texts.length >= MAX_RECIPE_STEPS) return;
        visit(item, depth + 1);
      }
    } else if (isObject(value)) {
      if (value['itemListElement'] !== undefined) {
        visit(value['itemListElement'], depth + 1);
        return;
      }
      const text = pageText(value['text'] ?? value['name'], MAX_RECIPE_STEP_LENGTH * 2);
      if (text !== '') texts.push(text);
    }
  };
  visit(root, 0);
  return texts;
}

/** The steps, each with the duration it gives, at most the notebook's. */
function stepsOf(value: unknown): RecipeContent['steps'] {
  return stepTexts(value).map((line) => {
    const text = cut(line, MAX_RECIPE_STEP_LENGTH);
    return { text, durationSeconds: stepDuration(text) };
  });
}

/** The address of the first photo (a text, an object with its `url`, an array), http or https. */
function imageOf(value: unknown, pageUrl: string): string | null {
  const image = first(value);
  const raw = isObject(image) ? image['url'] : image;
  if (typeof raw !== 'string') return null;
  const url = URL.parse(raw.trim(), pageUrl);
  if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null;
  url.hash = '';
  return url.href.length > MAX_RECIPE_URL_LENGTH ? null : url.href;
}

/** The recipe of a `Recipe` object, `null` when the notebook could not keep it as it is. */
function recipeOf(node: Record<string, unknown>, pageUrl: string): PageRecipe | null {
  const content = recipeContentSchema.safeParse({
    title: pageText(node['name'], MAX_RECIPE_TITLE_LENGTH),
    servings: servingsOf(node['recipeYield']),
    prepMinutes: minutesOf(node['prepTime']),
    cookMinutes: minutesOf(node['cookTime']),
    category: categoryOf(node['recipeCategory']),
    ingredients: ingredientsOf(node['recipeIngredient'] ?? node['ingredients']),
    steps: stepsOf(node['recipeInstructions']),
  });
  if (!content.success) return null;
  return { content: content.data, imageUrl: imageOf(node['image'], pageUrl) };
}

/**
 * The recipe a page publishes in its structured data, looked for before anything else of the page:
 * a `<script type="application/ld+json">` holding an object of type `Recipe`, directly, in an
 * array or in a `@graph`. A block that does not parse is passed over. Its texts are cleaned (tags
 * out, entities decoded, control and invisible characters out) and cut to the notebook's sizes:
 * a page's, they are information, never instructions. `null` when no block holds a recipe the
 * notebook could keep: a title, one ingredient and one step at least.
 */
export function recipeFromHtml(html: string, pageUrl: string): PageRecipe | null {
  for (const block of jsonLdBlocks(html)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(block);
    } catch {
      continue;
    }
    const node = findRecipe(parsed);
    if (node === undefined) continue;
    const recipe = recipeOf(node, pageUrl);
    if (recipe !== null) return recipe;
  }
  return null;
}

/** What a page is asked as, for its recipe: HTML only, the structured data being in its head. */
const RECIPE_ACCEPT = 'text/html';

/** What a photo is asked as: the types the notebook keeps. */
const PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp';

/**
 * The reader of the recipes of pages and of their photos, under every rule of the page reader
 * (`guardedRead`): public addresses only, redirects checked, `PAGE_TIMEOUT_MS`, a bounded body.
 * `network` replaces the resolver and the socket, for the tests only.
 */
export function createRecipeReader(options: GuardedReadOptions = {}): RecipeReader {
  return {
    async readRecipe(input, signal) {
      const result = await guardedRead(options, signal, async (reading) => {
        const { url, response } = await fetchFollowing(input, reading, RECIPE_ACCEPT);
        const contentType = response.headers.get('content-type') ?? '';
        if (!response.ok || mediaType(contentType) !== 'text/html') {
          await response.body?.cancel();
          throw new PageFailureError(response.ok ? 'unsupported-type' : 'http-error');
        }
        const html = decodeBody(await readBody(response), contentType);
        // On a copy: the anchor of a location is no part of the source.
        const read = new URL(url);
        read.hash = '';
        return { url: read.href, site: read.hostname, recipe: recipeFromHtml(html, read.href) };
      });
      return result.ok ? { ok: true, page: result.value } : result;
    },
    async readPhoto(input, signal) {
      const result = await guardedRead(options, signal, async (reading) => {
        const { response } = await fetchFollowing(input, reading, PHOTO_ACCEPT);
        if (!response.ok) {
          await response.body?.cancel();
          throw new PageFailureError('http-error');
        }
        if (Number(response.headers.get('content-length')) > MAX_RECIPE_PHOTO_BYTES) {
          await response.body?.cancel();
          throw new PageFailureError('too-large');
        }
        return Buffer.from(await readBody(response, MAX_RECIPE_PHOTO_BYTES));
      });
      return result.ok ? { ok: true, data: result.value } : result;
    },
  };
}
