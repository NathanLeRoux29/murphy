import {
  cleanLine,
  MAX_RECIPE_INGREDIENTS,
  MAX_RECIPE_MINUTES,
  MAX_RECIPE_QUANTITY,
  MAX_RECIPE_SERVINGS,
  MAX_RECIPE_SITE_LENGTH,
  MAX_RECIPE_STEPS,
  MAX_RECIPE_URL_LENGTH,
  MAX_RECIPES,
  MIN_RECIPE_SERVINGS,
  RECIPE_CATEGORY_LABELS,
  recipeCategorySchema,
  recipeContentSchema,
  recipeCopyTitle,
  recipeDuplicateSchema,
  recipeSearchKey,
  recipeSourceSchema,
  recipeWarningSchema,
  stepDuration,
  type RecipeContent,
  type RecipeDuplicate,
  type RecipeSource,
} from '@murphy/shared';
import { z } from 'zod';

import type { Db } from '../db/client.js';
import { RecipeError } from '../db/recipes.js';
import {
  checkRecipePhoto,
  RecipePhotoFileError,
  type RecipePhotoLog,
  type RecipePhotos,
} from '../recipes/photos.js';
import type { RecipeReader } from '../web/recipe.js';
import { readableSite, sameSite } from '../web/site.js';
import { absentIfBlank } from './blankArgument.js';
import { serverTimeZone } from './date.js';
import { ProposalRefusal, ProposalUnavailable } from './proposeAction.js';
import {
  canonicalUrl,
  isAllowed,
  noStoredSources,
  ownerWrote,
  type StoredSourceUrls,
} from './readPage.js';
import type { ToolContext, ToolDefinition, ToolResult } from './registry.js';
import { ingredientLine } from './recipes.js';
import { webAddress } from './searxng.js';

/** The tool's name, as the model calls it. */
export const RECIPES_SAVE_TOOL_NAME = 'recipes_save';

// For the model, which tells the owner: fixed, without any text of the recipe nor of the page.
export const RECIPE_SAVE_ARGUMENTS =
  'Not proposed: give either url alone (a page whose recipe the server reads), or recipe with ' +
  'its origin: murphy (yours), photo (read on a photo of the conversation) or page (put in shape ' +
  'from the text of a page, with sourceUrl, its address). Nothing was done.';
export const RECIPE_ADDRESS_NOT_ALLOWED =
  'Not proposed: recipes_save only opens or cites an address web_search gave in this reply, a ' +
  'source of an earlier reply of this conversation, or an address the owner wrote in this ' +
  'conversation. Never a link found in a page or made up.';
export const RECIPE_ADDRESS_TOO_LONG =
  `Not proposed: the address is too long for the notebook (${String(MAX_RECIPE_URL_LENGTH)} ` +
  'characters at most). Tell the owner; offer to put the recipe in shape from its text.';
export const RECIPE_PAGE_UNREADABLE =
  'Not proposed: the page could not be read. Tell the owner, and offer to put the recipe in ' +
  'shape from its text or from a screenshot they send.';
export const RECIPE_NOT_IN_PAGE =
  'Not proposed: the page publishes no structured recipe. Read it with read_page; if it holds a ' +
  'recipe, call recipes_save again with the recipe put in shape, origin page and sourceUrl the ' +
  'address of the page. If it holds none, tell the owner nothing was kept.';
export const RECIPES_FULL =
  `Not proposed: the notebook holds ${String(MAX_RECIPES)} recipes, all it may. Tell the owner ` +
  'they may delete one first.';
const INVALID_RECIPE: Readonly<Record<string, string>> = {
  title: 'Not proposed: the title of the recipe is empty or too long.',
  servings: `Not proposed: the servings are ${String(MIN_RECIPE_SERVINGS)} to ${String(MAX_RECIPE_SERVINGS)}.`,
  ingredients:
    'Not proposed: an ingredient needs a name, a positive quantity or null, short unit and detail.',
  steps: 'Not proposed: a step is a text of 1 to 1000 characters.',
};
const INVALID_OTHER = 'Not proposed: the notebook would not take that recipe.';
const NO_ACTION = 'Not carried out: no action to carry out.';
const RECIPE_SAVE_CHANGED =
  'Not kept: the notebook changed since the card (a recipe of the same address or title came or ' +
  'went). The owner reviews the card.';

