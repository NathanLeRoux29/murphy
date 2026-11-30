import { DEFAULT_PERSONALITY } from '@murphy/shared';
import type { Db } from '../db/client.js';
import { PERSONALITY_KEY } from '../db/settings.js';

/** The system instructions of a chat request: the stored personality, or the default one. */
export function chatInstructions(db: Db): string {
  return db.settings.get(PERSONALITY_KEY) ?? DEFAULT_PERSONALITY;
}
