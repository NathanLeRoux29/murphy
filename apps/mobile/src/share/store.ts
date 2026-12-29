import { create } from 'zustand';

import type { PickedFile } from '../documents/accepted';

/**
 * The message made ready for a recipe from a link: « Depuis un lien » of the Cuisine page (#586),
 * the address pasted after it, and a page shared from the browser (#587), its address put there.
 */
export const RECIPE_LINK_MESSAGE = 'Garde cette recette ';

/**
 * The files of one share to Murphy, in order: a new object for each share. `text`, a message made
 * ready for the input bar, not sent by itself: « Depuis un lien » and « Depuis une photo » of the
 * Cuisine page (#586) start a discussion this way.
 */
export interface Share {
  files: readonly PickedFile[];
  text?: string;
}

interface SharedFilesState {
  /** The last share, until the input bar of « Nouvelle discussion » takes it. */
  pending: Share | null;
  receive(files: readonly PickedFile[], text?: string): void;
  /** Gives the share waiting, once: the next call gives `null`. */
  take(): Share | null;
}

/**
 * The files shared to Murphy from another app (« Partager vers Murphy »), on their way to the
 * input bar of « Nouvelle discussion »: a share always starts a new conversation.
 */
export const useSharedFilesStore = create<SharedFilesState>()((set, get) => ({
  pending: null,
  receive: (files, text) => {
    set({ pending: { files, ...(text !== undefined && { text }) } });
  },
  take: () => {
    const { pending } = get();
    if (pending !== null) set({ pending: null });
    return pending;
  },
}));
