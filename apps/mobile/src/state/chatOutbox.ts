import { Directory, File, Paths } from 'expo-file-system';
import { z } from 'zod';

import { useSettingsStore } from '../settings/store';

/**
 * The messages to Murphy written without the network (#463, part D), kept on the phone until they
 * leave: one file per conversation in a folder of the app, tied to the server of the Réglages
 * like the copy of the week, written whole to a temporary file first. A message with photos or
 * documents never comes here: it stays « Non envoyé » with « Réessayer ».
 */

/** A message waiting. */
export interface WaitingMessage {
  /** Its own id, on the phone only. */
  id: string;
  text: string;
  /**
   * The last message of the server shown when it was written, `null` in a conversation then
   * empty: what the server holds after it may be this very message (`savedWaiting`).
   */
  afterId: string | null;
  /** When it was written, ISO 8601: the messages leave in this order. */
  at: string;
  /** When it was last sent again, ISO 8601; absent before. */
  triedAt?: string | undefined;
  /** Said aloud in the hands-free mode: Murphy answers short (#415). */
  spoken?: boolean | undefined;
}

let ids = 0;

/** A new id for a message waiting, on the phone only. */
export function newWaitingId(): string {
  ids += 1;
  return `${Date.now().toString(36)}-${String(ids)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * The discussions asked without the network (« Remplacer un exercice »): each one a conversation
 * to create, then its first message.
 */
export const NEW_DISCUSSIONS = 'new';

export interface ChatOutbox {
  /** The messages waiting in this conversation, oldest first; none when unreadable. */
  list(conversationId: string): Promise<WaitingMessage[]>;
  /** Keeps one more, last. Never fails: a message that cannot be kept waits in memory only. */
  add(conversationId: string, message: WaitingMessage): Promise<void>;
  /** Takes one away: sent, found on the server, cancelled, or no longer waiting. */
  remove(conversationId: string, id: string): Promise<void>;
  /** The conversations with messages waiting, `NEW_DISCUSSIONS` left out. */
  conversations(): Promise<string[]>;
  /** Whether a send of the messages waiting holds this conversation (`hold`). */
  busy(conversationId: string): boolean;
  /** Holds the conversation for a send: `false` when one already holds it. */
  hold(conversationId: string): boolean;
  release(conversationId: string): void;
}

export interface ChatOutboxDeps {
  directory: () => Directory;
  /** The address of the server of the Réglages, `null` without Réglages. */
  server: () => string | null;
}

/** The version of the files: a file of another version is not read. */
const VERSION = 1;

const waitingSchema = z.object({
  id: z.string(),
  text: z.string(),
  afterId: z.string().nullable(),
  at: z.string(),
  triedAt: z.string().optional(),
  spoken: z.boolean().optional(),
});

const fileSchema = z.object({
  version: z.literal(VERSION),
  server: z.string(),
  messages: z.array(waitingSchema),
});

/** A conversation id, or `NEW_DISCUSSIONS`: the only names the folder's files are built from. */
const NAME = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|new)$/u;

/** The file of a conversation, or its temporary twin. */
const OWN_FILE =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json(?:\.tmp)?$/u;

/** The messages kept with `message`, last, or in its place when kept already (waiting again). */
function withMessage(kept: readonly WaitingMessage[], message: WaitingMessage): WaitingMessage[] {
  return kept.some((one) => one.id === message.id)
    ? kept.map((one) => (one.id === message.id ? message : one))
    : [...kept, message];
}

/** The holds of the sends, shared by the outboxes of one run of the app. */
function holds(): Pick<ChatOutbox, 'busy' | 'hold' | 'release'> {
  const held = new Set<string>();
  return {
    busy: (conversationId) => held.has(conversationId),
    hold(conversationId) {
      if (held.has(conversationId)) return false;
      held.add(conversationId);
      return true;
    },
    release(conversationId) {
      held.delete(conversationId);
    },
  };
}

export function createChatOutbox({ directory, server }: ChatOutboxDeps): ChatOutbox {
  /** The writes, one after the other, each reading what the previous one wrote. */
  let line: Promise<unknown> = Promise.resolve();

  function inLine<T>(step: () => Promise<T>): Promise<T> {
    const run = line.then(step);
    line = run.catch(() => undefined);
    return run;
  }

  function fileOf(conversationId: string): File {
    return new File(directory(), `${conversationId}.json`);
  }

  async function readFile(file: File, address: string): Promise<WaitingMessage[] | null> {
    try {
      if (!file.exists) return null;
      const parsed = fileSchema.safeParse(JSON.parse(await file.text()));
      return parsed.success && parsed.data.server === address ? parsed.data.messages : null;
    } catch {
      return null;
    }
  }

  async function read(conversationId: string): Promise<WaitingMessage[]> {
    try {
      const address = server();
      if (address === null || !NAME.test(conversationId)) return [];
      const target = fileOf(conversationId);
      const kept = await readFile(target, address);
      if (kept !== null || target.exists) return kept ?? [];
      return (await readFile(new File(`${target.uri}.tmp`), address)) ?? [];
    } catch {
      return [];
    }
  }

  /** Writes the messages of `conversationId` as `change` makes them from those kept. */
  function rewrite(
    conversationId: string,
    change: (kept: WaitingMessage[]) => WaitingMessage[],
  ): Promise<void> {
    return inLine(async () => {
      try {
        const address = server();
        if (address === null || !NAME.test(conversationId)) return;
        const messages = change(await read(conversationId));
        directory().create({ idempotent: true, intermediates: true });
        const target = fileOf(conversationId);
        const draft = new File(`${target.uri}.tmp`);
        await draft.write(JSON.stringify({ version: VERSION, server: address, messages }));
        await draft.move(target, { overwrite: true });
      } catch {
        // A file that cannot be written: the messages wait in memory, as before #463.
      }
    });
  }

  return {
    list: (conversationId) => inLine(() => read(conversationId)),
    add: (conversationId, message) => rewrite(conversationId, (kept) => withMessage(kept, message)),
    remove: (conversationId, id) =>
      rewrite(conversationId, (kept) => kept.filter((one) => one.id !== id)),
    conversations: () =>
      inLine(async () => {
        try {
          const folder = directory();
          if (!folder.exists) return [];
          const names = new Set(
            folder.list().flatMap((entry) => {
              const id = entry instanceof File ? OWN_FILE.exec(entry.name)?.[1] : undefined;
              return id === undefined ? [] : [id];
            }),
          );
          const waiting = await Promise.all(
            [...names].map(async (id) => ((await read(id)).length > 0 ? [id] : [])),
          );
          return waiting.flat();
        } catch {
          return [];
        }
      }),
    ...holds(),
  };
}

/** Messages waiting in memory only: the store of the tests, which keeps no file. */
export function memoryChatOutbox(): ChatOutbox {
  const kept = new Map<string, WaitingMessage[]>();
  return {
    list: (conversationId) => Promise.resolve([...(kept.get(conversationId) ?? [])]),
    add(conversationId, message) {
      kept.set(conversationId, withMessage(kept.get(conversationId) ?? [], message));
      return Promise.resolve();
    },
    remove(conversationId, id) {
      kept.set(
        conversationId,
        (kept.get(conversationId) ?? []).filter((one) => one.id !== id),
      );
      return Promise.resolve();
    },
    conversations: () =>
      Promise.resolve(
        [...kept].flatMap(([id, messages]) =>
          id !== NEW_DISCUSSIONS && messages.length > 0 ? [id] : [],
        ),
      ),
    ...holds(),
  };
}

/** A message as the server holds it, as far as `savedWaiting` reads it. */
export interface HeldMessage {
  id: string;
  role: string;
  content: string;
  createdAt: string;
  photos?: readonly unknown[] | undefined;
  documents?: readonly unknown[] | undefined;
}

/** How far the clock of the phone may be from the server's (`savedWaiting`). */
const CLOCK_MARGIN_MS = 5_000;

/** How long after a send again its copy may be made: the delay of the connection, at most. */
const TRY_WINDOW_MS = 30_000;

/**
 * The messages waiting the server already holds, by id: sent once before the network went, their
 * answer lost. Each one is looked for after its place (`afterId`) among the messages of the
 * owner, with the same text, neither known before (`known`: shown already, sent from this phone)
 * nor taken by an earlier one, and created when it was sent: before it began to wait (`at`), or
 * while it was last sent again (`triedAt`), give or take the clock. The same text written at
 * another time comes from elsewhere. A place gone from the server: sent again rather than lost.
 */
export function savedWaiting(
  messages: readonly HeldMessage[],
  waiting: readonly WaitingMessage[],
  known: ReadonlySet<string>,
): Set<string> {
  const ids = messages.map((message) => message.id);
  const taken = new Set(known);
  const saved = new Set<string>();
  for (const one of waiting) {
    const place = one.afterId === null ? 0 : ids.indexOf(one.afterId) + 1;
    if (place === 0 && one.afterId !== null) continue;
    const waited = Date.parse(one.at) + CLOCK_MARGIN_MS;
    const tried = one.triedAt === undefined ? Number.NaN : Date.parse(one.triedAt);
    const sentThen = (created: number) =>
      created <= waited || (created >= tried - CLOCK_MARGIN_MS && created <= tried + TRY_WINDOW_MS);
    const copy = messages
      .slice(place)
      .find(
        (message) =>
          message.role === 'user' &&
          !taken.has(message.id) &&
          message.content === one.text &&
          sentThen(Date.parse(message.createdAt)) &&
          (message.photos ?? []).length === 0 &&
          (message.documents ?? []).length === 0,
      );
    if (copy === undefined) continue;
    taken.add(copy.id);
    saved.add(one.id);
  }
  return saved;
}

/** The folder of the messages waiting, in the app's documents (not the cache). */
function chatOutboxDirectory(): Directory {
  return new Directory(Paths.document, 'chat-waiting');
}

/** The app's messages waiting, tied to the server of the Réglages. */
export const chatOutbox = createChatOutbox({
  directory: chatOutboxDirectory,
  server: () => useSettingsStore.getState().settings?.serverUrl ?? null,
});