// For the owner, when a modification or a review brings the refusal: French.
const ARGUMENTS_FOR_OWNER = "Cette carte ne dit pas d'où vient la recette.";
const ADDRESS_FOR_OWNER = "Murphy ne peut pas ouvrir cette adresse : envoie-la-lui d'abord.";
const TOO_LONG_FOR_OWNER = 'Cette adresse est trop longue pour le carnet.';
const UNREADABLE_FOR_OWNER = "La page n'a pas pu être lue. Réessaie dans un instant.";
const NOT_IN_PAGE_FOR_OWNER = 'Cette page ne contient pas de recette rangée.';
export const FULL_FOR_OWNER = `Le carnet est plein (${String(MAX_RECIPES)} recettes) : supprime d'abord une recette.`;
const INVALID_FOR_OWNER = 'Cette recette ne peut pas entrer dans le carnet.';

/** The key the server arguments live under: the model never sends it. */
const SERVER_ARGS_KEY = 'target';

/** The servings of a recipe of Murphy that gives none. */
const DEFAULT_SERVINGS = 4;

/** How many ingredients the detail of the card names before « … ». */
const INGREDIENTS_SHOWN = 4;

/**
 * The recipe the confirmation keeps, frozen at the proposal: its content, its source, the address
 * of the photo of the site to download then (`null` without one), the warning of the card, the
 * recipe of the notebook it repeats, if any, and the ids of every recipe of the same address or of
 * the same title, its copy's included: a recipe of them that came or went since the card, the one a
 * lost write kept among them, stops the confirmation. Never the model's: the server fills it.
 */
const targetSchema = z.object({
  recipe: recipeContentSchema,
  source: recipeSourceSchema,
  imageUrl: z
    .url({ protocol: /^https?$/ })
    .max(MAX_RECIPE_URL_LENGTH)
    .nullable(),
  warning: recipeWarningSchema.nullable(),
  duplicate: recipeDuplicateSchema.nullable(),
  twins: z.array(z.uuid()).max(MAX_RECIPES),
});

const optionalText = z.preprocess(absentIfBlank, z.string().nullish());
const minutesSchema = z.int().min(0).max(MAX_RECIPE_MINUTES).nullish();

/** An ingredient as the model writes it: an illegible quantity is `null`, with `detail: "?"`. */
const ingredientDraftSchema = z.object({
  quantity: z.number().positive().max(MAX_RECIPE_QUANTITY).nullish(),
  unit: optionalText,
  name: z.string(),
  detail: optionalText,
});

/** A recipe as the model writes it: its steps as texts, whose durations the server reads. */
export const recipeDraftSchema = z.object({
  title: z.string(),
  servings: z.int().min(MIN_RECIPE_SERVINGS).max(MAX_RECIPE_SERVINGS).nullish(),
  prepMinutes: minutesSchema,
  cookMinutes: minutesSchema,
  category: z.preprocess(absentIfBlank, recipeCategorySchema.nullish()),
  ingredients: z.array(ingredientDraftSchema).min(1).max(MAX_RECIPE_INGREDIENTS),
  steps: z.array(z.string()).min(1).max(MAX_RECIPE_STEPS),
});

/**
 * One flat object: either `url`, or `recipe` with its `origin` (and `sourceUrl` for a page),
 * checked when the server collects its own arguments — a refinement here would stop the registry
 * from taking `target` out of the model's schema.
 */
