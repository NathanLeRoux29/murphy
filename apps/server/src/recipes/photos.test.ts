import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RecipeContent } from '@murphy/shared';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { migrationsFolder } from '../../test/helpers.js';
import { buildJpeg, EXIF_WITH_GPS, FAKE_GPS, JFIF, plainJpeg } from '../../test/jpeg.js';
import { createDb, type Db } from '../db/client.js';
import { RecipeError } from '../db/recipes.js';
import {
  checkRecipePhoto,
  createRecipePhotoFiles,
  createRecipePhotos,
  recipePhotosDirFor,
  sniffRecipePhoto,
  type RecipePhotos,
} from './photos.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 1, 2, 3, 4, 5, 6]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF', 'latin1'),
  Buffer.from([4, 0, 0, 0]),
  Buffer.from('WEBPVP8 ', 'latin1'),
]);
const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';
const PHOTO_NAME =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpg|png|webp)$/u;

const CONTENT: RecipeContent = {
  title: 'Curry',
  servings: 4,
  prepMinutes: null,
  cookMinutes: null,
  category: 'main',
  ingredients: [{ quantity: null, unit: null, name: 'riz', detail: null }],
  steps: [{ text: 'Cuire.', durationSeconds: null }],
};

describe('sniffRecipePhoto', () => {
  it.each([
    ['a JPEG', JPEG, 'image/jpeg'],
    ['a PNG', PNG, 'image/png'],
    ['a WebP', WEBP, 'image/webp'],
  ])('tells %s by its first bytes', (_label, bytes, type) => {
    expect(sniffRecipePhoto(bytes)).toBe(type);
  });

  it.each([
    ['nothing', Buffer.alloc(0)],
    ['text', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['a GIF', Buffer.from('GIF89a\u0001\u0000\u0001\u0000', 'latin1')],
    ['a RIFF that is no WebP', Buffer.from('RIFF\u0004\u0000\u0000\u0000WAVEfmt ', 'latin1')],
    ['the start of a JPEG alone', Buffer.from([0xff, 0xd8])],
    ['a PNG signature cut short', PNG.subarray(0, 7)],
  ])('refuses %s', (_label, bytes) => {
    expect(sniffRecipePhoto(bytes)).toBeUndefined();
  });
});

describe('checkRecipePhoto', () => {
  it('copies a JPEG without its metadata', () => {
    const checked = checkRecipePhoto(buildJpeg({ before: [JFIF, EXIF_WITH_GPS] }));
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.type).toBe('image/jpeg');
    expect(checked.data.includes(Buffer.from(FAKE_GPS))).toBe(false);
  });

  it.each([
    ['a PNG', PNG, 'image/png'],
    ['a WebP', WEBP, 'image/webp'],
  ])('keeps %s as it is', (_label, bytes, type) => {
    expect(checkRecipePhoto(bytes)).toEqual({ ok: true, type, data: bytes });
  });

  it('refuses a JPEG that is not well formed, as a type it does not take', () => {
    expect(checkRecipePhoto(JPEG)).toEqual({ ok: false, reason: 'invalid' });
    expect(checkRecipePhoto(Buffer.from('GIF89a', 'latin1'))).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });

  it('refuses a JPEG beyond 4096 px of side, as the photos of the discussions', () => {
    expect(checkRecipePhoto(plainJpeg(4097, 8))).toEqual({ ok: false, reason: 'too_large' });
    expect(checkRecipePhoto(plainJpeg(4096, 8)).ok).toBe(true);
  });
});

describe('recipePhotosDirFor', () => {
  it('is next to the base, named after it, beside the folder of the photos', () => {
    expect(recipePhotosDirFor(path.join('data', 'murphy.sqlite'))).toBe(
      path.join('data', 'murphy.recipes'),
    );
  });
});

