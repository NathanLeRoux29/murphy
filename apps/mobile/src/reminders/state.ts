import { create } from 'zustand';

import type { ExactAlarmState, PermissionState } from './sync';

/**
 * How the notification permission and the exact alarms stand, as the last synchronisation read
 * them: the Rappels page reads them to say when the notifications are blocked, to lead to the
 * settings or to ask again, and to say when the hours may slip.
 */
interface RemindersPermissionStore {
  state: PermissionState;
  /** Whether the system can be asked again: the page's button then asks, else it opens settings. */
  canAskAgain: boolean;
  exactAlarm: ExactAlarmState;
  update: (state: PermissionState, canAskAgain: boolean) => void;
  updateExactAlarm: (state: ExactAlarmState) => void;
}

export const useRemindersPermission = create<RemindersPermissionStore>((set) => ({
  state: 'unknown',
  canAskAgain: true,
  exactAlarm: 'unknown',
  update: (state, canAskAgain) => {
    set({ state, canAskAgain });
  },
  updateExactAlarm: (exactAlarm) => {
    set({ exactAlarm });
  },
}));

/** What the synchronisation calls with each reading of the permission. */
export function setRemindersPermission(state: PermissionState, canAskAgain: boolean): void {
  useRemindersPermission.getState().update(state, canAskAgain);
}

/** What the synchronisation calls with each reading of the exact alarms. */
export function setRemindersExactAlarm(state: ExactAlarmState): void {
  useRemindersPermission.getState().updateExactAlarm(state);
}
