import { create } from 'zustand';

/**
 * Whether the opening screen is in view. The screen declares it with its focus, so that the
 * offline banner above it can step aside: the opening screen already shows « Murphy fait dodo »
 * in full when the server is unreachable (#298), and the banner would say it twice. Every other
 * screen keeps the banner.
 */
interface OpeningScreenState {
  /** Whether the opening screen is in view (focused), `false` until it says so. */
  inView: boolean;
  setInView(inView: boolean): void;
}

export const useOpeningScreenStore = create<OpeningScreenState>()((set) => ({
  inView: false,
  setInView: (inView) => {
    set({ inView });
  },
}));