const saveParameters = z.object({
  target: targetSchema.optional(),
  url: optionalText.describe(
    'The address of a page holding a recipe, as the owner wrote it or web_search gave it: the ' +
      'server reads the recipe the page publishes.',
  ),
  recipe: recipeDraftSchema
    .nullish()
    .describe(
      'A whole recipe you put in shape: title, servings, prepMinutes, cookMinutes (null when ' +
        'unknown), category, ingredients (an illegible quantity null, with detail "?") and steps.',
    ),
  origin: z
    .preprocess(absentIfBlank, z.enum(['murphy', 'photo', 'page']).nullish())
    .describe(
      'With recipe: murphy (yours), photo (read on a photo of the conversation), page (put in ' +
        'shape from the text of a page read with read_page).',
    ),
  sourceUrl: optionalText.describe('With origin page: the address of the page.'),
});

type SaveArgs = z.output<typeof saveParameters>;
type ModelArgs = Omit<SaveArgs, 'target'>;
type Target = z.output<typeof targetSchema>;

/** The parameters of the save: the photos of the notebook, the reader of pages. */
export interface RecipeSaveServices {
  reader: RecipeReader;
  photos: Pick<RecipePhotos, 'save'>;
  /** None by default; production gives `storedSourceUrls` (db/storedSources.ts), as `read_page`. */
  storedSourceUrls?: StoredSourceUrls | undefined;
  /** Where a photo of a site the disk would not keep is told; none by default. */
  log?: Pick<RecipePhotoLog, 'warn'> | undefined;
}

/**
 * The address as duplicates compare it: the host without `www.`, the path without its last slash,
 * the query without the trackers (`utm_…`); the scheme and the anchor aside.
 */
function recipeUrlKey(url: string): string | undefined {
  const parsed = URL.parse(url);
  if (parsed === null) return undefined;
  for (const key of [...parsed.searchParams.keys()]) {
    if (key.toLowerCase().startsWith('utm_')) parsed.searchParams.delete(key);
  }
  const host = parsed.hostname.replace(/^www\./u, '');
  return `${host}${parsed.pathname.replace(/\/+$/u, '')}${parsed.search}`;
}

/**
 * The recipe of the notebook the one to keep repeats: the same address first, else the same title
 * without case nor accents; the oldest of each.
 */
function duplicateOf(db: Db, content: RecipeContent, source: RecipeSource): RecipeDuplicate | null {
  const origins = db.recipes.origins();
  const urlKey = source.kind === 'link' ? recipeUrlKey(source.url) : undefined;
  const titleKey = recipeSearchKey(content.title);
  const sameUrl =
    urlKey === undefined
      ? undefined
      : origins.find(({ url }) => url !== null && recipeUrlKey(url) === urlKey);
  const found = sameUrl ?? origins.find(({ title }) => recipeSearchKey(title) === titleKey);
  if (found === undefined) return null;
  return {
    id: found.id,
    title: found.title,
    createdAt: found.createdAt,
    reason: found === sameUrl ? 'url' : 'title',
    copyTitle: recipeCopyTitle(
      content.title,
      origins.map(({ title }) => title),
    ),
  };
}

/**
 * The ids of the recipes of the notebook of the same address or of the same title as the recipe or
 * as its copy (`copyTitle`, the one the card froze, `null` without a duplicate), sorted: what the
 * card stands on.
 */
function twinsOf(
  db: Db,
  content: RecipeContent,
  source: RecipeSource,
  copyTitle: string | null,
): string[] {
  const urlKey = source.kind === 'link' ? recipeUrlKey(source.url) : undefined;
  const titleKeys = [content.title, copyTitle ?? content.title].map(recipeSearchKey);
  return db.recipes
    .origins()
    .filter(
      ({ url, title }) =>
        (urlKey !== undefined && url !== null && recipeUrlKey(url) === urlKey) ||
        titleKeys.includes(recipeSearchKey(title)),
    )
    .map(({ id }) => id)
    .sort();
}

/** The French message of a recipe the shared schemas refuse, for the model. */
function invalidRecipe(error: z.ZodError): ProposalRefusal {
  const [issue] = error.issues;
  return new ProposalRefusal(
    INVALID_RECIPE[String(issue?.path[0])] ?? INVALID_OTHER,
    INVALID_FOR_OWNER,
  );
}

/**
 * The content of a recipe the model wrote, its steps timed, what it left out filled; refused
 * (`ProposalRefusal`) when the notebook would not take it. `meals_plan` puts its new recipes in
 * shape with it too.
 */
