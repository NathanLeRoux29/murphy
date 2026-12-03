import { z } from 'zod';
import { isVisibleText } from './text';

/** The most facts the memory card holds: Murphy reads the whole card with every message. */
export const MAX_MEMORY_FACTS = 100;

/** The longest fact, in code points once trimmed: one short sentence. */
export const MAX_MEMORY_FACT_LENGTH = 120;

/**
 * A fact Murphy knows about the owner: one short sentence, on one line, without any hidden
 * character (the rule of the sources' titles).
 */
export const memoryFactTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_MEMORY_FACT_LENGTH)
  .refine(isVisibleText, { error: 'A line break or a hidden character in the fact.' });

/**
 * Where a fact comes from: `said` by the owner (« Dit par toi »), a fact the owner corrected
 * included; `inferred` by Murphy (« Déduit par Murphy »); added by hand, `manual` (« Ajouté par
 * toi »), even once corrected.
 */
export const memoryOriginSchema = z.enum(['said', 'inferred', 'manual']);

/** A fact of the memory card. */
export const memoryFactSchema = z.object({
  id: z.uuid(),
  text: memoryFactTextSchema,
  origin: memoryOriginSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /** The conversation the fact was learned in: `null` once deleted, or for a fact added by hand. */
  conversationId: z.uuid().nullable(),
  /** Its title, `null` when it has none or is gone. */
  conversationTitle: z.string().nullable(),
});

const memoryEventFields = {
  id: z.uuid(),
  factId: z.uuid(),
  /** The fact as Murphy saved it, updated it to, or forgot it. */
  text: memoryFactTextSchema,
  /** Whether the owner undid it (`POST /memory/events/:id/undo`). */
  undone: z.boolean(),
};

const savedEventSchema = z.object({ kind: z.literal('saved'), ...memoryEventFields });

const updatedEventSchema = z.object({
  kind: z.literal('updated'),
  ...memoryEventFields,
  /** The fact before the update. */
  previous: memoryFactTextSchema,
});

const forgottenEventSchema = z.object({
  kind: z.literal('forgotten'),
  ...memoryEventFields,
  /** `make_room`: forgotten to make room for a new fact, the card being full. */
  reason: z.unknown().optional(),
  /** The fact saved in its place. */
  replacedBy: z.uuid().optional(),
});

const memoryEventKindsSchema = z.discriminatedUnion('kind', [
  savedEventSchema,
  updatedEventSchema,
  forgottenEventSchema,
]);

/** What Murphy did to the memory card during a reply (`memoryEventSchema`). */
export type MemoryEvent =
  | z.infer<typeof savedEventSchema>
  | z.infer<typeof updatedEventSchema>
  | (Omit<z.infer<typeof forgottenEventSchema>, 'reason'> & { reason?: 'make_room' });

const KNOWN_MEMORY_EVENT_KINDS: ReadonlySet<unknown> = new Set(
  memoryEventKindsSchema.options.map((option) => option.shape.kind.value),
);

/** Whether this version knows a kind of memory event. */
export function isKnownMemoryEventKind(kind: unknown): boolean {
  return KNOWN_MEMORY_EVENT_KINDS.has(kind);
}

/**
 * What Murphy did to the memory card during a reply: saved, updated or forgot a fact. A reason
 * to forget that this version does not know reads as none, the event kept.
 */
export const memoryEventSchema = memoryEventKindsSchema.transform((event): MemoryEvent => {
  if (event.kind !== 'forgotten') return event;
  const { reason, ...forgotten } = event;
  return reason === 'make_room' ? { ...forgotten, reason } : forgotten;
});

/** Reads each item alone with `schema`: one it cannot read is left out, the others kept. */
function readEach<T>(schema: z.ZodType<T>) {
  return z.array(z.unknown()).transform((items) =>
    items.flatMap((item) => {
      const parsed = schema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    }),
  );
}

/**
 * Memory events read one by one: an event of a kind this version does not know, or a damaged
 * one, is left out, the others kept in order.
 */
const memoryEventListSchema = readEach(memoryEventSchema);

/**
 * The memory events of a reply, in order (`memoryEventListSchema`); anything but a list reads as
 * none. Either way the conversation stays readable.
 */
export const messageMemorySchema = memoryEventListSchema.optional().catch(undefined);

/*
 * The routes of the memory card, behind the access code like every other route:
 * - `GET /memory`: `memoryListResponseSchema`, the most recent fact first;
 * - `POST /memory` (a fact added by hand) and `PATCH /memory/:id` (a fact corrected):
 *   `memoryFactRequestSchema`, answered with the fact (`memoryFactSchema`);
 * - `DELETE /memory/:id` and `DELETE /memory` (the whole card): no body either way;
 * - `POST /memory/events/:id/undo`: no body, `undoMemoryEventResponseSchema`.
 */

/**
 * The memory card, its facts read one by one: a fact it cannot read, damaged or of an origin this
 * version does not know, is left out rather than guessed, the others kept.
 */
export const memoryListResponseSchema = z.object({ facts: readEach(memoryFactSchema) });

/** The text of a fact added by hand (`POST /memory`) or corrected (`PATCH /memory/:id`). */
export const memoryFactRequestSchema = z.object({ text: memoryFactTextSchema });

/**
 * The events an undo changed, now `undone`, read like those of a reply: the event undone, and,
 * when it forgot a fact to make room for a new one, the event that saved the new fact, taken back
 * with it.
 */
export const undoMemoryEventResponseSchema = z.object({ events: memoryEventListSchema });

export type MemoryOrigin = z.infer<typeof memoryOriginSchema>;
export type MemoryFact = z.infer<typeof memoryFactSchema>;
export type MemoryEventKind = MemoryEvent['kind'];
export type MemoryListResponse = z.infer<typeof memoryListResponseSchema>;
export type MemoryFactRequest = z.infer<typeof memoryFactRequestSchema>;
export type UndoMemoryEventResponse = z.infer<typeof undoMemoryEventResponseSchema>;
