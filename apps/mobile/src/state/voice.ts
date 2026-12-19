import type { VoiceStatusResponse } from '@murphy/shared';
import { create } from 'zustand';

import { voiceApi } from '../api';

/** How long a read of `GET /voice` serves again: a conversation reopened at once does not read it. */
export const VOICE_STATUS_MAX_AGE_MS = 30_000;

interface VoiceState {
  /** What `GET /voice` said last; `null` until it answered once. */
  status: VoiceStatusResponse | null;
  /**
   * Reads `GET /voice` again, unless it was read less than `VOICE_STATUS_MAX_AGE_MS` ago or a read
   * is under way (`force` reads at once: the settings changed). The newest read wins. A failure
   * keeps what was known, and the next call reads again.
   */
  refresh(options?: { force?: boolean }): Promise<void>;
}

export interface VoiceStoreDeps {
  status(): Promise<VoiceStatusResponse>;
  now(): number;
}

/**
 * The state of the voice services on the server (#413): the dictation shows its microphone only
 * when the recognition is ready, the replies their speaker only when the voice is (#414). Read at
 * launch, at the return to the foreground and at the opening of a conversation, never waited for:
 * until it answers, the screens are those of a server without voice.
 */
export function createVoiceStore(deps: VoiceStoreDeps) {
  let reading: Promise<void> | null = null;
  let readAt: number | null = null;
  let latest = 0;

  return create<VoiceState>()((set) => ({
    status: null,
    refresh({ force = false } = {}) {
      if (!force) {
        if (reading !== null) return reading;
        if (readAt !== null && deps.now() - readAt < VOICE_STATUS_MAX_AGE_MS) {
          return Promise.resolve();
        }
      }
      latest += 1;
      const read = latest;
      const started = deps.now();
      const current = deps
        .status()
        .then(
          (status) => {
            if (read !== latest) return;
            readAt = started;
            set({ status });
          },
          () => {
            if (read === latest) readAt = null;
          },
        )
        .finally(() => {
          if (reading === current) reading = null;
        });
      reading = current;
      return current;
    },
  }));
}

/** Whether the recognition is ready: the dictation's microphone shows. */
export function transcriptionReady(state: Pick<VoiceState, 'status'>): boolean {
  return state.status?.transcription.ready === true;
}

/** Whether the voice is ready: the replies' speaker shows. */
export function speechReady(state: Pick<VoiceState, 'status'>): boolean {
  return state.status?.speech.ready === true;
}

/** The state of the voice of the app, read on its API client. */
export const useVoiceStore = createVoiceStore({
  status: () => voiceApi.status(),
  now: () => Date.now(),
});