export function draftContent(draft: z.output<typeof recipeDraftSchema>): RecipeContent {
  const parsed = recipeContentSchema.safeParse({
    title: draft.title,
    servings: draft.servings ?? DEFAULT_SERVINGS,
    prepMinutes: draft.prepMinutes ?? null,
    cookMinutes: draft.cookMinutes ?? null,
    category: draft.category ?? 'other',
    ingredients: draft.ingredients.map(({ quantity, unit, name, detail }) => ({
      quantity: quantity ?? null,
      unit: unit ?? null,
      name,
      detail: detail ?? null,
    })),
    steps: draft.steps.map((text) => ({ text, durationSeconds: stepDuration(cleanLine(text)) })),
  });
  if (!parsed.success) throw invalidRecipe(parsed.error);
  return parsed.data;
}

/**
 * The address of a page the model gives, if `recipes_save` may open or cite it: none given is none
 * it may.
 */
function allowedAddress(
  input: string | null | undefined,
  context: ToolContext,
  storedSourceUrls: StoredSourceUrls,
): string {
  const trimmed = input?.trim() ?? '';
  const url = webAddress(trimmed) === null ? undefined : canonicalUrl(trimmed);
  checkLength(url ?? trimmed);
  if (url === undefined || !isAllowed(url, context, storedSourceUrls)) {
    throw new ProposalRefusal(RECIPE_ADDRESS_NOT_ALLOWED, ADDRESS_FOR_OWNER);
  }
  return url;
}

/** Refuses an address longer than the notebook keeps (`MAX_RECIPE_URL_LENGTH`), clearly. */
function checkLength(url: string): void {
  if (url.length > MAX_RECIPE_URL_LENGTH) {
    throw new ProposalRefusal(RECIPE_ADDRESS_TOO_LONG, TOO_LONG_FOR_OWNER);
  }
}

/** The source of a page: its address, and its site as the owner reads it. */
function linkSource(url: string): RecipeSource {
  const site = Array.from(readableSite(url)).slice(0, MAX_RECIPE_SITE_LENGTH).join('');
  return { kind: 'link', url, site };
}

/** The recipe a page publishes, read through the reader under the rules of `read_page`. */
async function pageTarget(
  url: string,
  context: ToolContext,
  reader: RecipeReader,
): Promise<Omit<Target, 'duplicate' | 'twins'>> {
  const result = await reader
    .readRecipe(url, context.signal)
    .catch(() => ({ ok: false as const, failure: 'unreachable' as const }));
  if (!result.ok) throw new ProposalUnavailable(RECIPE_PAGE_UNREADABLE, UNREADABLE_FOR_OWNER);
  const { page } = result;
  // After redirects to another site, only an address the owner wrote, as `read_page` reads it.
  if (!sameSite(url, page.site) && !ownerWrote(url, context)) {
    throw new ProposalUnavailable(RECIPE_PAGE_UNREADABLE, UNREADABLE_FOR_OWNER);
  }
  if (page.recipe === null) throw new ProposalRefusal(RECIPE_NOT_IN_PAGE, NOT_IN_PAGE_FOR_OWNER);
  checkLength(page.url);
  return {
    recipe: page.recipe.content,
    source: linkSource(page.url),
    imageUrl: page.recipe.imageUrl,
    warning: null,
  };
}