describe('RecipePhotos', () => {
  function setup(): { db: Db; dir: string; photos: RecipePhotos; warn: ReturnType<typeof vi.fn> } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-recipe-photos-'));
    const dir = path.join(root, 'recipes');
    const db = createDb(':memory:', { migrationsFolder });
    const warn = vi.fn();
    const log = { warn, info: vi.fn() };
    const photos = createRecipePhotos({
      db,
      files: createRecipePhotoFiles(dir, { log }),
      log,
    });
    onTestFinished(() => {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    });
    return { db, dir, photos, warn };
  }

  function filesIn(dir: string): string[] {
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  }

  it('creates its folder, readable by the server alone', async () => {
    const { dir, photos } = setup();
    await photos.start();
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
  });

  it('keeps a photo under a name drawn at random, its extension telling its type', async () => {
    const { db, dir, photos } = setup();
    await photos.start();
    const recipe = db.recipes.create(CONTENT, { kind: 'manual' });
    const saved = await photos.save(recipe.id, PNG, 'image/png');
    expect(saved.hasPhoto).toBe(true);
    const [name] = filesIn(dir);
    expect(name).toMatch(PHOTO_NAME);
    expect(name?.endsWith('.png')).toBe(true);
    expect(db.recipes.photo(recipe.id)).toBe(name);
    expect(fs.statSync(path.join(dir, name ?? '')).mode & 0o777).toBe(0o600);
    const read = await photos.read(recipe.id);
    expect(read).toEqual({ data: PNG, type: 'image/png', tag: `"${(name ?? '').slice(0, 36)}"` });
  });

  it('replaces a photo: the old file goes, and the tag changes', async () => {
    const { db, dir, photos } = setup();
    await photos.start();
    const recipe = db.recipes.create(CONTENT, { kind: 'manual' });
    await photos.save(recipe.id, JPEG, 'image/jpeg');
    const first = await photos.read(recipe.id);
    await photos.save(recipe.id, WEBP, 'image/webp');
    const second = await photos.read(recipe.id);
    expect(filesIn(dir)).toEqual([db.recipes.photo(recipe.id)]);
    expect(second?.type).toBe('image/webp');
    expect(second?.tag).not.toBe(first?.tag);
  });

  it('writes no file for an unknown recipe', async () => {
    const { dir, photos } = setup();
    await photos.start();
    await expect(photos.save(UNKNOWN_ID, JPEG, 'image/jpeg')).rejects.toBeInstanceOf(RecipeError);
    expect(filesIn(dir)).toEqual([]);
  });

  it('erases the file written when the recipe went away meanwhile', async () => {
    const { db, dir, photos } = setup();
    await photos.start();
    const recipe = db.recipes.create(CONTENT, { kind: 'manual' });
    const setPhoto = db.recipes.setPhoto.bind(db.recipes);
    vi.spyOn(db.recipes, 'setPhoto').mockImplementation((id, photo) => {
      db.recipes.remove(recipe.id);
      return setPhoto(id, photo);
    });
    await expect(photos.save(recipe.id, JPEG, 'image/jpeg')).rejects.toBeInstanceOf(RecipeError);
    expect(filesIn(dir)).toEqual([]);
  });

  it('gives nothing to read without a photo, or without its file', async () => {
    const { db, dir, photos } = setup();
    await photos.start();
    const recipe = db.recipes.create(CONTENT, { kind: 'manual' });
    expect(await photos.read(recipe.id)).toBeUndefined();
    expect(await photos.read(UNKNOWN_ID)).toBeUndefined();
    await photos.save(recipe.id, JPEG, 'image/jpeg');
    fs.rmSync(path.join(dir, db.recipes.photo(recipe.id) ?? ''));
    expect(await photos.read(recipe.id)).toBeUndefined();
  });

  it('takes a photo away, its file with it', async () => {
    const { db, dir, photos } = setup();
    await photos.start();
    const recipe = db.recipes.create(CONTENT, { kind: 'manual' });
    await photos.save(recipe.id, JPEG, 'image/jpeg');
    await photos.clear(recipe.id);
    expect(filesIn(dir)).toEqual([]);
    expect(db.recipes.get(recipe.id)?.hasPhoto).toBe(false);
    // Again, without a photo: nothing to do.
    await photos.clear(recipe.id);
    await expect(photos.clear(UNKNOWN_ID)).rejects.toBeInstanceOf(RecipeError);
  });

  it('removes a recipe and the file of its photo', async () => {
    const { db, dir, photos } = setup();
    await photos.start();
    const recipe = db.recipes.create(CONTENT, { kind: 'manual' });
    await photos.save(recipe.id, JPEG, 'image/jpeg');
    expect(await photos.removeRecipe(recipe.id)).toBe(true);
    expect(filesIn(dir)).toEqual([]);
    expect(db.recipes.get(recipe.id)).toBeUndefined();
    expect(await photos.removeRecipe(recipe.id)).toBe(false);
  });

  it('keeps the recipe removed when its file cannot be erased, and says so by its code', async () => {
    const { db, photos, warn } = setup();
    await photos.start();
    const recipe = db.recipes.create(CONTENT, { kind: 'manual' });
    await photos.save(recipe.id, JPEG, 'image/jpeg');
    vi.spyOn(fs.promises, 'unlink').mockRejectedValueOnce(
      Object.assign(new Error('/home/x/secret'), { code: 'EACCES' }),
    );
    expect(await photos.removeRecipe(recipe.id)).toBe(true);
    expect(db.recipes.get(recipe.id)).toBeUndefined();
    expect(warn).toHaveBeenCalledWith({ code: 'EACCES' }, 'recipe photo not erased');
  });

  it('erases at start the files no recipe holds, and the temporary ones', async () => {
    const { db, dir, photos } = setup();
    await photos.start();
    const recipe = db.recipes.create(CONTENT, { kind: 'manual' });
    await photos.save(recipe.id, JPEG, 'image/jpeg');
    const kept = db.recipes.photo(recipe.id) ?? '';
    const stray = '00000000-0000-4000-8000-000000000001.png';
    const temporary = '00000000-0000-4000-8000-000000000002.jpg.tmp';
    fs.writeFileSync(path.join(dir, stray), 'x');
    fs.writeFileSync(path.join(dir, temporary), 'x');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'not ours');
    await photos.start();
    expect(filesIn(dir)).toEqual([kept, 'notes.txt'].sort());
  });
});
