import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MAX_RECIPE_STEP_LENGTH,
  MAX_RECIPE_URL_LENGTH,
  MAX_RECIPES,
  recipeActionCardSchema,
  type Action,
  type RecipeContent,
} from '@murphy/shared';
import { asSchema } from 'ai';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fakeRecipeReader, type FakeRecipeReader } from '../../test/fakeRecipeReader.js';
import { migrationsFolder } from '../../test/helpers.js';
import { plainJpeg } from '../../test/jpeg.js';
import { toolContext } from '../../test/toolContext.js';
import { createDb, type Db } from '../db/client.js';
import {
  createRecipePhotoFiles,
  createRecipePhotos,
  RecipePhotoFileError,
  type RecipePhotos,
} from '../recipes/photos.js';
import type { PageRecipe } from '../web/recipe.js';
import { ACTION_PROPOSED } from './proposeAction.js';
import {
  createRecipesSaveTool,
  RECIPE_ADDRESS_NOT_ALLOWED,
  RECIPE_ADDRESS_TOO_LONG,
  RECIPE_NOT_IN_PAGE,
  RECIPE_PAGE_UNREADABLE,
  RECIPES_SAVE_TOOL_NAME,
  RECIPE_SAVE_ARGUMENTS,
  RECIPES_FULL,
} from './recipesSave.js';
import { ReplySources } from './sources.js';
import {
  createToolRegistry,
  toSdkTools,
  type ToolContext,
  type ToolDefinition,
} from './registry.js';

const NO_OPTIONS = {} as never;
const ACTION_ID = '6f1c2b8e-4d3a-4f5b-9c7e-1a2b3c4d5e6f';
const PAGE = 'https://www.exemple-recettes.fr/gratin-dauphinois';
const PHOTO = 'https://cdn.exemple-recettes.fr/gratin.jpg';
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('reste'),
]);

const GRATIN: RecipeContent = {
  title: 'Gratin dauphinois',
  servings: 6,
  prepMinutes: 20,
  cookMinutes: 60,
  category: 'main',
  ingredients: [
    { quantity: 1.2, unit: 'kg', name: 'pommes de terre', detail: null },
    { quantity: 50, unit: 'cl', name: 'crème', detail: null },
    { quantity: 25, unit: 'cl', name: 'lait', detail: null },
    { quantity: 1, unit: 'gousse', name: 'ail', detail: null },
    { quantity: null, unit: null, name: 'sel, poivre', detail: null },
  ],
  steps: [
    { text: 'Éplucher les pommes de terre.', durationSeconds: null },
    { text: 'Cuire 1 h.', durationSeconds: 3600 },
  ],
};

/** A recipe as the model writes it: its steps as texts, the server reads their durations. */
const DRAFT = {
  title: 'Poulet sauté au citron',
  servings: 2,
  prepMinutes: 10,
  cookMinutes: 10,
  category: 'main',
  ingredients: [
    { quantity: 300, unit: 'g', name: 'poulet' },
    { quantity: null, unit: null, name: 'miel', detail: '?' },
  ],
  steps: ['Couper le poulet.', 'Faire sauter 8 min.'],
};

