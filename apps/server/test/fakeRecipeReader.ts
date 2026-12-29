import type { RecipePageResult, RecipePhotoResult, RecipeReader } from '../src/web/recipe.js';

export interface FakeRecipeReader {
  reader: RecipeReader;
  /** The pages asked for their recipe, in order. */
  urls: string[];
  /** The photos asked for, in order. */
  photoUrls: string[];
}

/**
 * A reader of recipes without network, for the tests and the end-to-end server: no page nor photo
 * is ever fetched from them. By default a page holds no recipe (`recipe: null`), and a photo cannot
 * be downloaded. Like the real reader, it never rejects. Plain code, without vitest: the e2e
 * server runs outside.
 */
export function fakeRecipeReader(
  answers: {
    recipe?: (url: string) => RecipePageResult;
    photo?: (url: string) => RecipePhotoResult;
  } = {},
): FakeRecipeReader {
  const urls: string[] = [];
  const photoUrls: string[] = [];
  return {
    urls,
    photoUrls,
    reader: {
      readRecipe: (url) => {
        urls.push(url);
        return Promise.resolve(
          answers.recipe?.(url) ?? {
            ok: true,
            page: { url, site: new URL(url).hostname, recipe: null },
          },
        );
      },
      readPhoto: (url) => {
        photoUrls.push(url);
        return Promise.resolve(answers.photo?.(url) ?? { ok: false, failure: 'unreachable' });
      },
    },
  };
}
