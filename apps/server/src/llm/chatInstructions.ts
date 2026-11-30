import { DEFAULT_PERSONALITY, PERSONALITY_MAX_LENGTH } from '@murphy/shared';
import type { Db } from '../db/client.js';
import { PERSONALITY_KEY } from '../db/settings.js';

/**
 * The system instructions of a chat request: the stored personality, or the default one.
 * Defensive against values written outside the API (empty or oversized): they are not sent.
 */
export function chatInstructions(db: Db): string {
  const stored = db.settings.get(PERSONALITY_KEY)?.trim();
  if (!stored) return DEFAULT_PERSONALITY;
  // Truncated in code points, like the schema counts them, not in UTF-16 units.
  return Array.from(stored).slice(0, PERSONALITY_MAX_LENGTH).join('');
}
