import { GREETING_PERIODS } from '@murphy/shared';
import { sql } from 'drizzle-orm';
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

/**
 * A list of the owner (« Courses »), named by the owner. The name is unique without its case nor
 * its accents: `name_key` holds it lowercased and diacritics-free, while `name` keeps what the
 * owner typed. Removing the list removes its items (`list_items`) with it.
 */
export const lists = sqliteTable(
  'lists',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    /** The name lowercased and without its accents: the uniqueness of the names is this one. */
    nameKey: text('name_key').notNull(),
    /**
     * The fixed list « À faire » (#457): never renamed nor removed, the only list the briefing
     * reads. One list at most carries it, and the migration that brought it made it (0028).
     */
    fixed: integer('fixed', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('lists_name_key_unique').on(table.nameKey),
    uniqueIndex('lists_fixed_unique')
      .on(table.fixed)
      .where(sql`${table.fixed} = 1`),
  ],
);

/**
 * An item of a list (« Du lait »), to do or checked. Every write that moves an item gives it the
 * position just past the last one of the list: the to-do ones stand in `position` order, and so do
 * the checked ones, the most recently checked first (checking raises the position). A position is
 * unique within the list, and the order is the only thing that reads it.
 */
export const listItems = sqliteTable(
  'list_items',
  {
    id: text('id').primaryKey(),
    listId: text('list_id')
      .notNull()
      .references(() => lists.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    checked: integer('checked', { mode: 'boolean' }).notNull().default(false),
    position: integer('position').notNull(),
    /** When the item was checked, `null` while it is still to do. */
    checkedAt: integer('checked_at'),
    /** The aisle of a shop it is found in (`AISLES`), `null` without one (#598). */
    aisle: text('aisle'),
  },
  (table) => [
    unique('list_items_list_id_position_unique').on(table.listId, table.position),
    index('list_items_list_id_idx').on(table.listId),
    check(
      'list_items_checked_at_check',
      sql`(${table.checked} = 1 AND ${table.checkedAt} IS NOT NULL) OR (${table.checked} = 0 AND ${table.checkedAt} IS NULL)`,
    ),
    check(
      'list_items_aisle_check',
      sql`${table.aisle} IS NULL OR ${table.aisle} IN ('produce', 'butcher', 'fish', 'dairy', 'bakery', 'grocery', 'frozen', 'drinks', 'hygiene', 'home')`,
    ),
  ],
);

/**
 * A recipe of the owner's notebook (#582), 500 at most. Its ingredients and its steps lie in
 * `recipe_ingredients` and `recipe_steps`, removed with it. `search_key` holds the title and the
 * names of the ingredients folded (`recipeSearchKey`), one per line, for the search without case
 * nor accents; it is written again with them. `photo` is the name of the file of the photo of the
 * dish in the folder of the recipes, drawn at random, its extension telling its type.
 */
export const recipes = sqliteTable(
  'recipes',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    servings: integer('servings').notNull(),
    prepMinutes: integer('prep_minutes'),
    cookMinutes: integer('cook_minutes'),
    category: text('category').notNull(),
    sourceKind: text('source_kind').notNull(),
    sourceUrl: text('source_url'),
    sourceSite: text('source_site'),
    photo: text('photo'),
    rating: integer('rating'),
    again: integer('again', { mode: 'boolean' }).notNull().default(false),
    note: text('note'),
    searchKey: text('search_key').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    /** The last time it was cooked (« Terminé »), `null` before. */
    cookedAt: integer('cooked_at'),
  },
  (table) => [
    uniqueIndex('recipes_photo_unique').on(table.photo),
    check(
      'recipes_category_check',
      sql`${table.category} IN ('starter', 'main', 'dessert', 'breakfast', 'drink', 'other')`,
    ),
    check(
      'recipes_source_check',
      sql`(${table.sourceKind} = 'link' AND ${table.sourceUrl} IS NOT NULL AND ${table.sourceSite} IS NOT NULL) OR (${table.sourceKind} IN ('murphy', 'photo', 'manual') AND ${table.sourceUrl} IS NULL AND ${table.sourceSite} IS NULL)`,
    ),
    check('recipes_rating_check', sql`${table.rating} IS NULL OR ${table.rating} BETWEEN 1 AND 5`),
  ],
);

