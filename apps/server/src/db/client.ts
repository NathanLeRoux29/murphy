import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createActionStore, type ActionStore } from './actions';
import { createBriefingStore, type BriefingStore } from './briefing';
import { createConversationStore, type ConversationStore } from './conversations';
import { createDocumentStore, type DocumentStore } from './documents';
import { createExerciseStore, type ExerciseStore } from './exercises';
import { createGreetingStore, type GreetingStore } from './greetings';
import { createGoogleConnectionStore, type GoogleConnectionStore } from './googleConnection';
import { createListStore, type ListStore } from './lists';
import { createMailAlertStore, type MailAlertStore } from './mailAlerts';
import { createMealStore, type MealStore } from './meals';
import { createMcpStore, type McpStore } from './mcp';
import { createMemoryStore, type MemoryStore } from './memory';
import {
  createReminderStore,
  createTimerStore,
  type ReminderStore,
  type TimerStore,
} from './reminders';
import { createMessageStore, type MessageStore } from './messages';
import { createPantryStore, type PantryStore } from './pantry';
import { createPhotoStore, type PhotoStore } from './photos';
import { createRecipeStore, type RecipeStore } from './recipes';
import * as schema from './schema';
import { createSettingStore, type SettingStore } from './settings';
import { createTrainingProgramStore, type TrainingProgramStore } from './training';
import { createTrainingPainStore, type TrainingPainStore } from './trainingPains';
import { createTrainingProfileStore, type TrainingProfileStore } from './trainingProfile';
import { createTrainingStart, type TrainingStart } from './trainingStart';
import { createTrainingCardStore, type TrainingCardStore } from './trainingCards';
import { createTrainingTurnStore, type TrainingTurnStore } from './trainingTurns';

export type DrizzleDb = BetterSQLite3Database<typeof schema>;

export interface Db {
  conversations: ConversationStore;
  messages: MessageStore;
  /** The memory card, and what Murphy did to it during each reply. */
  memory: MemoryStore;
  /** The reminders Murphy keeps for the owner, and the timers he launched. */
  reminders: ReminderStore;
  timers: TimerStore;
  /** The actions Murphy proposed to the owner, `MAX_ACTIONS_PER_REPLY` at most per reply. */
  actions: ActionStore;
  /** The photos the owner sent; their files are the caller's (see `photos/files.ts`). */
  photos: PhotoStore;
  /** The documents the owner sent, and their text; their files are the caller's. */
  documents: DocumentStore;
  settings: SettingStore;
  /** The connection to the owner's Google Calendar, one at most. */
  googleConnection: GoogleConnectionStore;
  /** The greeting batches Murphy prepared, two days at most. */
  greetings: GreetingStore;
  /** The lists of the owner, and their items. */
  lists: ListStore;
  /** The notebook of recipes; the files of their photos are the caller's (`recipes/photos.ts`). */
  recipes: RecipeStore;
  /** The week of meals (#598): the slots of each day, their leftovers, and their settings. */
  meals: MealStore;
  /** The stock of the fridge, the freezer and the cupboard (#617), and what the checks of « Courses » added to it. */
  pantry: PantryStore;
  /** The catalog of exercises, filled by `exercises:import`. */
  exercises: ExerciseStore;
  /** The conversation of each day's morning briefing. */
  briefing: BriefingStore;
  /**
   * The reading of the inbox, the judgement of each new mail, and the alerts of the important ones
   * with the batches the phone took (#440).
   */
  mailAlerts: MailAlertStore;
  /** The MCP servers the owner added, and the catalog of their tools (step 8c). */
  mcp: McpStore;
  /**
   * The training: the profile, the pains followed, the programs and their sessions, and what was
   * done of them. The pains and the feelings are health data: never in a journal nor an error.
   */
  training: TrainingProfileStore &
    TrainingPainStore &
    TrainingProgramStore &
    TrainingCardStore &
    TrainingTurnStore &
    TrainingStart;
  /** The clock every store was built on: the one a service reads, never a second clock. */
  now(): number;
  /**
   * Runs `fn` in one transaction: every store write inside it is kept, or none
   * if it throws (the error is rethrown). `fn` must be synchronous.
   */
  transaction<T>(fn: () => T): T;
  close(): void;
}

/** The migrations folder is missing or holds invalid migrations. */
export class MigrationsError extends Error {
  constructor(migrationsFolder: string) {
    super(`Migrations introuvables ou invalides dans ${migrationsFolder}`);
    this.name = 'MigrationsError';
  }
}

export interface CreateDbOptions {
  /** Folder of generated SQL migrations. Supplied by the caller: a path computed here would break once bundled. */
  migrationsFolder: string;
  now?: () => number;
  newId?: () => string;
  /**
   * Whether the work a hard stop of the server left running (tool bubbles, actions) is ended at
   * once; `true` by default. A command opened beside the running server (`google:connect`) passes
   * `false`: that work belongs to the server, still running.
   */
  recoverInterrupted?: boolean;
}

