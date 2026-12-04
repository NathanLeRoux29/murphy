import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { groupedMemoryLine, isMemoryGrouped, memoryLine } from '../format/memoryLine';
import type { MemoryLineActions } from '../state/memoryLine';
import type { ChatMemoryEvent } from '../state/messages';
import { announcePolitely } from './announcePolitely';
import { MemoryGroupButton, MemoryLineButton } from './MemoryLineButton';
import { MemoryLinePanel } from './MemoryLinePanel';

/**
 * Once the reply is over, says what Murphy did to the memory card during it, once: its lines, or
 * a grouped line counting them (a retry keeps the lines of the reply, which are not said again).
 * Not during the reply, and not what the line showed when it mounted, nor what a reply read
 * again shows.
 */
function useMemoryAnnouncement(events: readonly ChatMemoryEvent[], live: boolean): void {
  const known = useRef<Set<string> | null>(null);
  const wasLive = useRef(live);
  useEffect(() => {
    if (known.current === null) {
      known.current = new Set(events.map((event) => event.id));
      wasLive.current = live;
      return;
    }
    if (live) {
      wasLive.current = true;
      return;
    }
    const seen = known.current;
    const fresh = events.filter((event) => !seen.has(event.id));
    for (const event of fresh) seen.add(event.id);
    if (wasLive.current && fresh.length > 0) {
      announcePolitely(
        isMemoryGrouped(fresh)
          ? groupedMemoryLine(fresh)
          : fresh.map((event) => memoryLine(event).label).join('. '),
      );
    }
    wasLive.current = false;
  }, [events, live]);
}

export interface MemoryLinesProps {
  /** What Murphy did to the memory card during the reply, in order. */
  events: readonly ChatMemoryEvent[];
  /** Whether the reply is coming: its lines are said once it is over. */
  live: boolean;
  actions: MemoryLineActions;
}

/**
 * The line « Murphy a retenu » under a reply, after the pill of the sources and « N étapes »:
 * one line per event up to two, a grouped line beyond (« Murphy a retenu 3 choses › »), which
 * opens their list. Touching a line opens its panel: correct, delete, undo. Outside the cell of
 * the message, like « Réessayer »: a screen reader reaches each line on its own. Mounted with the
 * reply, even before its first event, so that what comes during the reply is said at its end.
 */
export function MemoryLines({ events, live, actions }: MemoryLinesProps) {
  // The line touched; `null` for the list of a grouped line.
  const [opened, setOpened] = useState<{ eventId: string | null } | null>(null);
  useMemoryAnnouncement(events, live);
  if (events.length === 0) return null;

  return (
    <View testID="memory-lines">
      {isMemoryGrouped(events) ? (
        <MemoryGroupButton
          label={groupedMemoryLine(events)}
          onPress={() => {
            setOpened({ eventId: null });
          }}
        />
      ) : (
        events.map((event) => (
          <MemoryLineButton
            key={event.id}
            event={event}
            onPress={() => {
              setOpened({ eventId: event.id });
            }}
          />
        ))
      )}
      {opened !== null && (
        <MemoryLinePanel
          events={events}
          eventId={opened.eventId}
          actions={actions}
          onClose={() => {
            setOpened(null);
          }}
        />
      )}
    </View>
  );
}
