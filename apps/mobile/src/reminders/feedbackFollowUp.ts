import { z } from 'zod';

import type { QueueStorage } from './queue';

/**
 * What follows a feeling sent from the offline queue (#463, part C), as after the answer of the
 * feeling's screen: the note of the next morning, then Murphy's turn « séance faite ». The turn
 * opens a conversation, so it waits for the app on screen: until then, the sessions whose turn
 * waits are kept on the phone, and their turns open at the return to the foreground.
 */

export interface FeedbackFollowUpDeps<Session extends { id: string }> {
  /** The sessions whose turn waits, kept on the phone. */
  storage: QueueStorage;
  /** Schedules the note of the next morning of the session the server answered. Never throws. */
  scheduleNextMorning(session: Session): Promise<void>;
  /** Launches Murphy's turn after the session, and opens its conversation. */
  open(sessionId: string): Promise<{ ok: true } | { ok: false; message: string }>;
  /** Whether a conversation can open now: the app on screen, its screens ready. */
  canOpen(): boolean;
  /** Says a turn that could not be launched. */
  say(message: string): void;
}

export interface FeedbackFollowUp<Session extends { id: string }> {
  /** A feeling the server took during a replay, with the session it answered. */
  taken(session: Session): Promise<void>;
  /** Opens the turns that wait, when a conversation can open. */
  flush(): Promise<void>;
}

const pendingSchema = z.array(z.string());

export function createFeedbackFollowUp<Session extends { id: string }>(
  deps: FeedbackFollowUpDeps<Session>,
): FeedbackFollowUp<Session> {
  function pending(): string[] {
    try {
      const read = pendingSchema.safeParse(JSON.parse(deps.storage.get() ?? '[]'));
      return read.success ? read.data : [];
    } catch {
      return [];
    }
  }

  async function flush(): Promise<void> {
    if (!deps.canOpen()) return;
    const waiting = pending();
    if (waiting.length === 0) return;
    // Taken before they open: a second flush in the meantime opens none twice.
    await deps.storage.set('[]');
    for (const sessionId of waiting) {
      let opened: { ok: true } | { ok: false; message: string };
      try {
        opened = await deps.open(sessionId);
      } catch {
        opened = { ok: false, message: 'erreur inattendue.' };
      }
      if (!opened.ok) {
        deps.say(`Ressenti envoyé, mais Murphy n’a pas pu être lancé : ${opened.message}`);
      }
    }
  }

  return {
    async taken(session) {
      await deps.scheduleNextMorning(session);
      const waiting = pending().filter((id) => id !== session.id);
      await deps.storage.set(JSON.stringify([...waiting, session.id]));
      await flush();
    },
    flush,
  };
}