/** A missing file is skipped: SQLite removes the -wal and -shm files when a connection closes. */
function chmodIfPresent(file: string, mode: number): void {
  try {
    fs.chmodSync(file, mode);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function createDb(dbPath: string, options: CreateDbOptions): Db {
  const now = options.now ?? Date.now;
  const newId = options.newId ?? randomUUID;
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  }
  const sqlite = new Database(dbPath);
  if (dbPath !== ':memory:') {
    fs.chmodSync(dbPath, 0o600);
    // SQLite creates the -wal and -shm files with the mode of the base, but keeps those a hard
    // stop left behind as they are: they hold recent writes, so they get the same mode. They lie
    // next to the real file when DB_PATH is a symbolic link.
    const realPath = fs.realpathSync(dbPath);
    for (const file of [`${realPath}-wal`, `${realPath}-shm`]) chmodIfPresent(file, 0o600);
  }
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  // Deleted content is overwritten: an erased fact or conversation does not stay in the file.
  sqlite.pragma('secure_delete = ON');
  const db = drizzle(sqlite, { schema });
  try {
    migrate(db, { migrationsFolder: options.migrationsFolder });
  } catch {
    sqlite.close();
    // No `cause`: driver errors can embed SQL. The folder belongs to the deployment.
    throw new MigrationsError(options.migrationsFolder);
  }
  /**
   * Once text is erased: the deleted pages, overwritten by `secure_delete`, are copied into the
   * file and the write-ahead log is emptied, so that the text stays in neither while the server
   * runs. Inside a transaction it waits for the commit of the outermost one (`transaction`):
   * nothing is committed yet. Only `transaction` runs it on its commit: an erasure asked inside a
   * transaction opened otherwise (a store's own `db.transaction` of the driver wrapping other
   * stores) stays pending until the next transaction `transaction` wraps, or the next erasure
   * outside any. To wrap several stores
   * in one transaction, always go through `transaction`, never a transaction of the driver.
   */
  let erasePending = false;
  const afterErase = () => {
    if (sqlite.inTransaction) {
      erasePending = true;
      return;
    }
    erasePending = false;
    sqlite.pragma('wal_checkpoint(TRUNCATE)');
  };
  const greetings = createGreetingStore(db, now, newId);
  const memory = createMemoryStore(db, now, newId, () => {
    // The card lost a fact or was cleared: a greeting may come from the fact that is gone.
    greetings.forgetAll();
    afterErase();
  });
  const actions = createActionStore(db, now, newId);
  const reminders = createReminderStore(db, now, newId);
  const timers = createTimerStore(db, now, newId);
  const photos = createPhotoStore(db, now, newId);
  const documents = createDocumentStore(db, now, newId, afterErase);
  const messages = createMessageStore(db, now, newId, { memory, actions, photos, documents });
  // No reply runs yet: a tool bubble still running was cut short by a hard stop of the server,
  // and so was an action still being carried out.
  if (options.recoverInterrupted ?? true) {
    messages.cancelRunningActivity();
    actions.failRunning();
  }
  // The stores' own transactions become savepoints inside this one. An erasure inside waits for
  // its commit; rolled back, nothing was erased.
  const transaction = <T>(fn: () => T): T => {
    if (sqlite.inTransaction) return sqlite.transaction(fn)();
    let result: T;
    try {
      result = sqlite.transaction(fn)();
    } catch (error) {
      erasePending = false;
      throw error;
    }
    if (erasePending) afterErase();
    return result;
  };
  const trainingProfile = createTrainingProfileStore(db, now, afterErase);
  const trainingPains = createTrainingPainStore(db, now, newId, afterErase);
  const trainingPrograms = createTrainingProgramStore(db, now, newId, afterErase);
  return {
    conversations: createConversationStore(db, now, newId, afterErase),
    messages,
    memory,
    actions,
    reminders,
    timers,
    photos,
    documents,
    settings: createSettingStore(db),
    googleConnection: createGoogleConnectionStore(db, now, afterErase),
    greetings,
    lists: createListStore(db, now, newId, afterErase),
    recipes: createRecipeStore(db, now, newId, afterErase),
    meals: createMealStore(db, now, newId, afterErase),
    pantry: createPantryStore(db, now, newId, afterErase),
    exercises: createExerciseStore(db),
    briefing: createBriefingStore(db, now, newId),
    mailAlerts: createMailAlertStore(db, now, newId, afterErase),
    mcp: createMcpStore(db, now, newId, afterErase),
    training: {
      ...trainingProfile,
      ...trainingPains,
      ...trainingPrograms,
      ...createTrainingCardStore(db, now),
      ...createTrainingTurnStore(db, now, newId),
      ...createTrainingStart({
        profile: trainingProfile,
        pains: trainingPains,
        programs: trainingPrograms,
        transaction,
      }),
    },
    now,
    transaction,
    close: () => {
      sqlite.close();
    },
  };
}
