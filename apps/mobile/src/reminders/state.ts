import { create } from 'zustand';

import type { PermissionState } from './sync';

/**
 * How the notification permission stands, as the last synchronisation read it: the Rappels page
 * reads it to say when the notifications are blocked, and to lead to the settings.
 */
interface RemindersPermissionStore {
  state: PermissionState;
  update: (state: PermissionState) => void;
}

export const useRemindersPermission = create<RemindersPermissionStore>((set) => ({
  state: 'unknown',
  update: (state) => {
    set({ state });
  },
}));

/** What the synchronisation calls with each reading of the permission. */
export function setRemindersPermission(state: PermissionState): void {
  useRemindersPermission.getState().update(state);
}
