import type { MemoryEvent, MemoryFact, MemoryOrigin } from '@murphy/shared';

/** A fact of the card as the model reads it: its short ref (`f1`), never its identifier. */
export interface CardFact {
  ref: string;
  origin: MemoryOrigin;
  text: string;
}

/**
 * The memory card during one reply: the facts the model reads, each under a short ref (`f1`,
 * `f2`…) rather than its UUID (fewer tokens, nothing long to copy), and what the reply does to it.
 * One per reply, in the tools' context: the refs only hold for this reply, which keeps the
 * translation into identifiers.
 */
export class ReplyMemory {
  /** The reply of Murphy every write of the memory tool belongs to, never a message of the owner. */
  readonly messageId: string;
  readonly #card: readonly CardFact[];
  /** Ref → identifier of the fact, for the facts still on the card. */
  readonly #ids = new Map<string, string>();
  readonly #emit: (event: MemoryEvent) => void;
  #next = 1;

  /**
   * `facts` is the card as the reply starts, in any order: numbered from its oldest fact. `emit`
   * passes each event on to the app (the `memory` event of the stream), as the tool acts.
   */
  constructor({
    messageId,
    facts,
    emit,
  }: {
    messageId: string;
    facts: readonly MemoryFact[];
    emit: (event: MemoryEvent) => void;
  }) {
    this.messageId = messageId;
    this.#emit = emit;
    const ordered = [...facts].sort(
      (a, b) => compare(a.createdAt, b.createdAt) || compare(a.id, b.id),
    );
    this.#card = ordered.map(({ id, origin, text }) => ({ ref: this.refer(id), origin, text }));
  }

  /** The card as the reply started: the system instructions stay the same for the whole reply. */
  card(): readonly CardFact[] {
    return this.#card;
  }

  /** The identifier of the fact under `ref`, `undefined` for a ref the reply does not know. */
  factId(ref: string): string | undefined {
    return this.#ids.get(normalizedRef(ref));
  }

  /** The ref the reply knows a fact under, the latest given; `undefined` for none. */
  refOf(factId: string): string | undefined {
    return [...this.#ids].findLast(([, id]) => id === factId)?.[0];
  }

  /** Gives a fact the next ref, never one given before in the reply, and returns it. */
  refer(factId: string): string {
    const ref = `f${String(this.#next)}`;
    this.#next += 1;
    this.#ids.set(ref, factId);
    return ref;
  }

  /** The fact under `ref` left the card: the ref no longer holds. */
  release(ref: string): void {
    this.#ids.delete(normalizedRef(ref));
  }

  /** Passes an event of the reply on to the app. */
  emit(event: MemoryEvent): void {
    this.#emit(event);
  }
}

function compare(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/**
 * A ref as the card writes it, whatever the model made of it: `F2 ` is `f2`. Only the refs the
 * reply gave are known (`ReplyMemory.factId`): anything else stays unknown.
 */
export function normalizedRef(ref: string): string {
  return ref.trim().toLowerCase();
}