/** An ingredient of a recipe, at its place (from 0). */
export const recipeIngredients = sqliteTable(
  'recipe_ingredients',
  {
    recipeId: text('recipe_id')
      .notNull()
      .references(() => recipes.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    quantity: real('quantity'),
    unit: text('unit'),
    name: text('name').notNull(),
    detail: text('detail'),
  },
  (table) => [primaryKey({ columns: [table.recipeId, table.position] })],
);

/** A step of a recipe, at its place (from 0), and the duration of its timer. */
export const recipeSteps = sqliteTable(
  'recipe_steps',
  {
    recipeId: text('recipe_id')
      .notNull()
      .references(() => recipes.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    text: text('text').notNull(),
    durationSeconds: integer('duration_seconds'),
  },
  (table) => [primaryKey({ columns: [table.recipeId, table.position] })],
);

/**
 * A filled slot of the week of meals (#598), lunch or dinner of a day `YYYY-MM-DD` (the server's
 * time zone): a recipe of the notebook for some servings, a text (« Resto »), or the leftovers of
 * another slot for some servings — exactly one of them. Leftovers add their servings to the
 * `leftover_servings` of the slot they come from, a recipe alone; they go with it (cascade). A
 * recipe removed from the notebook leaves its title as the text of its slots first (`recipes`
 * store), the reference never dangling. The slots older than `MEAL_HISTORY_DAYS` are erased at the
 * start of the server.
 */
export const mealSlots = sqliteTable(
  'meal_slots',
  {
    id: text('id').primaryKey(),
    date: text('date').notNull(),
    meal: text('meal').notNull(),
    recipeId: text('recipe_id').references(() => recipes.id),
    text: text('text'),
    leftoversOf: text('leftovers_of').references((): AnySQLiteColumn => mealSlots.id, {
      onDelete: 'cascade',
    }),
    /** The servings of a recipe or of leftovers, `null` for a text. */
    servings: integer('servings'),
    leftoverServings: integer('leftover_servings').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    unique('meal_slots_date_meal_unique').on(table.date, table.meal),
    index('meal_slots_recipe_id_idx').on(table.recipeId),
    index('meal_slots_leftovers_of_idx').on(table.leftoversOf),
    check('meal_slots_meal_check', sql`${table.meal} IN ('lunch', 'dinner')`),
    check(
      'meal_slots_content_check',
      sql`(${table.recipeId} IS NOT NULL) + (${table.text} IS NOT NULL) + (${table.leftoversOf} IS NOT NULL) = 1`,
    ),
    check(
      'meal_slots_servings_check',
      sql`(${table.text} IS NOT NULL AND ${table.servings} IS NULL) OR (${table.text} IS NULL AND ${table.servings} IS NOT NULL AND ${table.servings} BETWEEN 1 AND 50)`,
    ),
    check(
      'meal_slots_leftover_servings_check',
      sql`${table.leftoverServings} BETWEEN 0 AND 50 AND (${table.recipeId} IS NOT NULL OR ${table.leftoverServings} = 0)`,
    ),
  ],
);

/**
 * The settings of the meals (#598), one row at most (`id` 1): the notification « Je te prépare la
 * semaine ? » (a day, 1 for Monday to 7 for Sunday, and an hour `HH:mm`), the one before cooking
 * (an hour), and the servings a slot gets by default. Without a row, the settings by default.
 */
export const mealSettings = sqliteTable(
  'meal_settings',
  {
    id: integer('id').primaryKey(),
    prepareWeekEnabled: integer('prepare_week_enabled', { mode: 'boolean' }).notNull(),
    prepareWeekDay: integer('prepare_week_day').notNull(),
    prepareWeekTime: text('prepare_week_time').notNull(),
    beforeCookingEnabled: integer('before_cooking_enabled', { mode: 'boolean' }).notNull(),
    beforeCookingTime: text('before_cooking_time').notNull(),
    defaultServings: integer('default_servings').notNull(),
  },
  (table) => [
    check('meal_settings_single_check', sql`${table.id} = 1`),
    check('meal_settings_day_check', sql`${table.prepareWeekDay} BETWEEN 1 AND 7`),
    check('meal_settings_servings_check', sql`${table.defaultServings} BETWEEN 1 AND 50`),
  ],
);

/**
 * A product of the stock (#617): in the fridge, the freezer or the cupboard, with a quantity and a
 * unit or neither (a unit never without a quantity), and the day it expires (`YYYY-MM-DD`) or
 * `null`. 500 at most (`MAX_PANTRY_ITEMS`).
 */
export const pantryItems = sqliteTable(
  'pantry_items',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    quantity: real('quantity'),
    unit: text('unit'),
    place: text('place').notNull(),
    expiresOn: text('expires_on'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('pantry_items_place_idx').on(table.place),
    check('pantry_items_place_check', sql`${table.place} IN ('fridge', 'freezer', 'pantry')`),
    check(
      'pantry_items_quantity_check',
      sql`(${table.quantity} IS NULL OR ${table.quantity} > 0) AND (${table.unit} IS NULL OR ${table.quantity} IS NOT NULL)`,
    ),
  ],
);

/**
 * What a check of an item of « Courses » added to the stock (#617): the product, and the quantity
 * and the unit added (`null` for a product added without a quantity). An uncheck takes back what
 * it says from the product, then erases it. The link goes with the item (removed, or the checked
 * ones emptied: the product stays) and with the product.
 */
export const pantryListLinks = sqliteTable(
  'pantry_list_links',
  {
    listItemId: text('list_item_id')
      .primaryKey()
      .references(() => listItems.id, { onDelete: 'cascade' }),
    pantryItemId: text('pantry_item_id')
      .notNull()
      .references(() => pantryItems.id, { onDelete: 'cascade' }),
    quantity: real('quantity'),
    unit: text('unit'),
  },
  (table) => [index('pantry_list_links_pantry_item_id_idx').on(table.pantryItemId)],
);

export const conversations = sqliteTable(
  'conversations',
  {
    id: text('id').primaryKey(),
    title: text('title'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [index('conversations_updated_at_idx').on(table.updatedAt)],
);

/**
 * The messages of the conversations. The index of the search in the earlier conversations, the
 * FTS5 table `messages_fts`, its map `messages_fts_map` and the triggers that keep them in step,
 * live in the SQL migration `drizzle/0004_messages_search.sql`, out of this schema: they read
 * `messages.content`, `id`, `conversation_id` and `created_at`, and a change to these columns
 * must change them too.
 */
export const messages = sqliteTable(
  'messages',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['user', 'assistant'] }).notNull(),
    content: text('content').notNull(),
    status: text('status', { enum: ['complete', 'interrupted', 'error'] }).notNull(),
    createdAt: integer('created_at').notNull(),
    seq: integer('seq').notNull(),
    /** JSON list of the tool bubbles of a reply, in order; null for a message without any tool call. */
    activity: text('activity'),
    /**
     * JSON list of the sources a reply cites, numbered as its text shows them; null for a message
     * that cites none.
     */
    sources: text('sources'),
    /**
     * The instruction of the server a reply answers, for a turn the app launched (#333): the model
     * reads it as the turn ahead of the reply, the app never sees it. Null for any other message.
     */
    prompt: text('prompt'),
  },
  (table) => [
    unique('messages_conversation_id_seq_unique').on(table.conversationId, table.seq),
    check('messages_role_check', sql`${table.role} IN ('user', 'assistant')`),
    check('messages_status_check', sql`${table.status} IN ('complete', 'interrupted', 'error')`),
  ],
);

/** The facts of the memory card, which Murphy reads with every message. */
export const memoryFacts = sqliteTable(
  'memory_facts',
  {
    id: text('id').primaryKey(),
    text: text('text').notNull(),
    origin: text('origin', { enum: ['said', 'inferred', 'manual'] }).notNull(),
    /** The conversation the fact was learned in; null for a fact added by hand, or once deleted. */
    conversationId: text('conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    /**
     * Grows with every write of the fact: an event keeps the revision it left, so that an undo
     * knows whether the fact changed since.
     */
    revision: integer('revision').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('memory_facts_created_at_idx').on(table.createdAt),
    check('memory_facts_origin_check', sql`${table.origin} IN ('said', 'inferred', 'manual')`),
  ],
);

/**
 * What Murphy did to the memory card during a reply: the line under the reply, shown again on
 * reload, and what an undo needs. Gone with the reply.
 */
export const memoryEvents = sqliteTable(
  'memory_events',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    /** The order of the events of a reply. */
    seq: integer('seq').notNull(),
    kind: text('kind', { enum: ['saved', 'updated', 'forgotten'] }).notNull(),
    /** No foreign key: the fact may be gone, forgotten or removed since. */
    factId: text('fact_id').notNull(),
    /** The fact as saved, updated to, or forgotten. */
    text: text('text').notNull(),
    /** Its origin as saved, updated to, or forgotten. */
    origin: text('origin', { enum: ['said', 'inferred', 'manual'] }).notNull(),
    /** For an update: the text and the origin before. */
    previous: text('previous'),
    previousOrigin: text('previous_origin', { enum: ['said', 'inferred', 'manual'] }),
    /** For a fact forgotten to make room for a new one: `make_room`, and the new fact. */
    reason: text('reason', { enum: ['make_room'] }),
    replacedBy: text('replaced_by'),
    /** The revision of the fact the event left (saved, updated) or found (forgotten). */
    factRevision: integer('fact_revision').notNull(),
    /** For a forgotten fact, to put it back as it was: when and where it was learned. */
    factCreatedAt: integer('fact_created_at'),
    factConversationId: text('fact_conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    undone: integer('undone', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    unique('memory_events_message_id_seq_unique').on(table.messageId, table.seq),
    index('memory_events_fact_id_idx').on(table.factId),
    // The event that forgot a fact to make room for another, found from the new fact (#527).
    index('memory_events_replaced_by_idx').on(table.replacedBy),
    check('memory_events_kind_check', sql`${table.kind} IN ('saved', 'updated', 'forgotten')`),
    check(
      'memory_events_origin_check',
      sql`${table.origin} IN ('said', 'inferred', 'manual') AND (${table.previousOrigin} IS NULL OR ${table.previousOrigin} IN ('said', 'inferred', 'manual'))`,
    ),
    check(
      'memory_events_reason_check',
      sql`${table.reason} IS NULL OR ${table.reason} = 'make_room'`,
    ),
  ],
);

/**
 * The actions Murphy proposed to the owner through a tool that writes, `MAX_ACTIONS_PER_REPLY` at
 * most per reply, in the order of `created_at`: each one a card under the reply, shown again on
 * reload, and what confirming carries out. Gone with the reply.
 */
export const actions = sqliteTable(
  'actions',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    /** The tool that carries the action out. */
    tool: text('tool').notNull(),
    state: text('state', {
      enum: ['pending', 'running', 'done', 'failed', 'cancelled'],
    }).notNull(),
    /** JSON object of the arguments, as the tool's schema validated them. */
    args: text('args').notNull(),
    /** JSON of the card built from them: `{ title, detail }`. */
    proposal: text('proposal').notNull(),
    /** JSON of the result of an action done, `{ label, url? }`; null otherwise. */
    result: text('result'),
    /**
     * Why an action `failed` failed, as its tool said it: `outage`, `disconnected`, `changed`,
     * `gone` or `refused`; null for any other state, and for a failure without a reason. Cleared
     * when the action is started again — never the case of `refused`, which is only cancelled.
     */
    failure: text('failure', {
      enum: ['outage', 'disconnected', 'changed', 'gone', 'refused'],
    }),
    /**
     * Why the service refused a `failed` action of the reason `refused`: `sending_limit`,
     * `address` or `other`; null otherwise. Cleared with the reason.
     */
    refusal: text('refusal', { enum: ['sending_limit', 'address', 'other'] }),
    /**
     * Whether part of what a `failed` action does is already in place (a run cut short after its
     * first write): the app says so, and confirming again finishes the work. Cleared when the
     * action is started again, cancelled, or reviewed.
     */
    halfDone: integer('half_done', { mode: 'boolean' }),
    /**
     * What the service answered to a `failed` action of a tool of a service (MCP): its error, 300
     * characters at most, control characters taken out; null otherwise. Cleared with the reason.
     */
    serviceError: text('service_error'),
    /**
     * JSON of what the model reads of the result of a `done` action of a tool of a service (MCP),
     * `{ untrustedService, untrustedTool, untrustedText, cut? }`, bounded and neutralized; null
     * otherwise. Never sent to the app: the model reads it in the history (#499).
     */
    modelResult: text('model_result'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('actions_message_id_idx').on(table.messageId),
    check(
      'actions_state_check',
      sql`${table.state} IN ('pending', 'running', 'done', 'failed', 'cancelled')`,
    ),
    check(
      'actions_failure_check',
      sql`${table.failure} IS NULL OR ${table.failure} IN ('outage', 'disconnected', 'changed', 'gone', 'refused')`,
    ),
    check(
      'actions_refusal_check',
      sql`${table.refusal} IS NULL OR ${table.refusal} IN ('sending_limit', 'address', 'other')`,
    ),
  ],
);

/**
 * The photos the owner sent: their file lives in the folder `<database>.photos/` next to the
 * database, named by the id. Attached to nothing until a message takes them; gone with that
 * message, and so with its conversation (the files are erased by the server, out of the database).
 */
export const photos = sqliteTable(
  'photos',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id').references(() => messages.id, { onDelete: 'cascade' }),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    /** The size of the stored file, metadata removed. */
    bytes: integer('bytes').notNull(),
    createdAt: integer('created_at').notNull(),
    /** Its place among the photos of its message, from 0, in the order sent; `null` until then. */
    position: integer('position'),
  },
  (table) => [index('photos_message_id_idx').on(table.messageId)],
);

/** The kinds of documents (`documentKindSchema`), as the base holds them. */
const DOCUMENT_KINDS = ['pdf', 'pdf-scanned', 'word', 'sheet', 'text'] as const;

/**
 * The documents the owner sent: their file lives in the folder `<database>.documents/` next to
 * the database, named by the id; their text, read when they came, in `document_parts`. Attached
 * to nothing until a message takes them; gone with that message, and so with its conversation
 * (the files are erased by the server, out of the database).
 */
export const documents = sqliteTable(
  'documents',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id').references(() => messages.id, { onDelete: 'cascade' }),
    /** The name of the file on the phone: shown, never used for a path. */
    name: text('name').notNull(),
    kind: text('kind', { enum: DOCUMENT_KINDS }).notNull(),
    /** The type the file is served with (`application/pdf`…), recognized by its content. */
    mediaType: text('media_type').notNull(),
    /** The size of the stored file. */
    bytes: integer('bytes').notNull(),
    /** A PDF's pages, those Word counted; null otherwise. */
    pages: integer('pages'),
    /** A workbook's sheets; null otherwise. */
    sheets: integer('sheets'),
    createdAt: integer('created_at').notNull(),
    /** Its place among the attachments of its message, from 0; `null` until attached. */
    position: integer('position'),
  },
  (table) => [
    index('documents_message_id_idx').on(table.messageId),
    check(
      'documents_kind_check',
      sql`${table.kind} IN ('pdf', 'pdf-scanned', 'word', 'sheet', 'text')`,
    ),
  ],
);

