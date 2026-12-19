import { describe, expect, it } from 'vitest';
import { FREE_EXERCISE_DB_FILES, rawGithubFetcher } from './download';
import { ImportError } from './everkinetic';

const COMMIT = '446bb9a3d0c3beb6b84f7c9d77dfc8af707a2ab6';
const SOURCE = { repository: 'everkinetic/data', commit: COMMIT };

/** A fake `fetch` that answers `response` and remembers what it was asked. */
function fakeFetch(response: () => Response) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetch: typeof globalThis.fetch = (url, init) => {
    calls.push({ url: url instanceof Request ? url.url : url.toString(), init });
    return Promise.resolve(response());
  };
  return { fetch, calls };
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ImportError) return error.message;
    throw error;
  }
  throw new Error('Not refused.');
}

describe('rawGithubFetcher', () => {
  it('fetches a file of the pinned commit, without following a redirect', async () => {
    const { fetch, calls } = fakeFetch(() => new Response('<svg></svg>'));
    const fetchFile = rawGithubFetcher(SOURCE, { fetch });
    const data = await fetchFile('dist/svg/0001-tension.svg', 1_000);
    expect(data.toString()).toBe('<svg></svg>');
    expect(calls[0]?.url).toBe(
      `https://raw.githubusercontent.com/everkinetic/data/${COMMIT}/dist/svg/0001-tension.svg`,
    );
    expect(calls[0]?.init?.redirect).toBe('error');
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('refuses a path outside the files of the catalog, before any request', async () => {
    const { fetch, calls } = fakeFetch(() => new Response(''));
    const fetchFile = rawGithubFetcher(SOURCE, { fetch });
    for (const path of [
      'dist/../README.md',
      '../exercises.json',
      'dist/svg/x.svg',
      'dist/png/0001-tension.png',
    ]) {
      expect(await refusal(fetchFile(path, 1_000))).toBe(
        `Everkinetic : chemin inattendu (${path}).`,
      );
    }
    expect(calls).toHaveLength(0);
  });

  it('refuses a commit or a repository that is not pinned plainly', () => {
    expect(() => rawGithubFetcher({ ...SOURCE, commit: 'main' })).toThrow(ImportError);
    expect(() => rawGithubFetcher({ ...SOURCE, repository: 'everkinetic/../x' })).toThrow(
      ImportError,
    );
  });

  it('refuses an answer other than 200', async () => {
    const { fetch } = fakeFetch(() => new Response('missing', { status: 404 }));
    expect(await refusal(rawGithubFetcher(SOURCE, { fetch })('dist/exercises.json', 1_000))).toBe(
      'Everkinetic : téléchargement de dist/exercises.json refusé (HTTP 404).',
    );
  });

  it('refuses a file announced or found larger than its limit', async () => {
    const announced = fakeFetch(() => new Response('x', { headers: { 'content-length': '5000' } }));
    expect(await refusal(rawGithubFetcher(SOURCE, announced)('dist/exercises.json', 1_000))).toBe(
      'Everkinetic : dist/exercises.json dépasse la taille permise.',
    );
    const streamed = fakeFetch(() => new Response('x'.repeat(1_001)));
    expect(await refusal(rawGithubFetcher(SOURCE, streamed)('dist/exercises.json', 1_000))).toBe(
      'Everkinetic : dist/exercises.json dépasse la taille permise.',
    );
  });

  it('turns a network failure into a refusal of the import', async () => {
    const fetch = (() => Promise.reject(new TypeError('fetch failed'))) as typeof globalThis.fetch;
    expect(await refusal(rawGithubFetcher(SOURCE, { fetch })('dist/exercises.json', 1_000))).toBe(
      'Everkinetic : téléchargement de dist/exercises.json impossible (réseau).',
    );
  });

  it('fetches the catalog and the photos of free-exercise-db, and nothing else of it', async () => {
    const { fetch, calls } = fakeFetch(() => new Response('jpeg'));
    const commit = '55d96380dc984af875228fb4ba576855584e67d9';
    const fetchFile = rawGithubFetcher(
      { repository: 'yuhonas/free-exercise-db', commit },
      { fetch, files: FREE_EXERCISE_DB_FILES },
    );
    expect((await fetchFile('exercises/Cat_Stretch/1.jpg', 1_000)).toString()).toBe('jpeg');
    await fetchFile('dist/exercises.json', 1_000);
    expect(calls.map((call) => call.url)).toEqual([
      `https://raw.githubusercontent.com/yuhonas/free-exercise-db/${commit}/exercises/Cat_Stretch/1.jpg`,
      `https://raw.githubusercontent.com/yuhonas/free-exercise-db/${commit}/dist/exercises.json`,
    ]);
    for (const path of [
      'exercises/../dist/0.jpg',
      'exercises/Cat_Stretch/2.jpg',
      'exercises/Cat_Stretch/0.png',
      'exercises/Cat Stretch/0.jpg',
      'dist/svg/0001-tension.svg',
      'README.md',
    ]) {
      expect(await refusal(fetchFile(path, 1_000))).toBe(
        `free-exercise-db : chemin inattendu (${path}).`,
      );
    }
    expect(calls).toHaveLength(2);
  });
});
