import { fileURLToPath } from 'node:url';

/**
 * The folder of the SQL migrations, `drizzle/` next to `src/` and to `dist/`: right from the
 * sources as from every bundle of `dist/` (the server, the Google commands), each one a single file
 * at the root of `dist/`.
 */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../drizzle', import.meta.url));