/**
 * The text of the documents, part by part: a page of a PDF, a sheet of a workbook (its name as
 * `title`), the whole text of the others. The index of the search in the documents, the FTS5
 * table `document_parts_fts` and its triggers, lives in the SQL migration
 * `drizzle/0023_documents.sql`, out of this schema: it reads `id`, `title` and `text`, and a
 * change to these columns must change it too. `id` is the rowid of the index: an INTEGER PRIMARY
 * KEY, which VACUUM keeps.
 */
export const documentParts = sqliteTable(
  'document_parts',
  {
    id: integer('id').primaryKey(),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    /** The page (from 1), the sheet (from 1), or 1. */
    position: integer('position').notNull(),
    title: text('title'),
    text: text('text').notNull(),
  },
  (table) => [
    uniqueIndex('document_parts_document_id_position_unique').on(table.documentId, table.position),
  ],
);

/**
 * The first pages of a scanned PDF (`pdf-scanned`), rendered as JPEG pictures to be read as
 * photos: their files live next to the document's, in the documents folder, named
 * `<document id>.<position>.jpg`; gone with the document (the files erased by the server).
 */
export const documentPageImages = sqliteTable(
  'document_page_images',
  {
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    /** The page (from 1). */
    position: integer('position').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    /** The size of its JPEG. */
    bytes: integer('bytes').notNull(),
  },
  (table) => [primaryKey({ columns: [table.documentId, table.position] })],
);

