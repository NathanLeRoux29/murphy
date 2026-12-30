import type { Href } from 'expo-router';
import { create } from 'zustand';

/** A button of the message: its label and the screen it opens. */
export interface NoticeAction {
  label: string;
  href: Href;
}

/** A short message over the screens, with a button or none: « 6 ajoutés, 1 mis à jour ». */
export interface Notice {
  text: string;
  action: NoticeAction | null;
}

/**
 * The message shown at the bottom of the screens once an action left the screen it came from
 * (#601: the ingredients sent to the list « Courses », the screen « Faire les courses » closed).
 * One at a time: a new one replaces the one shown. `shown` counts them, so that the message
 * restarts its time for each one, even of the same text.
 */
interface NoticeState {
  notice: (Notice & { shown: number }) | null;
  show(notice: Notice): void;
  hide(): void;
}

export const useNoticeStore = create<NoticeState>()((set) => ({
  notice: null,
  show: (notice) => {
    set((state) => ({ notice: { ...notice, shown: (state.notice?.shown ?? 0) + 1 } }));
  },
  hide: () => {
    set({ notice: null });
  },
}));
