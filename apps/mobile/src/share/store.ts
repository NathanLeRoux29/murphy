import { create } from 'zustand';

import type { PickedFile } from '../documents/accepted';

/** The files of one share to Murphy, in order: a new object for each share. */
export interface Share {
  files: readonly PickedFile[];
}

interface SharedFilesState {
  /** The last share, until the input bar of « Nouvelle discussion » takes it. */
  pending: Share | null;
  receive(files: readonly PickedFile[]): void;
  /** Gives the share waiting, once: the next call gives `null`. */
  take(): Share | null;
}

/**
 * The files shared to Murphy from another app (« Partager vers Murphy »), on their way to the
 * input bar of « Nouvelle discussion »: a share always starts a new conversation.
 */
export const useSharedFilesStore = create<SharedFilesState>()((set, get) => ({
  pending: null,
  receive: (files) => {
    set({ pending: { files } });
  },
  take: () => {
    const { pending } = get();
    if (pending !== null) set({ pending: null });
    return pending;
  },
}));