/** What the server freezes for the card: the recipe, read from the page or the model's. */
async function collectTarget(
  args: ModelArgs,
  context: ToolContext,
  services: RecipeSaveServices,
): Promise<Target> {
  const storedSourceUrls = services.storedSourceUrls ?? noStoredSources;
  const { url, recipe: draft, origin, sourceUrl } = args;
  const fromPage = url != null && draft == null && origin == null;
  const fromDraft =
    url == null && draft != null && origin != null && (origin === 'page') === (sourceUrl != null);
  if (!fromPage && !fromDraft)
    throw new ProposalRefusal(RECIPE_SAVE_ARGUMENTS, ARGUMENTS_FOR_OWNER);
  if (context.db.recipes.count() >= MAX_RECIPES) {
    throw new ProposalRefusal(RECIPES_FULL, FULL_FOR_OWNER);
  }
  let target: Omit<Target, 'duplicate' | 'twins'>;
  if (fromDraft) {
    const recipe = draftContent(draft);
    const source: RecipeSource =
      origin === 'page'
        ? linkSource(allowedAddress(sourceUrl, context, storedSourceUrls))
        : { kind: origin === 'photo' ? 'photo' : 'murphy' };
    const warning = origin === 'murphy' ? null : origin === 'photo' ? 'photo' : 'page';
    target = { recipe, source, imageUrl: null, warning };
  } else {
    target = await pageTarget(
      allowedAddress(url, context, storedSourceUrls),
      context,
      services.reader,
    );
  }
  const duplicate = duplicateOf(context.db, target.recipe, target.source);
  return {
    ...target,
    duplicate,
    twins: twinsOf(context.db, target.recipe, target.source, duplicate?.copyTitle ?? null),
  };
}

/** The time of a recipe as the card says it: « 35 min », « 1 h 20 »; none without any. */
function timeOf({ prepMinutes, cookMinutes }: RecipeContent): string | undefined {
  if (prepMinutes === null && cookMinutes === null) return undefined;
  const total = (prepMinutes ?? 0) + (cookMinutes ?? 0);
  if (total < 60) return `${String(total)} min`;
  const minutes = total % 60;
  return `${String(Math.floor(total / 60))} h${minutes === 0 ? '' : ` ${String(minutes).padStart(2, '0')}`}`;
}

/** A date of the notebook as the card says it: « 12 déc. ». */
function dayOf(iso: string): string {
  return new Intl.DateTimeFormat('fr-FR', {
    day: 'numeric',
    month: 'short',
    timeZone: serverTimeZone(),
  }).format(new Date(iso));
}

/** What the owner reads of the recipe, without an app that knows the card (`recipe`). */
function detailOf({ recipe, source, warning, duplicate }: Target): string {
  const parts = [
    `« ${recipe.title} »`,
    timeOf(recipe),
    recipe.servings === 1 ? '1 part' : `${String(recipe.servings)} parts`,
    RECIPE_CATEGORY_LABELS[recipe.category],
    source.kind === 'link' ? source.site : undefined,
  ].filter((part) => part !== undefined);
  const shown = recipe.ingredients.slice(0, INGREDIENTS_SHOWN).map(ingredientLine).join(', ');
  const more = recipe.ingredients.length > INGREDIENTS_SHOWN ? '…' : '';
  const steps = recipe.steps.length === 1 ? '1 étape' : `${String(recipe.steps.length)} étapes`;
  const lines = [parts.join(' · '), `Ingrédients : ${shown}${more} · ${steps}`];
  if (warning === 'photo') lines.push('Lue sur une photo : vérifie les quantités.');
  if (warning === 'page') {
    lines.push('Mise en forme par Murphy à partir du texte de la page : vérifie-la.');
  }
  if (duplicate !== null) {
    const why = duplicate.reason === 'url' ? 'même adresse' : 'même titre';
    lines.push(
      `Déjà dans le carnet : « ${duplicate.title} », gardé le ${dayOf(duplicate.createdAt)} (${why}). ` +
        `Garder une copie l'enregistre sous « ${duplicate.copyTitle} ».`,
    );
  }
  return lines.join('\n');
}

/**
 * Downloads the photo of the site and keeps it; a failure keeps the recipe without photo. A site
 * that gives none is no news; a file the server could not write (disk full, rights) is told to the
 * log, by the code of the system error only: never a path nor an address.
 */
async function keepSitePhoto(
  recipeId: string,
  imageUrl: string,
  context: ToolContext,
  services: RecipeSaveServices,
): Promise<void> {
  try {
    const downloaded = await services.reader.readPhoto(imageUrl, context.signal);
    if (!downloaded.ok) return;
    const checked = checkRecipePhoto(downloaded.data);
    if (!checked.ok) return;
    await services.photos.save(recipeId, checked.data, checked.type);
  } catch (error) {
    // The recipe stays, without photo: the owner may add their own.
    if (error instanceof RecipePhotoFileError) {
      services.log?.warn({ code: error.code }, 'site photo not kept');
    }
  }
}

