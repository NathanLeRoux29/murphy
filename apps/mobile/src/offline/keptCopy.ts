import { File } from 'expo-file-system';
import { z } from 'zod';

/**
 * A page kept on the phone for when the server is out of reach (the shop gets a poor signal): the
 * week of meals (#600), the list « Courses » (#601). Replaced at each successful read, read in
 * place of the server without the network. A JSON file in the app's folder.
 */
export interface KeptCopy<T> {
  /** When it was kept: an instant, ISO 8601. */
  savedAt: string;
  value: T;
}

export interface KeptCopyStore<T> {
  /** The copy of the server of the Réglages; `null` without one, or when it cannot be read. */
  read(): Promise<KeptCopy<T> | null>;
  /** Marks the start of a read of the server: what `keep` is given with its answer. */
  startRead(): number;
  /**
   * Keeps `value`, read by the read `started`, in place of the copy — unless the copy in place came
   * from a read started later: the copy never goes back. Never fails.
   */
  keep(started: number, value: T): Promise<void>;
}

export interface KeptCopyDeps {
  /** Where the copy lives; its temporary twin is next to it (`<name>.tmp`). */
  file: () => File;
  /** The address of the server of the Réglages, `null` without Réglages. */
  server: () => string | null;
  now?: () => Date;
}

interface KeptCopyFormat<T> {
  /** The version of the file: a file of another version is not read. */
  version: number;
  /** The name of the value in the file (`week`, `list`). */
  field: string;
  /** The value as written, read by the shared schema: a damaged file is no copy at all. */
  schema: z.ZodType<T>;
}

/**
 * The copy, in `file`: written whole to a temporary file first, then moved in its place, so that an
 * app killed while it writes leaves the previous copy, and the temporary file is read when the copy
 * is missing. The writes follow one another in their order. `server` is the address of the
 * Réglages (never the access code): a copy of another server is no copy.
 */
export function createKeptCopy<T>(
  { version, field, schema }: KeptCopyFormat<T>,
  { file, server, now = () => new Date() }: KeptCopyDeps,
): KeptCopyStore<T> {
  /** The head of the file; the value, under `field`, is read by `schema`. */
  const headSchema = z.object({
    version: z.literal(version),
    server: z.string(),
    savedAt: z.iso.datetime(),
  });
  let last: Promise<unknown> = Promise.resolve();
  let reads = 0;
  /** The start of the read the copy in place came from, in this run of the app. */
  let kept = 0;

  function temporary(target: File): File {
    return new File(`${target.uri}.tmp`);
  }

  async function readFile(target: File, address: string): Promise<KeptCopy<T> | null> {
    try {
      if (!target.exists) return null;
      const raw: unknown = JSON.parse(await target.text());
      const head = headSchema.safeParse(raw);
      if (!head.success || head.data.server !== address) return null;
      const value = schema.safeParse((raw as Record<string, unknown>)[field]);
      return value.success ? { savedAt: head.data.savedAt, value: value.data } : null;
    } catch {
      return null;
    }
  }

  async function read(): Promise<KeptCopy<T> | null> {
    try {
      const address = server();
      if (address === null) return null;
      const target = file();
      const copy = await readFile(target, address);
      if (copy !== null || target.exists) return copy;
      return await readFile(temporary(target), address);
    } catch {
      return null;
    }
  }

  async function write(started: number, value: T): Promise<void> {
    if (started <= kept) return;
    try {
      const address = server();
      if (address === null) return;
      const content = { version, server: address, savedAt: now().toISOString(), [field]: value };
      const target = file();
      const draft = temporary(target);
      await draft.write(JSON.stringify(content));
      await draft.move(target, { overwrite: true });
      kept = started;
    } catch {
      // Out of reach (a full disk, say): the copy stays as it was, the screen as it is.
    }
  }

  return {
    async read() {
      await last;
      return read();
    },
    startRead() {
      reads += 1;
      return reads;
    },
    keep(started, value) {
      const next = last.then(() => write(started, value));
      last = next;
      return next;
    },
  };
}