/**
 * The connection to the owner's Google Calendar, one row at most (`id` is always 1), written by
 * the `google:connect` command and read by the server. The refresh token never leaves the server:
 * no log, no route, no error, no message to the model holds it; only the body of the requests to
 * Google's token endpoint does. `expired` once Google refused it (`invalid_grant`).
 */
export const googleConnection = sqliteTable(
  'google_connection',
  {
    id: integer('id').primaryKey(),
    refreshToken: text('refresh_token').notNull(),
    /** The rights Google granted, space-separated, as its token endpoint gave them. */
    scope: text('scope').notNull(),
    state: text('state', { enum: ['connected', 'expired'] }).notNull(),
    connectedAt: integer('connected_at').notNull(),
    /**
     * The address of the account, read at the connection when Google verified it; `null` when
     * unknown (connections made before it was read).
     */
    email: text('email'),
  },
  (table) => [
    check('google_connection_single_row', sql`${table.id} = 1`),
    check('google_connection_state_check', sql`${table.state} IN ('connected', 'expired')`),
  ],
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

/**
 * The reminders Murphy keeps for the owner. A repeating one keeps `dueAt` on its next occurrence:
 * « Fait » or the time gone by moves it forward. The hour of the day it rings at is read in
 * `timeZone`, the server's at the creation; the repetition itself is a JSON object, as
 * `reminderRepeatSchema` validated it.
 */
export const reminders = sqliteTable(
  'reminders',
  {
    id: text('id').primaryKey(),
    text: text('text').notNull(),
    /** The instant of the next ring, in milliseconds since the epoch. */
    dueAt: integer('due_at').notNull(),
    /**
     * The local time of day the series rings at, in minutes since midnight, read in `timeZone`:
     * the anchor of a repeating reminder. A report moves `dueAt` alone, and the catch-up reads
     * the next occurrence from the anchor, so the hour of the series never drifts.
     */
    anchorMinutes: integer('anchor_minutes').notNull(),
    timeZone: text('time_zone').notNull(),
    repeat: text('repeat').notNull(),
    status: text('status', { enum: ['active', 'done', 'cancelled'] }).notNull(),
    /** The last time « Fait » was asked; null for a reminder never done, and for a cancelled one. */
    doneAt: integer('done_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('reminders_status_due_at_idx').on(table.status, table.dueAt),
    check('reminders_status_check', sql`${table.status} IN ('active', 'done', 'cancelled')`),
  ],
);

/**
 * The timers Murphy launched for the owner. One whose `endsAt` has passed is read `done`; its
 * label says what it counts for, and stays out of the journals.
 */
export const timers = sqliteTable(
  'timers',
  {
    id: text('id').primaryKey(),
    label: text('label'),
    /** The instant the timer rings at, in milliseconds since the epoch. */
    endsAt: integer('ends_at').notNull(),
    status: text('status', { enum: ['running', 'done', 'cancelled'] }).notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('timers_status_ends_at_idx').on(table.status, table.endsAt),
    check('timers_status_check', sql`${table.status} IN ('running', 'done', 'cancelled')`),
  ],
);

/**
 * The greetings Murphy prepared for one date, in batches: `GREETINGS_PER_PERIOD` greetings for
 * every period of `GREETING_PERIODS`. A generation replaces the whole batch of its date, and the
 * batches older than the two last days are erased with it.
 */
export const greetings = sqliteTable(
  'greetings',
  {
    id: text('id').primaryKey(),
    /** The date the greetings greet, `AAAA-MM-JJ`, as the phone asked for it. */
    date: text('date').notNull(),
    period: text('period', { enum: GREETING_PERIODS }).notNull(),
    title: text('title').notNull(),
    subtitle: text('subtitle').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('greetings_date_idx').on(table.date),
    check(
      'greetings_period_check',
      sql`${table.period} IN ('morning', 'midday', 'afternoon', 'evening', 'night')`,
    ),
  ],
);

/**
 * The catalog of exercises: the entries of Everkinetic and the stretches of free-exercise-db,
 * imported by `exercises:import` with their French texts, and later those Murphy adds (`murphy`,
 * never with an image). The lists (steps,
 * mistakes, muscles, equipment) are JSON arrays of texts, read back through the shared schema.
 * The `*_key` columns hold the French and English names lowercased and without their accents,
 * for the search alone.
 */
export const exercises = sqliteTable(
  'exercises',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    /** Whether the texts are French, or kept in English for want of a translation. */
    translated: integer('translated', { mode: 'boolean' }).notNull(),
    steps: text('steps').notNull(),
    mistakes: text('mistakes').notNull(),
    primaryMuscles: text('primary_muscles').notNull(),
    secondaryMuscles: text('secondary_muscles').notNull(),
    equipment: text('equipment').notNull(),
    level: text('level', { enum: ['beginner', 'intermediate', 'advanced'] }),
    /**
     * The images of the start and of the end, relative to the data folder: both or none. Drawings
     * (`.svg`) for Everkinetic, photos (`.jpg`) for free-exercise-db.
     */
    imageStart: text('image_start'),
    imageEnd: text('image_end'),
    source: text('source', { enum: ['everkinetic', 'free-exercise-db', 'murphy'] }).notNull(),
    license: text('license'),
    nameKey: text('name_key').notNull(),
    primaryMusclesKey: text('primary_muscles_key').notNull(),
    secondaryMusclesKey: text('secondary_muscles_key').notNull(),
    equipmentKey: text('equipment_key').notNull(),
  },
  (table) => [
    uniqueIndex('exercises_slug_unique').on(table.slug),
    check(
      'exercises_source_check',
      sql`${table.source} IN ('everkinetic', 'free-exercise-db', 'murphy')`,
    ),
    check(
      'exercises_level_check',
      sql`${table.level} IS NULL OR ${table.level} IN ('beginner', 'intermediate', 'advanced')`,
    ),
    check(
      'exercises_images_check',
      sql`(${table.imageStart} IS NULL) = (${table.imageEnd} IS NULL) AND (${table.source} <> 'murphy' OR ${table.imageStart} IS NULL)`,
    ),
    check(
      'exercises_license_check',
      sql`${table.source} = 'murphy' OR ${table.license} IS NOT NULL`,
    ),
  ],
);

/*
 * The training (#325): the owner's profile, the pains followed, the programs and their sessions,
 * and what was done of them. The days are `YYYY-MM-DD` and the hours `HH:mm`, local to the
 * server's time zone; the instants are milliseconds since the epoch. The pains and the feelings
 * are health data: they stay in the base, out of every journal and every error message. The
 * catalog of exercises (`exercises`) is another table (#326).
 */

/**
 * The training profile of the owner, one row at most (`id` is always 1). Its equipment and its
 * availability are JSON, as `trainingProfileRequestSchema` validated them.
 */
export const trainingProfile = sqliteTable(
  'training_profile',
  {
    id: integer('id').primaryKey(),
    goal: text('goal').notNull(),
    goalDay: text('goal_day'),
    level: text('level', { enum: ['beginner', 'intermediate', 'advanced'] }).notNull(),
    /** JSON list of short texts. */
    equipment: text('equipment').notNull(),
    /** JSON object: sessions a week, longest weekday and weekend, days never available. */
    availability: text('availability').notNull(),
    /** The day of the week of the weekly review, `0` for Sunday, and its hour. */
    reviewWeekday: integer('review_weekday').notNull(),
    reviewTime: text('review_time').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    check('training_profile_single_row', sql`${table.id} = 1`),
    check(
      'training_profile_level_check',
      sql`${table.level} IN ('beginner', 'intermediate', 'advanced')`,
    ),
  ],
);

/** A pain the training follows, `active` until the owner closes it (`resolved`). */
export const trainingPains = sqliteTable(
  'training_pains',
  {
    id: text('id').primaryKey(),
    zone: text('zone').notNull(),
    description: text('description'),
    /** Since when, as the owner says it. */
    since: text('since'),
    /** What wakes it up, as the owner says it. */
    wakesUp: text('wakes_up'),
    status: text('status', { enum: ['active', 'resolved'] }).notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [check('training_pains_status_check', sql`${table.status} IN ('active', 'resolved')`)],
);

/**
 * A program: its phases are JSON, as `trainingProgramSchema` validated them. One only is
 * `active`, which the partial unique index keeps; the others are `archived`.
 */
export const trainingPrograms = sqliteTable(
  'training_programs',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    goal: text('goal').notNull(),
    startDay: text('start_day').notNull(),
    weeks: integer('weeks').notNull(),
    phases: text('phases').notNull(),
    status: text('status', { enum: ['active', 'archived'] }).notNull(),
    /**
     * When the review asked Murphy to offer the sentences of the phases (#471), `null` before:
     * it asks once, whatever came of it.
     */
    phasesOfferedAt: integer('phases_offered_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('training_programs_one_active')
      .on(table.status)
      .where(sql`${table.status} = 'active'`),
    check('training_programs_status_check', sql`${table.status} IN ('active', 'archived')`),
  ],
);

/**
 * A session of a program, in its week. Moved, it keeps the day it was first planned on
 * (`originalDay`); its run blocks are JSON, as `trainingRunBlockSchema` validated them.
 */
export const trainingSessions = sqliteTable(
  'training_sessions',
  {
    id: text('id').primaryKey(),
    programId: text('program_id')
      .notNull()
      .references(() => trainingPrograms.id, { onDelete: 'cascade' }),
    weekNumber: integer('week_number').notNull(),
    day: text('day').notNull(),
    time: text('time'),
    type: text('type', { enum: ['gym', 'home', 'run', 'trail'] }).notNull(),
    title: text('title').notNull(),
    plannedMinutes: integer('planned_minutes').notNull(),
    why: text('why'),
    status: text('status', { enum: ['planned', 'done', 'skipped'] }).notNull(),
    originalDay: text('original_day'),
    calendarEventId: text('calendar_event_id'),
    runBlocks: text('run_blocks').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('training_sessions_program_week_idx').on(table.programId, table.weekNumber),
    check('training_sessions_type_check', sql`${table.type} IN ('gym', 'home', 'run', 'trail')`),
    check('training_sessions_status_check', sql`${table.status} IN ('planned', 'done', 'skipped')`),
  ],
);

/**
 * An exercise of a session, at its position. `exerciseId` names an entry of the catalog, or
 * nothing for a free exercise: a plain text without a foreign key, for the catalog (`exercises`,
 * #326) comes in another migration; the name is kept here all the same. The load is in grams, an
 * integer: 0.05 kg steps without any rounding.
 */
export const trainingSessionExercises = sqliteTable(
  'training_session_exercises',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => trainingSessions.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    exerciseId: text('exercise_id'),
    name: text('name').notNull(),
    sets: integer('sets').notNull(),
    reps: integer('reps'),
    durationSeconds: integer('duration_seconds'),
    loadGrams: integer('load_grams'),
    restSeconds: integer('rest_seconds').notNull(),
    painTip: text('pain_tip'),
  },
  (table) => [
    unique('training_session_exercises_session_position_unique').on(
      table.sessionId,
      table.position,
    ),
    index('training_session_exercises_exercise_id_idx').on(table.exerciseId),
  ],
);

/** A set done of an exercise of a session: one per set number, sent again it is replaced. */
export const trainingSetLogs = sqliteTable(
  'training_set_logs',
  {
    id: text('id').primaryKey(),
    sessionExerciseId: text('session_exercise_id')
      .notNull()
      .references(() => trainingSessionExercises.id, { onDelete: 'cascade' }),
    setNumber: integer('set_number').notNull(),
    reps: integer('reps'),
    loadGrams: integer('load_grams'),
    durationSeconds: integer('duration_seconds'),
    at: integer('at').notNull(),
  },
  (table) => [
    unique('training_set_logs_exercise_set_unique').on(table.sessionExerciseId, table.setNumber),
  ],
);

/** The run noted of a session, one at most. */
export const trainingRunLogs = sqliteTable('training_run_logs', {
  sessionId: text('session_id')
    .primaryKey()
    .references(() => trainingSessions.id, { onDelete: 'cascade' }),
  distanceMeters: integer('distance_meters'),
  durationSeconds: integer('duration_seconds').notNull(),
  elevationGainMeters: integer('elevation_gain_meters'),
  intervalsDone: integer('intervals_done'),
  note: text('note'),
});

/** The feeling at the end of a session, one at most. */
export const trainingFeedback = sqliteTable(
  'training_feedback',
  {
    sessionId: text('session_id')
      .primaryKey()
      .references(() => trainingSessions.id, { onDelete: 'cascade' }),
    difficulty: integer('difficulty').notNull(),
    form: text('form', { enum: ['tired', 'normal', 'fresh'] }).notNull(),
    note: text('note'),
    at: integer('at').notNull(),
  },
  (table) => [
    check('training_feedback_form_check', sql`${table.form} IN ('tired', 'normal', 'fresh')`),
  ],
);

/**
 * A reading of a pain: `during` a session or a `check`, an intensity from 0 to 10; the
 * `next_morning` after a session, a trend. One reading `during` and one `next_morning` at most
 * for a pain and a session: sent again, it is replaced.
 */
export const trainingPainLogs = sqliteTable(
  'training_pain_logs',
  {
    id: text('id').primaryKey(),
    painId: text('pain_id')
      .notNull()
      .references(() => trainingPains.id, { onDelete: 'cascade' }),
    at: integer('at').notNull(),
    moment: text('moment', { enum: ['during', 'next_morning', 'check'] }).notNull(),
    intensity: integer('intensity'),
    trend: text('trend', { enum: ['better', 'same', 'worse'] }),
    sessionId: text('session_id').references(() => trainingSessions.id, { onDelete: 'cascade' }),
  },
  (table) => [
    index('training_pain_logs_pain_at_idx').on(table.painId, table.at),
    index('training_pain_logs_session_idx').on(table.sessionId),
    uniqueIndex('training_pain_logs_session_moment_unique')
      .on(table.painId, table.sessionId, table.moment)
      .where(sql`${table.moment} IN ('during', 'next_morning')`),
    check(
      'training_pain_logs_value_check',
      sql`(${table.moment} IN ('during', 'check') AND ${table.intensity} IS NOT NULL AND ${table.trend} IS NULL) OR (${table.moment} = 'next_morning' AND ${table.trend} IN ('better', 'same', 'worse') AND ${table.intensity} IS NULL)`,
    ),
    check(
      'training_pain_logs_session_check',
      sql`${table.moment} = 'check' OR ${table.sessionId} IS NOT NULL`,
    ),
  ],
);

/**
 * The cards of the training whose write is done, by their action: written in the same transaction
 * as the write, so that the action confirmed again (the server stopped before it was finished)
 * answers done without writing twice. Gone with its action.
 */
export const trainingCardWrites = sqliteTable('training_card_writes', {
  actionId: text('action_id')
    .primaryKey()
    .references(() => actions.id, { onDelete: 'cascade' }),
  createdAt: integer('created_at').notNull(),
});

/**
 * The conversation « Entraînement · semaine N » of a week of a program, where the app launches
 * the review of the week and the turn after a session (#333). Gone with its conversation (the
 * next turn creates another one) or with its program.
 */
export const trainingWeekConversations = sqliteTable(
  'training_week_conversations',
  {
    programId: text('program_id')
      .notNull()
      .references(() => trainingPrograms.id, { onDelete: 'cascade' }),
    weekNumber: integer('week_number').notNull(),
    conversationId: text('conversation_id')
      .notNull()
      .unique()
      .references(() => conversations.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.programId, table.weekNumber] })],
);

