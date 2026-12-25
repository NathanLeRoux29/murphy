import { useEffect } from 'react';

import { syncAppReminders, trainingActionsWaiting } from '../reminders/app';
import { useTrainingQueueStore } from '../state/trainingQueue';

/** How often the queue is replayed while actions of the training wait in it. */
export const TRAINING_REPLAY_MS = 30_000;

/**
 * Replays the offline queue now and then while actions of the training wait in it (#463, part C):
 * wherever the app stands, not only on the session's screen. At the opening, at the return to the
 * foreground and when the server is found again, the synchronisations of the layout replay it
 * already.
 */
export function useTrainingReplay(): void {
  // Read again each time the queue changes.
  useTrainingQueueStore((state) => state.version);
  const waiting = trainingActionsWaiting() > 0;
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
