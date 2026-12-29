import { randomUUID } from 'node:crypto';
import { MAX_PHOTO_SIDE, type Recipe, type RecipePhotoType } from '@murphy/shared';
import {
  attachmentsDirFor,
  createAttachmentFiles,
  errorCode,
  type AttachmentFiles,
  type AttachmentFilesOptions,
} from '../attachments/files.js';
import type { Db } from '../db/client.js';
import { RECIPE_NOT_FOUND, RecipeError } from '../db/recipes.js';
import { cleanJpeg } from '../photos/jpeg.js';

/**
 * The folder of the photos of the dishes: next to the database file, named after it
 * (`murphy.recipes/` for `murphy.sqlite`), beside the folder of the photos of the discussions.
 */
export function recipePhotosDirFor(dbPath: string): string {
  return attachmentsDirFor(dbPath, 'recipes');
}

/** The extension of the file of each type, which tells the type back when it is read. */
const EXTENSIONS: Readonly<Record<RecipePhotoType, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const TYPES_BY_EXTENSION = new Map(
  Object.entries(EXTENSIONS).map(([type, extension]) => [extension, type as RecipePhotoType]),
);

/** The name of a file of a photo of a dish: a random UUID, then the extension of its type. */
const PHOTO_NAME =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:jpg|png|webp)$/;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * The type of a photo of a dish, told by its first bytes alone: JPEG (`FF D8 FF`), PNG (its
 * signature of 8 bytes) or WebP (`RIFF`, a size, `WEBP`); `undefined` for anything else. What the
 * client says of it is never believed.
 */
export function sniffRecipePhoto(bytes: Buffer): RecipePhotoType | undefined {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  if (
    bytes.length >= 12 &&
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return undefined;
}

/**
 * A photo of a dish checked before it is kept: its type told by its first bytes
 * (`sniffRecipePhoto`), and a JPEG copied without its metadata (the GPS position of an EXIF
 * segment first) by `cleanJpeg`, with the largest side of the photos of the discussions. A PNG or a
 * WebP is kept as it is. A JPEG `cleanJpeg` refuses is `invalid`, as a type the server does not
 * take, or `too_large`.
 */
export function checkRecipePhoto(
  bytes: Buffer,
):
  | { ok: true; type: RecipePhotoType; data: Buffer }
  | { ok: false; reason: 'invalid' | 'too_large' } {
  const type = sniffRecipePhoto(bytes);
  if (type === undefined) return { ok: false, reason: 'invalid' };
  if (type !== 'image/jpeg') return { ok: true, type, data: bytes };
  const cleaned = cleanJpeg(bytes, MAX_PHOTO_SIDE);
  return cleaned.ok ? { ok: true, type, data: cleaned.data } : cleaned;
}

/**
 * A file of a photo of a dish that could not be written, read or erased: only the code of the
 * system error, never its message, which holds the absolute path of the file.
 */
export class RecipePhotoFileError extends Error {
  readonly code: string | undefined;

  constructor(error: unknown) {
    const code = errorCode(error);
    super(`Recipe photo file operation failed (${code ?? 'unknown'}).`);
    this.name = 'RecipePhotoFileError';
    this.code = code;
  }
}

/** The files of the photos of the dishes, named `<uuid>.<extension>`. */
export function createRecipePhotoFiles(
  dir: string,
  options: AttachmentFilesOptions = {},
): AttachmentFiles {
  return createAttachmentFiles(
    dir,
    {
      suffix: '',
      ids: PHOTO_NAME,
      label: 'recipe photo',
      toError: (error) => new RecipePhotoFileError(error),
    },
    options,
  );
}

/** Where the photos of the dishes tell what they could not erase; satisfied by Fastify's logger. */
export interface RecipePhotoLog {
  warn(details: object, message: string): void;
  info(details: object, message: string): void;
}

/** The photos of the dishes, rows and files together. */
export interface RecipePhotos {
  /**
   * Creates the folder, then erases the files no recipe holds and the temporary files left by a
   * write cut short: a file whose erasure failed does not stay. Before any request.
   */
  start(): Promise<void>;
  /**
   * Keeps the photo of a recipe, already checked (`checkRecipePhoto`), under a new name drawn at
   * random: the file, then the row; the photo it replaces is erased. Refused, no file kept, when
   * the recipe is not there.
   */
  save(recipeId: string, data: Buffer, type: RecipePhotoType): Promise<Recipe>;
  /**
   * The photo of a recipe, its type, and its tag, which changes with each new photo; `undefined`
   * without a recipe, a photo or its file.
   */
  read(recipeId: string): Promise<{ data: Buffer; type: RecipePhotoType; tag: string } | undefined>;
  /** Takes the photo of a recipe away, its file with it; refused when the recipe is not there. */
  clear(recipeId: string): Promise<void>;
  /** Removes a recipe and the file of its photo: `false` when there was none. */
  removeRecipe(recipeId: string): Promise<boolean>;
}

export function createRecipePhotos(deps: {
  db: Db;
  files: AttachmentFiles;
  log: RecipePhotoLog;
}): RecipePhotos {
  const { db, files, log } = deps;

  /** Erases a file no row holds any more; a failure is told, and `start` erases it later. */
  async function erase(name: string): Promise<void> {
    try {
      await files.remove(name);
    } catch (error) {
      log.warn({ code: errorCode(error) }, 'recipe photo not erased');
    }
  }

  return {
    async start() {
      await files.prepare();
      const { ids, temporary } = await files.list();
      const kept = new Set(db.recipes.photos());
      const strays = ids.filter((name) => !kept.has(name));
      for (const name of strays) await erase(name);
      for (const name of temporary) await files.removeTemporary(name);
      if (strays.length + temporary.length > 0) {
        log.info(
          { strays: strays.length, temporary: temporary.length },
          'recipe photos cleaned up',
        );
      }
    },
    async save(recipeId, data, type) {
      if (db.recipes.photo(recipeId) === undefined) {
        throw new RecipeError('recipe_not_found', RECIPE_NOT_FOUND);
      }
      const name = `${randomUUID()}.${EXTENSIONS[type]}`;
      await files.write(name, data);
      let saved: { recipe: Recipe; previous: string | null };
      try {
        saved = db.recipes.setPhoto(recipeId, name);
      } catch (error) {
        // The recipe went away meanwhile: no file is left for nobody.
        await erase(name);
        throw error;
      }
      if (saved.previous !== null) await erase(saved.previous);
      return saved.recipe;
    },
    async read(recipeId) {
      const name = db.recipes.photo(recipeId);
      if (name === undefined || name === null) return undefined;
      const type = TYPES_BY_EXTENSION.get(name.slice(name.lastIndexOf('.') + 1));
      if (type === undefined) return undefined;
      const data = await files.read(name);
      if (data === undefined) return undefined;
      return { data, type, tag: `"${name.slice(0, name.lastIndexOf('.'))}"` };
    },
    async clear(recipeId) {
      const name = db.recipes.clearPhoto(recipeId);
      if (name !== null) await erase(name);
    },
    async removeRecipe(recipeId) {
      const removed = db.recipes.remove(recipeId);
      if (removed === undefined) return false;
      if (removed.photo !== null) await erase(removed.photo);
      return true;
    },
  };
}