/**
 * The conversation « Séance du jeudi 17 décembre » of a session, where the app launches the turn
 * after it (#449): one per session, created when its feeling is saved. Gone with its session or
 * with its conversation: the next turn after that session creates another one.
 */
export const trainingSessionConversations = sqliteTable('training_session_conversations', {
  sessionId: text('session_id')
    .primaryKey()
    .references(() => trainingSessions.id, { onDelete: 'cascade' }),
  conversationId: text('conversation_id')
    .notNull()
    .unique()
    .references(() => conversations.id, { onDelete: 'cascade' }),
});

/**
 * The conversation « Briefing du vendredi 18 décembre » of a day, where the app launches the
 * morning briefing: one per day, its local day `YYYY-MM-DD`. Gone with its conversation: the
 * next opening of that day creates another one.
 */
export const briefingConversations = sqliteTable('briefing_conversations', {
  day: text('day').primaryKey(),
  conversationId: text('conversation_id')
    .notNull()
    .unique()
    .references(() => conversations.id, { onDelete: 'cascade' }),
});

/**
 * Where the reading of the inbox stands (#440), one row at most: the history id the next reading
 * starts from (`null` until the first one, or once the history was too old), the `connectedAt` of
 * the Google connection it was read with (another one means a new connection: the reading starts
 * again from now), whether the one notice of an expired access was given, and the last reading.
 */