describe('recipes_save', () => {
  let db: Db;
  let conversationId: string;
  let messageId: string;
  let proposed: Action[];
  let recipes: FakeRecipeReader;
  let pageRecipe: PageRecipe | null;
  let photos: RecipePhotos;
  let tool: ToolDefinition;
  let photoDir: string;
  let sources: ReplySources;

  beforeEach(async () => {
    let clock = Date.UTC(2026, 11, 29, 9, 30);
    db = createDb(':memory:', { migrationsFolder, now: () => (clock += 1_000) });
    conversationId = db.conversations.create().id;
    db.messages.append({
      conversationId,
      role: 'user',
      content: `garde cette recette ${PAGE}`,
      status: 'complete',
    });
    messageId = db.messages.append({
      conversationId,
      role: 'assistant',
      content: '',
      status: 'interrupted',
    }).id;
    proposed = [];
    sources = new ReplySources();
    pageRecipe = { content: GRATIN, imageUrl: PHOTO };
    recipes = fakeRecipeReader({
      recipe: (url) => ({
        ok: true,
        page: { url, site: new URL(url).hostname, recipe: pageRecipe },
      }),
      photo: () => ({ ok: true, data: PNG }),
    });
    photoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-recipes-'));
    const files = createRecipePhotoFiles(path.join(photoDir, 'recipes'));
    await files.prepare();
    photos = createRecipePhotos({
      db,
      files,
      log: { warn: () => undefined, info: () => undefined },
    });
    tool = createRecipesSaveTool({ reader: recipes.reader, photos });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(photoDir, { recursive: true, force: true });
  });

  function replyContext(): ToolContext {
    return toolContext({
      db,
      conversationId,
      sources,
      actions: {
        messageId,
        proposed: (action) => proposed.push(action),
        client: {},
        previousTools: [],
        toolsUsed: () => [],
      },
    });
  }

  /** The model calls the tool, in the reply `messageId`. */
  function call(input: unknown): Promise<{ ok: boolean; value?: unknown; error?: string }> {
    const sdk = toSdkTools([tool], replyContext());
    return Promise.resolve(sdk[RECIPES_SAVE_TOOL_NAME]?.execute?.(input, NO_OPTIONS)) as Promise<{
      ok: boolean;
      value?: unknown;
      error?: string;
    }>;
  }

  function action(): Action | undefined {
    return db.actions.byMessage(conversationId).get(messageId)?.at(-1);
  }

  /** The saved arguments of the action, the server's with them, as a confirmation reads them. */
  function savedArgs(): unknown {
    const id = action()?.id ?? '';
    return db.actions.get(id)?.args;
  }

  function run(args: unknown, overrides: Partial<ToolContext> = {}) {
    return tool.execute(
      tool.parameters.parse(args),
      toolContext({ db, conversationId, actionId: ACTION_ID, ...overrides }),
    );
  }

  function newReply(): void {
    messageId = db.messages.append({
      conversationId,
      role: 'assistant',
      content: '',
      status: 'interrupted',
    }).id;
  }

  it('is a write tool without bubble, which the registry accepts', () => {
    expect(tool.name).toBe(RECIPES_SAVE_TOOL_NAME);
    expect(RECIPES_SAVE_TOOL_NAME).toBe('recipes_save');
    expect(tool.kind).toBe('write');
    expect(tool.labels).toEqual([]);
    expect(createToolRegistry([tool]).all()).toEqual([tool]);
  });

  it('never lets the model give what the server froze', async () => {
    const schema = (await asSchema(
      toSdkTools([tool], toolContext())[RECIPES_SAVE_TOOL_NAME]?.inputSchema,
    ).jsonSchema) as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties).sort()).toEqual(['origin', 'recipe', 'sourceUrl', 'url']);
  });

  describe('from a link', () => {
    it('proposes the recipe the page publishes, frozen, its photo still on the site', async () => {
      expect(await call({ url: PAGE })).toEqual({ ok: true, value: ACTION_PROPOSED });
      expect(recipes.urls).toEqual([PAGE]);
      expect(recipes.photoUrls).toEqual([]);
      const proposal = action()?.proposal;
      expect(proposal?.title).toBe('Garder dans le carnet ?');
      expect(proposal?.detail).toContain('Gratin dauphinois');
      expect(proposal?.detail).toContain('exemple-recettes.fr');
      expect(proposal?.recipe).toEqual({
        kind: 'save',
        recipe: {
          ...GRATIN,
          source: { kind: 'link', url: PAGE, site: 'exemple-recettes.fr' },
        },
        sitePhoto: true,
        warning: null,
        duplicate: null,
      });
      expect(recipeActionCardSchema.parse(proposal?.recipe)).toEqual(proposal?.recipe);
      expect(proposed).toHaveLength(1);
    });

    it('only opens an address the owner wrote, a search gave, or a stored source', async () => {
      expect(await call({ url: 'https://ailleurs.fr/recette' })).toEqual({
        ok: false,
        error: RECIPE_ADDRESS_NOT_ALLOWED,
      });
      expect(recipes.urls).toEqual([]);
      expect(action()).toBeUndefined();
    });

    it('tells the model a page holds no recipe it reads: read_page, then the recipe put in shape', async () => {
      pageRecipe = null;
      expect(await call({ url: PAGE })).toEqual({ ok: false, error: RECIPE_NOT_IN_PAGE });
      expect(RECIPE_NOT_IN_PAGE).toContain('read_page');
      expect(RECIPE_NOT_IN_PAGE).toContain('origin page');
      expect(action()).toBeUndefined();
    });

    it('tells the model a page it could not read', async () => {
      tool = createRecipesSaveTool({
        reader: fakeRecipeReader({ recipe: () => ({ ok: false, failure: 'timeout' }) }).reader,
        photos,
      });
      expect(await call({ url: PAGE })).toEqual({ ok: false, error: RECIPE_PAGE_UNREADABLE });
    });

    it('keeps the source of the page the redirects led to, when the owner wrote the address', async () => {
      tool = createRecipesSaveTool({
        reader: fakeRecipeReader({
          recipe: () => ({
            ok: true,
            page: {
              url: 'https://recettes.example/gratin',
              site: 'recettes.example',
              recipe: pageRecipe,
            },
          }),
        }).reader,
        photos,
      });
      await call({ url: PAGE });
      expect(action()?.proposal.recipe).toMatchObject({
        recipe: {
          source: {
            kind: 'link',
            url: 'https://recettes.example/gratin',
            site: 'recettes.example',
          },
        },
      });
    });
  });

  describe('from a recipe Murphy writes', () => {
    it('proposes a recipe of Murphy: its steps timed, an illegible quantity kept with « ? »', async () => {
      expect(await call({ recipe: DRAFT, origin: 'murphy' })).toEqual({
        ok: true,
        value: ACTION_PROPOSED,
      });
      expect(action()?.proposal.recipe).toEqual({
        kind: 'save',
        recipe: {
          title: 'Poulet sauté au citron',
          servings: 2,
          prepMinutes: 10,
          cookMinutes: 10,
          category: 'main',
          ingredients: [
            { quantity: 300, unit: 'g', name: 'poulet', detail: null },
            { quantity: null, unit: null, name: 'miel', detail: '?' },
          ],
          steps: [
            { text: 'Couper le poulet.', durationSeconds: null },
            { text: 'Faire sauter 8 min.', durationSeconds: 480 },
          ],
          source: { kind: 'murphy' },
        },
        sitePhoto: false,
        warning: null,
        duplicate: null,
      });
      expect(recipes.urls).toEqual([]);
    });

    it('fills what a recipe of Murphy leaves out: 4 servings, no times, the kind other', async () => {
      await call({
        recipe: { title: 'Soupe', ingredients: [{ name: 'eau' }], steps: ['Chauffer.'] },
        origin: 'murphy',
      });
      expect(action()?.proposal.recipe).toMatchObject({
        recipe: { servings: 4, prepMinutes: null, cookMinutes: null, category: 'other' },
      });
    });

    it('warns of a recipe read on a photo', async () => {
      await call({ recipe: DRAFT, origin: 'photo' });
      const proposal = action()?.proposal;
      expect(proposal?.recipe).toMatchObject({
        warning: 'photo',
        recipe: { source: { kind: 'photo' } },
      });
      expect(proposal?.detail).toContain('Lue sur une photo : vérifie les quantités');
    });

    it('warns of a recipe put in shape from the text of a page, its address kept, never its photo', async () => {
      await call({ recipe: DRAFT, origin: 'page', sourceUrl: PAGE });
      const proposal = action()?.proposal;
      expect(proposal?.recipe).toMatchObject({
        warning: 'page',
        sitePhoto: false,
        recipe: { source: { kind: 'link', url: PAGE, site: 'exemple-recettes.fr' } },
      });
      expect(proposal?.detail).toContain('Mise en forme par Murphy à partir du texte de la page');
      expect(recipes.urls).toEqual([]);
    });

    it('never follows a search result to another site', async () => {
      const result = 'https://resultats.example/gratin';
      sources.addSearchResult({ url: result, title: 'Gratin', site: 'resultats.example' });
      tool = createRecipesSaveTool({
        reader: fakeRecipeReader({
          recipe: () => ({
            ok: true,
            page: {
              url: 'https://ailleurs.example/x',
              site: 'ailleurs.example',
              recipe: pageRecipe,
            },
          }),
        }).reader,
        photos,
      });
      expect(await call({ url: result })).toEqual({ ok: false, error: RECIPE_PAGE_UNREADABLE });
      expect(action()).toBeUndefined();
    });

    it('refuses an address too long for the notebook with one clear message', async () => {
      const long = `${PAGE}/${'a'.repeat(MAX_RECIPE_URL_LENGTH - PAGE.length)}`;
      expect(long.length).toBe(MAX_RECIPE_URL_LENGTH + 1);
      db.messages.append({ conversationId, role: 'user', content: long, status: 'complete' });
      expect(await call({ recipe: DRAFT, origin: 'page', sourceUrl: long })).toEqual({
        ok: false,
        error: RECIPE_ADDRESS_TOO_LONG,
      });
      expect(await call({ url: long })).toEqual({ ok: false, error: RECIPE_ADDRESS_TOO_LONG });
      expect(recipes.urls).toEqual([]);
      // The address the redirects led to, too.
      tool = createRecipesSaveTool({
        reader: fakeRecipeReader({
          recipe: () => ({
            ok: true,
            page: { url: long, site: 'exemple-recettes.fr', recipe: pageRecipe },
          }),
        }).reader,
        photos,
      });
      expect(await call({ url: PAGE })).toEqual({ ok: false, error: RECIPE_ADDRESS_TOO_LONG });
      expect(action()).toBeUndefined();
    });

    it('says which part of a recipe of Murphy the notebook refuses: a step too long', async () => {
      const refused = await call({
        recipe: { ...DRAFT, steps: ['x'.repeat(MAX_RECIPE_STEP_LENGTH + 1)] },
        origin: 'murphy',
      });
      expect(refused).toEqual({
        ok: false,
        error: 'Not proposed: a step is a text of 1 to 1000 characters.',
      });
    });

    it('takes the address of a page under the rules of read_page', async () => {
      expect(
        await call({ recipe: DRAFT, origin: 'page', sourceUrl: 'https://ailleurs.fr/x' }),
      ).toEqual({
        ok: false,
        error: RECIPE_ADDRESS_NOT_ALLOWED,
      });
    });

    it('refuses arguments that do not hold together, nothing proposed', async () => {
      for (const input of [
        {},
        { url: PAGE, recipe: DRAFT, origin: 'murphy' },
        { recipe: DRAFT },
        { recipe: DRAFT, origin: 'page' },
        { url: PAGE, origin: 'photo' },
      ]) {
        expect(await call(input)).toEqual({ ok: false, error: RECIPE_SAVE_ARGUMENTS });
      }
      expect(action()).toBeUndefined();
    });

    it('refuses a recipe the notebook would not take, saying why', async () => {
      const refused = await call({ recipe: { ...DRAFT, title: '  \u200b' }, origin: 'murphy' });
      expect(refused.ok).toBe(false);
      expect(refused.error).toMatch(/title/u);
    });
  });

  describe('duplicates', () => {
    it('says a recipe of the same address is already in the notebook, and offers a copy', async () => {
      const kept = db.recipes.create(
        { ...GRATIN, title: 'Mon gratin' },
        {
          kind: 'link',
          url: 'http://exemple-recettes.fr/gratin-dauphinois/?utm_source=x',
          site: 'exemple-recettes.fr',
        },
      );
      await call({ url: PAGE });
      const proposal = action()?.proposal;
      expect(proposal?.title).toBe('Déjà dans le carnet');
      expect(proposal?.recipe).toMatchObject({
        duplicate: {
          id: kept.id,
          title: 'Mon gratin',
          createdAt: kept.createdAt,
          reason: 'url',
          copyTitle: 'Gratin dauphinois (copie)',
        },
      });
      expect(proposal?.detail).toContain('Garder une copie');
    });

    it('says a recipe of the same title is already there, without case nor accents', async () => {
      const kept = db.recipes.create({ ...GRATIN, title: 'GRATIN Dauphinoïs' }, { kind: 'manual' });
      await call({ url: PAGE });
      expect(action()?.proposal.recipe).toMatchObject({
        duplicate: { id: kept.id, reason: 'title' },
      });
    });
  });

  it('refuses when the notebook is full', async () => {
    for (let i = 0; i < MAX_RECIPES; i++) {
      db.recipes.create({ ...GRATIN, title: `Plat ${String(i)}` }, { kind: 'manual' });
    }
    expect(await call({ recipe: DRAFT, origin: 'murphy' })).toEqual({
      ok: false,
      error: RECIPES_FULL,
    });
  });

  describe('on confirmation', () => {
    it('keeps the recipe, then downloads the photo of the site, and opens it', async () => {
      await call({ url: PAGE });
      const result = await run(savedArgs());
      const [summary] = db.recipes.list({});
      expect(result).toEqual({
        ok: true,
        value: { label: 'Gardée dans le carnet', recipeId: summary?.id },
      });
      const recipe = db.recipes.get(summary?.id ?? '');
      expect(recipe).toMatchObject({
        ...GRATIN,
        source: { kind: 'link', url: PAGE, site: 'exemple-recettes.fr' },
        hasPhoto: true,
      });
      expect(recipes.photoUrls).toEqual([PHOTO]);
      expect((await photos.read(summary?.id ?? ''))?.data).toEqual(PNG);
    });

    it('tells the log, without path nor address, a photo the disk would not keep', async () => {
      const warnings: { details: object; message: string }[] = [];
      tool = createRecipesSaveTool({
        reader: recipes.reader,
        photos: {
          save: () =>
            Promise.reject(
              new RecipePhotoFileError(
                Object.assign(new Error('ENOSPC: /data/murphy.recipes/x.png'), { code: 'ENOSPC' }),
              ),
            ),
        },
        log: { warn: (details, message) => warnings.push({ details, message }) },
      });
      await call({ url: PAGE });
      expect((await run(savedArgs())).ok).toBe(true);
      expect(db.recipes.list({})[0]?.hasPhoto).toBe(false);
      expect(warnings).toEqual([{ details: { code: 'ENOSPC' }, message: 'site photo not kept' }]);
      expect(JSON.stringify(warnings)).not.toMatch(/murphy\.recipes|exemple-recettes|cdn/u);
    });

    it('tells the log nothing of a site that gave no photo', async () => {
      const warnings: unknown[] = [];
      tool = createRecipesSaveTool({
        reader: fakeRecipeReader({
          recipe: (url) => ({
            ok: true,
            page: { url, site: 'exemple-recettes.fr', recipe: pageRecipe },
          }),
          photo: () => ({ ok: false, failure: 'unreachable' }),
        }).reader,
        photos,
        log: { warn: (details) => warnings.push(details) },
      });
      await call({ url: PAGE });
      expect((await run(savedArgs())).ok).toBe(true);
      expect(warnings).toEqual([]);
    });

    it('keeps the recipe without photo when the download fails, or the photo is no image', async () => {
      tool = createRecipesSaveTool({
        reader: fakeRecipeReader({
          recipe: (url) => ({
            ok: true,
            page: { url, site: 'exemple-recettes.fr', recipe: pageRecipe },
          }),
          photo: () => ({ ok: false, failure: 'unreachable' }),
        }).reader,
        photos,
      });
      await call({ url: PAGE });
      expect((await run(savedArgs())).ok).toBe(true);
      expect(db.recipes.list({})[0]?.hasPhoto).toBe(false);
      tool = createRecipesSaveTool({
        reader: fakeRecipeReader({
          recipe: (url) => ({
            ok: true,
            page: { url, site: 'exemple-recettes.fr', recipe: pageRecipe },
          }),
          photo: () => ({ ok: true, data: Buffer.from('<html>pas une image</html>') }),
        }).reader,
        photos,
      });
      newReply();
      db.recipes.remove(db.recipes.list({})[0]?.id ?? '');
      await call({ url: PAGE });
      expect((await run(savedArgs())).ok).toBe(true);
      expect(db.recipes.list({})[0]?.hasPhoto).toBe(false);
    });

    it('keeps a JPEG of the site as the photos of the dishes keep one', async () => {
      tool = createRecipesSaveTool({
        reader: fakeRecipeReader({
          recipe: (url) => ({
            ok: true,
            page: { url, site: 'exemple-recettes.fr', recipe: pageRecipe },
          }),
          photo: () => ({ ok: true, data: plainJpeg() }),
        }).reader,
        photos,
      });
      await call({ url: PAGE });
      await run(savedArgs());
      expect(db.recipes.list({})[0]?.hasPhoto).toBe(true);
    });

    it('keeps a copy under its title followed by « (copie) »', async () => {
      db.recipes.create(GRATIN, { kind: 'manual' });
      await call({ url: PAGE });
      const result = await run(savedArgs());
      expect(result.ok).toBe(true);
      expect(
        db.recipes
          .list({})
          .map(({ title }) => title)
          .sort(),
      ).toEqual(['Gratin dauphinois', 'Gratin dauphinois (copie)']);
    });

    it('numbers the copy when the notebook holds one already, and never keeps it twice', async () => {
      db.recipes.create(GRATIN, { kind: 'manual' });
      db.recipes.create({ ...GRATIN, title: 'Gratin dauphinois (copie)' }, { kind: 'manual' });
      await call({ url: PAGE });
      expect(action()?.proposal.recipe).toMatchObject({
        duplicate: { title: 'Gratin dauphinois', copyTitle: 'Gratin dauphinois (copie 2)' },
      });
      expect(action()?.proposal.detail).toContain('« Gratin dauphinois (copie 2) »');
      const args = savedArgs();
      expect((await run(args)).ok).toBe(true);
      expect(await run(args)).toMatchObject({ ok: false, failure: 'changed' });
      expect(
        db.recipes
          .list({})
          .map(({ title }) => title)
          .sort(),
      ).toEqual(['Gratin dauphinois', 'Gratin dauphinois (copie 2)', 'Gratin dauphinois (copie)']);
    });

    it('keeps nothing when a duplicate came or went since the card, for the owner to review it', async () => {
      await call({ recipe: DRAFT, origin: 'murphy' });
      const args = savedArgs();
      const came = db.recipes.create({ ...GRATIN, title: DRAFT.title }, { kind: 'manual' });
      expect(await run(args)).toMatchObject({ ok: false, failure: 'changed' });
      expect(db.recipes.count()).toBe(1);
      newReply();
      await call({ recipe: { ...DRAFT, servings: 3 }, origin: 'murphy' });
      const copy = savedArgs();
      db.recipes.remove(came.id);
      expect(await run(copy)).toMatchObject({ ok: false, failure: 'changed' });
      expect(db.recipes.count()).toBe(0);
    });

    it('never keeps it twice when « Réessayer » follows a write whose answer got lost', async () => {
      await call({ recipe: DRAFT, origin: 'murphy' });
      const args = savedArgs();
      expect((await run(args)).ok).toBe(true);
      expect(await run(args)).toMatchObject({ ok: false, failure: 'changed' });
      expect(db.recipes.count()).toBe(1);
      newReply();
      await call({ recipe: DRAFT, origin: 'murphy' });
      const copy = savedArgs();
      expect((await run(copy)).ok).toBe(true);
      expect(await run(copy)).toMatchObject({ ok: false, failure: 'changed' });
      expect(
        db.recipes
          .list({})
          .map(({ title }) => title)
          .sort(),
      ).toEqual(['Poulet sauté au citron', 'Poulet sauté au citron (copie)']);
    });

    it('fails when the notebook filled up since the card', async () => {
      await call({ recipe: DRAFT, origin: 'murphy' });
      const args = savedArgs();
      for (let i = 0; i < MAX_RECIPES; i++) {
        db.recipes.create({ ...GRATIN, title: `Plat ${String(i)}` }, { kind: 'manual' });
      }
      expect(await run(args)).toEqual({ ok: false, error: RECIPES_FULL });
    });
  });
});
