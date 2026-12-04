import type { MemoryFact } from '@murphy/shared';

import { memoryApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import type { MemoryClient } from '../api/memory';
import type { MemoryOutcome } from '../components/MemoryPanel';
import { useMessageStore, type MessageStore } from './messages';

/** What the panel of a line finds of its fact on the card. */
export type FactLookup =
  | { status: 'found'; fact: MemoryFact }
  /** Forgotten, undone or deleted since: the fact is no longer on the card. */
  | { status: 'absent' }
  | { status: 'failed'; message: string };

/**
 * What the panel of the line « Murphy a retenu » does: each change waits for the server, then the
 * line shows it (`MemoryOutcome`), or the panel shows why it failed.
 */
export interface MemoryLineActions {
  /** The fact as it is on the card now: corrected since, or gone. */
  findFact(factId: string): Promise<FactLookup>;
  /** Corrects the fact of the event: the line keeps the trace. */
  correct(eventId: string, factId: string, text: string): Promise<MemoryOutcome>;
  /** Deletes the fact (`text`: as the owner saw it): its lines keep the trace. */
  remove(factId: string, text: string): Promise<MemoryOutcome>;
  /** Undoes what Murphy did: the lines of the events undone show it. */
  undo(eventId: string): Promise<MemoryOutcome>;
}

/** What the actions change in the message store. */
export type MemoryLineStore = Pick<
  ReturnType<MessageStore['getState']>,
  'applyMemoryEvents' | 'markMemoryCorrected' | 'markMemoryDeleted'
>;

const FACT_GONE = 'Ce fait n’est plus dans ta mémoire.';
const NOTHING_TO_UNDO = 'Ce fait n’est plus dans ta mémoire : il n’y a plus rien à annuler.';

/**
 * A change sent to the server: its failure becomes the panel's message, a 404 (the fact deleted
 * since, its events with it) said as `gone`. The server's own messages are clear for the others,
 * a 409 included (« Ce fait a changé depuis : l'annulation n'est plus possible. »).
 */
async function attempt(change: () => Promise<void>, gone: string): Promise<MemoryOutcome> {
  try {
    await change();
    return { ok: true };
  } catch (error) {
    // ApiError carries no request detail; anything else is reported as unreachable.
    const failure = failureOf(error);
    if (failure.kind === 'server' && failure.status === 404) return { ok: false, message: gone };
    return { ok: false, message: failureMessage(failure) };
  }
}

export function createMemoryLineActions(
  memory: Pick<MemoryClient, 'listFacts' | 'correctFact' | 'deleteFact' | 'undoEvent'>,
  store: () => MemoryLineStore,
): MemoryLineActions {
  return {
    async findFact(factId) {
      try {
        const fact = (await memory.listFacts()).find((known) => known.id === factId);
        return fact === undefined ? { status: 'absent' } : { status: 'found', fact };
      } catch (error) {
        return { status: 'failed', message: failureMessage(failureOf(error)) };
      }
    },
    correct(eventId, factId, text) {
      return attempt(async () => {
        const fact = await memory.correctFact(factId, text);
        store().markMemoryCorrected(eventId, { text: fact.text, origin: fact.origin });
      }, FACT_GONE);
    },
    remove(factId, text) {
      return attempt(async () => {
        await memory.deleteFact(factId);
        store().markMemoryDeleted(factId, text);
      }, FACT_GONE);
    },
    undo(eventId) {
      return attempt(async () => {
        store().applyMemoryEvents(await memory.undoEvent(eventId));
      }, NOTHING_TO_UNDO);
    },
  };
}

/** The app's: the memory client, and the store of the open conversation. */
export const memoryLineActions = createMemoryLineActions(memoryApi, () =>
  useMessageStore.getState(),
);
