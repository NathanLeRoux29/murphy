import { eq } from 'drizzle-orm';
import type { DrizzleDb } from './client';
import { settings } from './schema';

export interface SettingStore {
  /** Returns the stored value, or `undefined` when the key has never been written. */
  get(key: string): string | undefined;
  /** Inserts or replaces the value of the key. */
  put(key: string, value: string): void;
}

/** The owner's personality text. */
export const PERSONALITY_KEY = 'personality';

/** The settings of the morning briefing, as JSON (`BriefingSettings`). */
export const BRIEFING_KEY = 'briefing';

/** The voice Murphy speaks with, as JSON (`VoiceSettings`). */
export const VOICE_KEY = 'voice';

/** The settings of Gmail, as JSON: `{ alerts }`, the switch of the alerts of important mails. */
export const GMAIL_KEY = 'gmail';

export function createSettingStore(db: DrizzleDb): SettingStore {
  return {
    get(key) {
      const row = db.select().from(settings).where(eq(settings.key, key)).get();
      return row?.value;
    },
    put(key, value) {
      db.insert(settings)
        .values({ key, value })
        .onConflictDoUpdate({ target: settings.key, set: { value } })
        .run();
    },
  };
}