/**
 * The tool that proposes to keep a recipe in the notebook (« Garder dans le carnet ? »). A `write`
 * tool: the call of the model only proposes it, the recipe frozen on the card — read from the
 * structured data of a page (`url`), or written by the model (`recipe`, of Murphy, read on a photo,
 * or put in shape from the text of a page). A recipe of the same address or title already in the
 * notebook turns the card into « Déjà dans le carnet », whose confirmation keeps a copy. Confirmed,
 * the recipe is kept, then the photo of the site downloaded, if there is one.
 */
export function createRecipesSaveTool(
  services: RecipeSaveServices,
): ToolDefinition<typeof saveParameters> {
  return {
    name: RECIPES_SAVE_TOOL_NAME,
    description:
      'Propose to keep a recipe in the notebook: the owner reads it on a card, and keeps it. ' +
      'Either url, the address of a page the owner wrote or web_search gave (the server reads the ' +
      'recipe the page publishes, with its photo); or recipe with origin: murphy for a recipe you ' +
      'propose, photo for one read on a photo of the conversation, page for one you put in shape ' +
      'from the text of a page read with read_page, with sourceUrl. Search the notebook with ' +
      'recipes first; a recipe of the same address or title already there shows as « Déjà dans ' +
      'le carnet ». Never say it is kept: the owner confirms the card first.',
    parameters: saveParameters,
    kind: 'write',
    labels: [],
    serverArgs: {
      key: SERVER_ARGS_KEY,
      collect: async (context, modelArgs) =>
        collectTarget(modelArgs as ModelArgs, context, services),
    },
    proposal: (rawArgs) => {
      const target = (rawArgs as SaveArgs).target;
      if (target === undefined) throw new Error(`No server arguments: ${RECIPES_SAVE_TOOL_NAME}`);
      return {
        title: target.duplicate === null ? 'Garder dans le carnet ?' : 'Déjà dans le carnet',
        detail: detailOf(target),
        recipe: {
          kind: 'save',
          recipe: { ...target.recipe, source: target.source },
          sitePhoto: target.imageUrl !== null,
          warning: target.warning,
          duplicate: target.duplicate,
        },
      };
    },
    proposedNote: (_proposal, rawArgs) => {
      const duplicate = (rawArgs as SaveArgs).target?.duplicate ?? null;
      return duplicate === null
        ? {}
        : { untrustedAlreadyInNotebook: { title: duplicate.title, sameBy: duplicate.reason } };
    },
    execute: async (args, context): Promise<ToolResult> => {
      const target = args.target;
      if (context.actionId === undefined || target === undefined) {
        return { ok: false, error: NO_ACTION };
      }
      const { db } = context;
      if (db.recipes.count() >= MAX_RECIPES) return { ok: false, error: RECIPES_FULL };
      // The recipes of the same address or title the card stood on must still be all there is:
      // the owner confirmed « Garder » or « Garder une copie » on them, and a write of an earlier
      // attempt whose answer got lost is among them now.
      const now = twinsOf(db, target.recipe, target.source, target.duplicate?.copyTitle ?? null);
      if (now.join() !== target.twins.join()) {
        return { ok: false, error: RECIPE_SAVE_CHANGED, failure: 'changed' };
      }
      const title = target.duplicate === null ? target.recipe.title : target.duplicate.copyTitle;
      let created;
      try {
        created = db.recipes.create({ ...target.recipe, title }, target.source);
      } catch (error) {
        if (error instanceof RecipeError && error.reason === 'recipes_full') {
          return { ok: false, error: RECIPES_FULL };
        }
        throw error;
      }
      if (target.imageUrl !== null) {
        await keepSitePhoto(created.id, target.imageUrl, context, services);
      }
      return { ok: true, value: { label: 'Gardée dans le carnet', recipeId: created.id } };
    },
  };
}
