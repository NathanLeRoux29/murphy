import { create } from 'zustand';

/**
 * Where the training's offline queue stands, for the screens (#463, part C): `version` moves each
 * time the queue may have changed (a set or a feeling sent or queued, a replay), so the screens
 * read again what waits; `sending` is true while a replay sends what waits (« Envoi de N
 * séries… »). What waits is read from the queue itself (`reminders/app.ts`), never copied here.
 */
interface TrainingQueueState {
  version: number;
  sending: boolean;
}

export const useTrainingQueueStore = create<TrainingQueueState>()(() => ({
  version: 0,
  sending: false,
}));

/** The queue may have changed: the screens read it again. */
export function trainingQueueChanged(): void {
  useTrainingQueueStore.setState((state) => ({ version: state.version + 1 }));
}

/** A replay starts sending what waits, or ends. */
export function setTrainingQueueSending(sending: boolean): void {
  useTrainingQueueStore.setState({ sending });
}
