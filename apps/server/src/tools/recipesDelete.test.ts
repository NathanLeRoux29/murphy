import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recipeActionCardSchema, type Action, type RecipeContent } from '@murphy/shared';
import { asSchema } from 'ai';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrationsFolder } from '../../test/helpers.js';
import { toolContext } from '../../test/toolContext.js';
import { createDb, type Db } from '../db/client.js';
import {
  createRecipePhotoFiles,
  createRecipePhotos,
  type RecipePhotos,
} from '../recipes/photos.js';
import { ACTION_PROPOSED } from './proposeAction.js';
import {
  createRecipesDeleteTool,
  RECIPE_DELETE_UNKNOWN,
  RECIPES_DELETE_TOOL_NAME,
} from './recipesDelete.js';
import {
  createToolRegistry,
  toSdkTools,
  type ToolContext,
  type ToolDefinition,
} from './registry.js';

const NO_OPTIONS = {} as never;
const ACTION_ID = '6f1c2b8e-4d3a-4f5b-9c7e-1a2b3c4d5e6f';
const MISSING_ID = '00000000-0000-4000-8000-0000000000ff';
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('reste'),
]);

const CAKE: RecipeContent = {
  title: 'Gâteau au yaourt de mamie',
  servings: 6,
  prepMinutes: 10,
  cookMinutes: 35,
  category: 'dessert',
  ingredients: [{ quantity: 1, unit: 'pot', name: 'yaourt', detail: null }],
  steps: [{ text: 'Cuire 35 min.', durationSeconds: 2100 }],
};

describe('recipes_delete', () => {
  let db: Db;
  let conversationId: string;
  let messageId: string;
  let proposed: Action[];
  let photos: RecipePhotos;
  let tool: ToolDefinition;
  let photoDir: string;

  beforeEach(async () => {
    let clock = Date.UTC(2026, 11, 29, 9, 30);
    db = createDb(':memory:', { migrationsFolder, now: () => (clock += 1_000) });
    conversationId = db.conversations.create().id;
    messageId = db.messages.append({
      conversationId,
      role: 'assistant',
      content: '',
      status: 'interrupted',
    }).id;
    proposed = [];
    photoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-recipes-'));
    const files = createRecipePhotoFiles(path.join(photoDir, 'recipes'));
    await files.prepare();
    photos = createRecipePhotos({
      db,
      files,
      log: { warn: () => undefined, info: () => undefined },
    });
    tool = createRecipesDeleteTool({ photos });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(photoDir, { recursive: true, force: true });
  });

  function call(input: unknown): Promise<unknown> {
    const sdk = toSdkTools(
      [tool],
      toolContext({
        db,
        conversationId,
        actions: {
          messageId,
          proposed: (action) => proposed.push(action),
          client: {},
          previousTools: [],
          toolsUsed: () => [],
        },
      }),
    );
    return Promise.resolve(sdk[RECIPES_DELETE_TOOL_NAME]?.execute?.(input, NO_OPTIONS));
  }

  function action(): Action | undefined {
    return db.actions.byMessage(conversationId).get(messageId)?.[0];
  }

  function savedArgs(): unknown {
    return db.actions.get(action()?.id ?? '')?.args;
  }

  function run(args: unknown, overrides: Partial<ToolContext> = {}) {
    return tool.execute(
      tool.parameters.parse(args),
      toolContext({ db, actionId: ACTION_ID, ...overrides }),
    );
  }

  it('is a write tool without bubble, which the registry accepts', () => {
    expect(tool.name).toBe(RECIPES_DELETE_TOOL_NAME);
    expect(RECIPES_DELETE_TOOL_NAME).toBe('recipes_delete');
    expect(tool.kind).toBe('write');
    expect(tool.labels).toEqual([]);
    expect(createToolRegistry([tool]).all()).toEqual([tool]);
  });

  it('lets the model name the recipe by its id alone', async () => {
    const schema = (await asSchema(
      toSdkTools([tool], toolContext())[RECIPES_DELETE_TOOL_NAME]?.inputSchema,
    ).jsonSchema) as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).toEqual(['id']);
  });

  it('proposes the deletion on a card in red: the recipe, its kind, when it was kept', async () => {
    const cake = db.recipes.create(CAKE, { kind: 'photo' });
    expect(await call({ id: cake.id })).toEqual({ ok: true, value: ACTION_PROPOSED });
    const proposal = action()?.proposal;
    expect(proposal?.title).toBe('Supprimer du carnet ?');
    expect(proposal?.detail).toContain('Gâteau au yaourt de mamie');
    expect(proposal?.detail).toContain('définitive');
    expect(proposal?.recipe).toEqual({
      kind: 'delete',
      recipe: {
        id: cake.id,
        title: 'Gâteau au yaourt de mamie',
        prepMinutes: 10,
        cookMinutes: 35,
        servings: 6,
        category: 'dessert',
        rating: null,
        again: false,
        hasPhoto: false,
        createdAt: cake.createdAt,
      },
    });
    expect(recipeActionCardSchema.parse(proposal?.recipe)).toEqual(proposal?.recipe);
    // Nothing deleted before the owner confirms.
    expect(db.recipes.get(cake.id)).toBeDefined();
  });

  it('proposes nothing for a recipe that is not there', async () => {
    expect(await call({ id: MISSING_ID })).toEqual({ ok: false, error: RECIPE_DELETE_UNKNOWN });
    expect(action()).toBeUndefined();
  });

  it('deletes the recipe and its photo on confirmation', async () => {
    const cake = db.recipes.create(CAKE, { kind: 'manual' });
    await photos.save(cake.id, PNG, 'image/png');
    await call({ id: cake.id });
    expect(await run(savedArgs())).toEqual({ ok: true, value: { label: 'Supprimée du carnet' } });
    expect(db.recipes.get(cake.id)).toBeUndefined();
    expect(fs.readdirSync(path.join(photoDir, 'recipes'))).toEqual([]);
  });

  it('fails as gone when the recipe went since the card, and as changed when it was renamed', async () => {
    const cake = db.recipes.create(CAKE, { kind: 'manual' });
    await call({ id: cake.id });
    const args = savedArgs();
    db.recipes.update(cake.id, { ...CAKE, title: 'Gâteau au yaourt' });
    expect(await run(args)).toMatchObject({ ok: false, failure: 'changed' });
    expect(db.recipes.get(cake.id)).toBeDefined();
    db.recipes.remove(cake.id);
    expect(await run(args)).toMatchObject({ ok: false, failure: 'gone' });
  });
});
