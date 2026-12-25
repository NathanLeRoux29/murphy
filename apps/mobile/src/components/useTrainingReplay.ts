import { useEffect } from 'react';

import { syncAppReminders } from '../reminders/app';
import { useTrainingQueueStore } from '../state/trainingQueue';

/** How often the queue is replayed while actions of the training wait in it. */
const TRAINING_REPLAY_MS = 30_000;

/**
 * Replays the offline queue now and then while actions of the training wait in it (#463, part C):
 * wherever the app stands, not only on the session's screen. At the opening, at the return to the
 * foreground and when the server is found again, the synchronisations of the layout replay it
 * already.
 */
export function useTrainingReplay(): void {
  // Only whether something waits: the layout is not drawn again at each change of the queue.
  const waiting = useTrainingQueueStore((state) => state.waiting);
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(() => {
      void syncAppReminders();
    }, TRAINING_REPLAY_MS);
    return () => {
      clearInterval(timer);
    };
  }, [waiting]);
}
