import { ImportError } from './everkinetic.js';

/** Fetches a file of the repository, `maxBytes` at most; an `ImportError` otherwise. */
export type FetchFile = (path: string, maxBytes: number) => Promise<Buffer>;

/** The only files the import ever asks for: the catalog and its drawings. */
const CATALOG_FILE = /^dist\/(?:exercises\.json|svg\/\d{4}-(?:relaxation|tension)\.svg)$/;

const COMMIT = /^[0-9a-f]{40}$/;
const REPOSITORY = /^[A-Za-z0-9-]+\/[A-Za-z0-9_-]+$/;

/** How long one file may take to come. */
const DEFAULT_TIMEOUT_MS = 30_000;

/** The body of `response`, refused as soon as it goes past `maxBytes`. */
async function readCapped(response: Response, path: string, maxBytes: number): Promise<Buffer> {
  const tooLarge = () => new ImportError(`Everkinetic : ${path} dépasse la taille permise.`);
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
 * Fetches the files of the catalog from GitHub, at the pinned commit: an address of its content
 * never changes. Only the paths of `CATALOG_FILE` are asked for, never a redirection followed.
 */
export function rawGithubFetcher(
  source: { repository: string; commit: string },
  options: { fetch?: typeof globalThis.fetch; timeoutMs?: number } = {},
): FetchFile {
  if (!COMMIT.test(source.commit) || !REPOSITORY.test(source.repository)) {
    throw new ImportError('Everkinetic : dépôt ou commit épinglé invalide.');
  }
  const fetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const base = `https://raw.githubusercontent.com/${source.repository}/${source.commit}/`;
  return async (path, maxBytes) => {
    if (!CATALOG_FILE.test(path))
      throw new ImportError(`Everkinetic : chemin inattendu (${path}).`);
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new ImportError(`Everkinetic : téléchargement de ${path} impossible (réseau).`);
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new ImportError(
        `Everkinetic : téléchargement de ${path} refusé (HTTP ${String(response.status)}).`,
      );
    }
    try {
      return await readCapped(response, path, maxBytes);
    } catch (error) {
      if (error instanceof ImportError) throw error;
      throw new ImportError(`Everkinetic : téléchargement de ${path} impossible (réseau).`);
    }
  };
}
