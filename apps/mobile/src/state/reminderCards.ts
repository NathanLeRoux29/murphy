import type { Reminder, ReminderStatus, Timer, TimerStatus } from '@murphy/shared';
import { create, type StoreApi, type UseBoundStore } from 'zustand';

import { remindersApi } from '../api';

/**
 * Where the reminders and the timers of the cards in the conversation stand now (#283): a card
 * keeps what Murphy did, but the reminder may have been cancelled since on the Rappels page, or a
 * timer stopped from its notification. The cards shown share one read of the server — the active
 * reminders, the past ones and the timers — made when a card shows and the last read is old, and
 * again after every synchronisation of the notifications (`refresh`). What a card did itself
 * (`mark`) stands above any read.
 */

/** What the store reads: the same three lists as the Rappels page. */
export interface ReminderCardsRead {
  reminders: Reminder[];
  past: Reminder[];
  timers: Timer[];
}

/** A reminder of a card: as read, or `gone` once the server no longer knows it. */
export type ReminderCardStatus = ReminderStatus | 'gone';

/** What one read gave, and when it started: what it does not hold is only known after. */
interface Known {
  startedAt: number;
  reminders: Readonly<Record<string, ReminderStatus>>;
  timers: Readonly<Record<string, TimerStatus>>;
}

export interface ReminderCardsState {
  known: Known | null;
  /** What the cards did themselves: a stop queued offline is not on the server yet. */
  local: {
    reminders: Readonly<Record<string, ReminderCardStatus>>;
    timers: Readonly<Record<string, TimerStatus>>;
  };
  /** When each card was first shown: a read started before says nothing of a newer reminder. */
  seen: Readonly<Record<string, number>>;
  /** A card shows: its ids are followed, read when needed. Gives back how to stop following. */
  watch(ids: readonly string[]): () => void;
  /** Reads again if a card shows; otherwise the next card to show will. */
  refresh(): void;
  /** What a card did: the reminder cancelled or gone, the timer stopped. */
  mark(
    change:
      { reminder: string; status: ReminderCardStatus } | { timer: string; status: TimerStatus },
  ): void;
}

export type ReminderCardsStore = UseBoundStore<StoreApi<ReminderCardsState>>;

/** A read younger than this serves the cards that come to show. */
const FRESH_MS = 30_000;

export function createReminderCardsStore(deps: {
  read: () => Promise<ReminderCardsRead>;
  now: () => number;
}): ReminderCardsStore {
  let watchers = 0;
  /** A read on its way; a second asked meanwhile runs once it is over. */
  let reading = false;
  let rerun = false;
  /** No card showed at the last `refresh`: the read kept is no longer sure. */
  let stale = false;

  return create<ReminderCardsState>((set, get) => {
    function read(): void {
      if (reading) {
        rerun = true;
        return;
      }
      reading = true;
      stale = false;
      const startedAt = deps.now();
      deps.read().then(
        (value) => {
          set({
            known: {
              startedAt,
              reminders: Object.fromEntries(
                [...value.reminders, ...value.past].map((one) => [one.id, one.status]),
              ),
              timers: Object.fromEntries(value.timers.map((one) => [one.id, one.status])),
            },
          });
          over();
        },
        () => {
          // Rien à dire : la carte garde ce qu'elle sait, la prochaine lecture refera l'essai.
          over();
        },
      );
    }

    function over(): void {
      reading = false;
      if (rerun) {
        rerun = false;
        read();
      }
    }

    /** Whether the cards of these ids need a new read. */
    function needsRead(ids: readonly string[]): boolean {
      const { known, seen } = get();
      if (known === null || stale || deps.now() - known.startedAt > FRESH_MS) return true;
      return ids.some(
        (id) =>
          known.reminders[id] === undefined &&
          known.timers[id] === undefined &&
          known.startedAt < (seen[id] ?? 0),
      );
    }

    return {
      known: null,
      local: { reminders: {}, timers: {} },
      seen: {},
      watch(ids) {
        watchers += 1;
        const now = deps.now();
        const fresh = ids.filter((id) => get().seen[id] === undefined);
        if (fresh.length > 0) {
          set({ seen: { ...get().seen, ...Object.fromEntries(fresh.map((id) => [id, now])) } });
        }
        if (needsRead(ids) || (reading && fresh.length > 0)) read();
        let released = false;
        return () => {
          if (released) return;
          released = true;
          watchers -= 1;
        };
      },
      refresh() {
        if (watchers === 0) {
          stale = true;
          return;
        }
        read();
      },
      mark(change) {
        const { local } = get();
        set({
          local:
            'reminder' in change
              ? { ...local, reminders: { ...local.reminders, [change.reminder]: change.status } }
              : { ...local, timers: { ...local.timers, [change.timer]: change.status } },
        });
      },
    };
  });
}

/** Whether what a read does not hold says the item is gone: only a read started after it showed. */
function absentForSure(state: ReminderCardsState, id: string): boolean {
  const { known } = state;
  const seen = state.seen[id];
  return known !== null && seen !== undefined && known.startedAt >= seen;
}

/** Where the reminder of a card stands; active until a read says otherwise. */
export function reminderCardStatus(state: ReminderCardsState, id: string): ReminderCardStatus {
  const local = state.local.reminders[id];
  if (local !== undefined) return local;
  const read = state.known?.reminders[id];
  if (read !== undefined) return read;
  return absentForSure(state, id) ? 'gone' : 'active';
}

/**
 * Where the timer of a card stands: running until its end, unless a read or the card says it was
 * stopped. The server keeps the stopped ones out of its list, and the ones done long ago: absent
 * before its end, it was stopped; after, it is over.
 */
export function timerCardStatus(
  state: ReminderCardsState,
  timer: { id: string; endsAt: string },
  now: number,
): TimerStatus {
  const endsAt = Date.parse(timer.endsAt);
  const local = state.local.timers[timer.id];
  if (local !== undefined) return local;
  const read = state.known?.timers[timer.id];
  if (read === 'cancelled' || read === 'done') return read;
  if (read === undefined && state.known !== null && absentForSure(state, timer.id)) {
    return endsAt > state.known.startedAt ? 'cancelled' : 'done';
  }
  return endsAt > now ? 'running' : 'done';
}

/** The app's store, over the real server. */
export const reminderCardsStore = createReminderCardsStore({
  read: async () => {
    const [reminders, past, timers] = await Promise.all([
      remindersApi.listReminders(),
      remindersApi.listPastReminders(),
      remindersApi.listTimers(),
    ]);
    return { reminders, past, timers };
  },
  now: () => Date.now(),
});
