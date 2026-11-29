import { create } from 'zustand';

import type { Settings } from '../api/client';
import { loadSettings, saveSettings } from './storage';

interface SettingsState {
  /** `undefined` until `load` has run, `null` when the settings are missing or incomplete. */
  settings: Settings | null | undefined;
  /** Reads the settings from the encrypted storage. */
  load: () => void;
  /** Writes validated settings to the encrypted storage, then to the state. Rejects if the write fails. */
  save: (settings: Settings) => Promise<void>;
}

export const useSettingsStore = create<SettingsState>()((set) => ({
  settings: undefined,
  load() {
    set({ settings: loadSettings() });
  },
  async save(settings) {
    await saveSettings(settings);
    set({ settings });
  },
}));
