import type { ConversationSource } from '@murphy/shared';

import { phoneCalendarDay, type CalendarDayOf } from './groupByDate';
import { factDate } from './memory';

/** How a cited conversation without a title is shown. */
const UNTITLED = 'Discussion sans titre';

/**
 * Where a cited message comes from, over its title in the list of the sources: « Tes discussions ·
 * 12 nov. », the year added when it is not the current one. The day is read in the phone's time
 * zone (`dayOf`, given by the tests).
 */
export function conversationSourceOrigin(
  source: ConversationSource,
  now: Date,
  dayOf: CalendarDayOf = phoneCalendarDay,
): string {
  return `Tes discussions · ${factDate(source.date, 'short', now, dayOf)}`;
}

/** The title of a cited conversation: « Discussion sans titre » when it has none. */
export function conversationSourceTitle(source: ConversationSource): string {
  return source.title ?? UNTITLED;
}

/**
 * What screen readers say of a cited conversation in the list: « Source 1 : tes discussions,
 * 12 novembre, Recette du far breton », or « discussion supprimée » in place of the title once the
 * server no longer has it.
 */
export function conversationSourceLabel(
  source: ConversationSource,
  now: Date,
  deleted: boolean,
  dayOf: CalendarDayOf = phoneCalendarDay,
): string {
  const what = deleted ? 'discussion supprimée' : conversationSourceTitle(source);
  return `Source ${String(source.number)} : tes discussions, ${factDate(source.date, 'long', now, dayOf)}, ${what}`;
}
