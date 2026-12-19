import { ImportError } from './everkinetic.js';

/** Fetches a file of the repository, `maxBytes` at most; an `ImportError` otherwise. */
export type FetchFile = (path: string, maxBytes: number) => Promise<Buffer>;

/** A source of the catalog: its name in the messages, and the only files ever asked of it. */
export interface CatalogFiles {
  label: string;
  pattern: RegExp;
}

/** Everkinetic: its catalog and its drawings. */
export const EVERKINETIC_FILES: CatalogFiles = {
  label: 'Everkinetic',
  pattern: /^dist\/(?:exercises\.json|svg\/\d{4}-(?:relaxation|tension)\.svg)$/,
};

/** free-exercise-db: its catalog and the two photos of an exercise, by its id. */
export const FREE_EXERCISE_DB_FILES: CatalogFiles = {
  label: 'free-exercise-db',
  pattern: /^(?:dist\/exercises\.json|exercises\/[A-Za-z0-9_-]+\/[01]\.jpg)$/,
};

const COMMIT = /^[0-9a-f]{40}$/;
const REPOSITORY = /^[A-Za-z0-9-]+\/[A-Za-z0-9_-]+$/;

/** How long one file may take to come. */
const DEFAULT_TIMEOUT_MS = 30_000;

/** The body of `response`, refused as soon as it goes past `maxBytes`. */
async function readCapped(
  response: Response,
  label: string,
  path: string,
  maxBytes: number,
): Promise<Buffer> {
  const tooLarge = () => new ImportError(`${label} : ${path} dépasse la taille permise.`);
  const announced = Number(response.headers.get('content-length') ?? '0');
  if (announced > maxBytes) {
    await response.body?.cancel();
    throw tooLarge();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body !== null) {
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > maxBytes) throw tooLarge();
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks);
}

/**
 * Fetches the files of a source of the catalog from GitHub, at the pinned commit: an address of
 * its content never changes. Only the paths of its `files` (Everkinetic's by default) are asked
 * for, never a redirection followed.
 */
export function rawGithubFetcher(
  source: { repository: string; commit: string },
  options: { fetch?: typeof globalThis.fetch; timeoutMs?: number; files?: CatalogFiles } = {},
): FetchFile {
  const { label, pattern } = options.files ?? EVERKINETIC_FILES;
  if (!COMMIT.test(source.commit) || !REPOSITORY.test(source.repository)) {
    throw new ImportError(`${label} : dépôt ou commit épinglé invalide.`);
  }
  const fetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const base = `https://raw.githubusercontent.com/${source.repository}/${source.commit}/`;
  return async (path, maxBytes) => {
    if (!pattern.test(path)) throw new ImportError(`${label} : chemin inattendu (${path}).`);
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new ImportError(`${label} : téléchargement de ${path} impossible (réseau).`);
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new ImportError(
        `${label} : téléchargement de ${path} refusé (HTTP ${String(response.status)}).`,
      );
    }
    try {
      return await readCapped(response, label, path, maxBytes);
    } catch (error) {
      if (error instanceof ImportError) throw error;
      throw new ImportError(`${label} : téléchargement de ${path} impossible (réseau).`);
    }
  };
}
