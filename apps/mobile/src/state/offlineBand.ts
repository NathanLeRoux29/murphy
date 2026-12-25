import { create } from 'zustand';

/**
 * How many screens in view show their own band « Hors connexion » (#463): the training's. While
 * one does, the banner « Murphy fait dodo » above the screens steps aside, as it does for the
 * opening screen: the band says it already, more quietly. A count, not a flag: two screens of the
 * stack (a session over the Entraînement page) can declare it at once while one leaves.
 */
interface OfflineBandState {
  screens: number;
  enter(): void;
  leave(): void;
}

export const useOfflineBandStore = create<OfflineBandState>()((set) => ({
  screens: 0,
  enter: () => {
    set((state) => ({ screens: state.screens + 1 }));
  },
  leave: () => {
    set((state) => ({ screens: Math.max(0, state.screens - 1) }));
  },
}));