export const gmailWatch = sqliteTable(
  'gmail_watch',
  {
    id: integer('id').primaryKey(),
    historyId: text('history_id'),
    connectedAt: integer('connected_at'),
    expiryNotified: integer('expiry_notified', { mode: 'boolean' }).notNull().default(false),
    lastPollAt: integer('last_poll_at'),
  },
  (table) => [check('gmail_watch_single_row', sql`${table.id} = 1`)],
);

/** What Murphy made of a new mail of the inbox: still to judge, important, ordinary, or left. */
export const MAIL_TRIAGE_STATES = ['pending', 'important', 'ordinary', 'skipped'] as const;

/**
 * The new mails of the inbox the reading found, by their Gmail id: nothing of their content, only
 * where their judgement stands and how many times the model failed to give it. Purged after 30
 * days.
 */
export const mailTriage = sqliteTable(
  'mail_triage',
  {
    messageId: text('message_id').primaryKey(),
    state: text('state', { enum: MAIL_TRIAGE_STATES }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    /** When Gmail received the mail, in milliseconds since the epoch. */
    receivedAt: integer('received_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    check(
      'mail_triage_state_check',
      sql`${table.state} IN ('pending', 'important', 'ordinary', 'skipped')`,
    ),
    index('mail_triage_state_received_at_idx').on(table.state, table.receivedAt),
  ],
);

/**
 * What the phone took of the alerts, one row per claim (`claimId`, drawn by the phone): the same
 * claim gives back the same batch and the same notice of an expired access. Its conversation is
 * the one the notification opens, `null` until then, or once the owner deleted it.
 */
export const mailAlertBatches = sqliteTable('mail_alert_batches', {
  id: text('id').primaryKey(),
  claimId: text('claim_id').notNull().unique(),
  accessExpired: integer('access_expired', { mode: 'boolean' }).notNull(),
  createdAt: integer('created_at').notNull(),
  conversationId: text('conversation_id').references(() => conversations.id, {
    onDelete: 'set null',
  }),
});

/**
 * The mails Murphy judged important, each with the one-line summary and the short reason the
 * model gave, and its sender and subject, cut: what the notification shows. `seq` keeps the order
 * of the judgement; `batchId` stays `null` until a claim delivers the alert, and goes with its
 * batch.
 */
export const mailAlerts = sqliteTable(
  'mail_alerts',
  {
    id: text('id').primaryKey(),
    seq: integer('seq').notNull().unique(),
    messageId: text('message_id').notNull().unique(),
    threadId: text('thread_id').notNull(),
    sender: text('sender').notNull(),
    subject: text('subject').notNull(),
    summary: text('summary').notNull(),
    reason: text('reason').notNull(),
    /** When Gmail received the mail, in milliseconds since the epoch. */
    receivedAt: integer('received_at').notNull(),
    batchId: text('batch_id').references(() => mailAlertBatches.id, { onDelete: 'cascade' }),
  },
  (table) => [index('mail_alerts_batch_id_idx').on(table.batchId)],
);

/** The states of an MCP server (`mcpServerStateSchema`). */
export const MCP_SERVER_STATES = ['connected', 'unreachable', 'error'] as const;

/** Why an MCP server is in `error` (`mcpServerErrorSchema`): a fixed reason. */
export const MCP_SERVER_ERRORS = [
  'refused_key',
  'oauth_required',
  'crashed',
  'local_unavailable',
] as const;

/**
 * The MCP servers the owner added (step 8c). The name is unique without its case (`name_key`);
 * `prefix`, drawn from it at the adding and never changed, starts the names the model sees of its
 * tools (`<prefix>__<tool>`). An online server (`remote`) has its `url`, and its key in `secret`
 * with the header it goes in (`auth_header`, `null` for `Authorization: Bearer`); a local one its
 * `argv` and `env` (JSON). The key and the values of the variables never leave the server: no
 * route, no log, no message to the model holds them; replaced or removed, they go through
 * `afterErase`. `state_since`: when the server came into its state.
 */
export const mcpServers = sqliteTable(
  'mcp_servers',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    /** The name lowercased: the uniqueness of the names is this one. */
    nameKey: text('name_key').notNull(),
    prefix: text('prefix').notNull(),
    kind: text('kind', { enum: ['remote', 'local'] }).notNull(),
    url: text('url'),
    authHeader: text('auth_header'),
    secret: text('secret'),
    argv: text('argv'),
    env: text('env'),
    state: text('state', { enum: MCP_SERVER_STATES }).notNull(),
    stateSince: integer('state_since').notNull(),
    error: text('error', { enum: MCP_SERVER_ERRORS }),
    /** The last line of a local server that stopped: for the app only. */
    errorLine: text('error_line'),
    /** Its exit code, when it exited by itself. */
    errorExitCode: integer('error_exit_code'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('mcp_servers_name_key_unique').on(table.nameKey),
    uniqueIndex('mcp_servers_prefix_unique').on(table.prefix),
    check('mcp_servers_kind_check', sql`${table.kind} IN ('remote', 'local')`),
    check('mcp_servers_state_check', sql`${table.state} IN ('connected', 'unreachable', 'error')`),
  ],
);

/**
 * The tools of an MCP server, by their original name, in the order of the server (`position`).
 * `exposed_name` is the name the model sees, kept once given. `description` is cut, `input_schema`
 * the JSON schema as the server gives it (`null` for a tool refused: `refused`). `fingerprint`
 * hashes the whole description, the schema and the read-only hint: a change pauses the tool
 * (`review = 'changed'`, with its `changes` in JSON) until the owner read it. A tool the server no
 * longer lists stays, `present` false.
 */
export const mcpTools = sqliteTable(
  'mcp_tools',
  {
    serverId: text('server_id')
      .notNull()
      .references(() => mcpServers.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    exposedName: text('exposed_name').notNull().unique(),
    description: text('description').notNull(),
    inputSchema: text('input_schema'),
    readOnly: integer('read_only', { mode: 'boolean' }).notNull(),
    fingerprint: text('fingerprint').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull(),
    confirm: integer('confirm', { mode: 'boolean' }).notNull().default(true),
    /** The validation was put back on by a change, after the owner had switched it off. */
    confirmRestored: integer('confirm_restored', { mode: 'boolean' }).notNull().default(false),
    review: text('review', { enum: ['changed', 'new'] }),
    changes: text('changes').notNull().default('[]'),
    previousDescription: text('previous_description'),
    refused: text('refused', { enum: ['too_big', 'bad_schema', 'bad_name'] }),
    present: integer('present', { mode: 'boolean' }).notNull().default(true),
    position: integer('position').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.serverId, table.name] })],
);
