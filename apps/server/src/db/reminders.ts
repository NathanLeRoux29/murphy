import {
  MAX_ACTIVE_REMINDERS,
  MAX_REMINDER_TEXT_LENGTH,
  MAX_RUNNING_TIMERS,
  MAX_TIMER_DURATION_MS,
  MAX_TIMER_LABEL_LENGTH,
  MIN_TIMER_DURATION_MS,
  PAST_REMINDERS_LIMIT,
  reminderRepeatSchema,
  reminderSchema,
  reminderTextSchema,
  timeOfDaySchema,
  timerSchema,
  type Reminder,
  type ReminderRepeat,
  type Timer,
} from '@murphy/shared';
import { and, asc, desc, eq, gt, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { minutesOfDay, nextOccurrence, onOccurrence } from '@murphy/shared';
import type { DrizzleDb } from './client';
import { readJson } from './json';
import { reminders, timers } from './schema';

/**
 * Why a write was refused: a text, a repetition, an instant or a duration the schemas refuse
 * (`invalid`), a time zone Intl does not know (`invalid_zone`), a card full (`full`), or a
 * reminder, a timer it does not hold (`not_found`), or one already `done` or `cancelled`
 * (`conflict`).
 */
export type ReminderRefusal = 'invalid' | 'invalid_zone' | 'full' | 'not_found' | 'conflict';

/** A write the reminders or the timers refused, nothing written: its message is French, for the owner. */
export class ReminderError extends Error {
  constructor(
    readonly reason: ReminderRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'ReminderError';
  }
}

/** Why a reminder's text is refused, for the owner: the rule of the memory's facts. */
const INVALID_REMINDER_TEXT = `Le texte doit tenir sur une ligne, entre 1 et ${String(MAX_REMINDER_TEXT_LENGTH)} caractères.`;
const INVALID_TIMER_LABEL = `Le libellé doit tenir sur une ligne, entre 1 et ${String(MAX_TIMER_LABEL_LENGTH)} caractères.`;
const INVALID_TIMER_DURATION = 'Le minuteur dure d’une seconde à vingt-quatre heures.';
const INVALID_ZONE = 'Fuseau horaire inconnu.';
const REMINDERS_FULL = `Tu as déjà ${String(MAX_ACTIVE_REMINDERS)} rappels actifs. Termine ou annule d’abord un rappel.`;
const TIMERS_FULL = `Tu as déjà ${String(MAX_RUNNING_TIMERS)} minuteurs en cours. Arrête-en un d’abord.`;
const REMINDER_NOT_FOUND = 'Rappel introuvable.';
const TIMER_NOT_FOUND = 'Minuteur introuvable.';
const REMINDER_CLOSED = 'Ce rappel est fait ou annulé : il ne se change plus.';
const TIMER_DONE = 'Ce minuteur est déjà terminé.';
const TIMER_CANCELLED = 'Ce minuteur est déjà annulé.';

/** Whether Intl reads `zone` as a time zone; the empty string and the made-up ones do not. */
function isValidTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone === '' || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('fr-FR', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

type ReminderRow = typeof reminders.$inferSelect;
type TimerRow = typeof timers.$inferSelect;

/** The reminder as the app reads it, `undefined` when a column does not parse. */
function toReminder(row: ReminderRow): Reminder | undefined {
  const hour = Math.floor(row.anchorMinutes / 60);
  const minute = row.anchorMinutes % 60;
  const parsed = reminderSchema.safeParse({
    id: row.id,
    text: row.text,
    dueAt: new Date(row.dueAt).toISOString(),
    timeZone: row.timeZone,
    repeat: readJson(row.repeat),
    status: row.status,
    doneAt: row.doneAt === null ? null : new Date(row.doneAt).toISOString(),
    // The hour of the series, the one the app programs the next occurrences from: `dueAt` drifts
    // from it after a report or a catch-up, the anchor does not.
    seriesTime: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  });
  return parsed.success ? parsed.data : undefined;
}

/** The timer as the app reads it, `undefined` when a column does not parse. */
function toTimer(row: TimerRow): Timer | undefined {
  const parsed = timerSchema.safeParse({
    id: row.id,
    label: row.label,
    endsAt: new Date(row.endsAt).toISOString(),
    status: row.status,
  });
  return parsed.success ? parsed.data : undefined;
}

/** The text of a reminder, once checked: one line, 1 to 120 characters, nothing hidden. */
function checkedText(text: string, message: string): string {
  const parsed = reminderTextSchema.safeParse(text);
  if (!parsed.success) throw new ReminderError('invalid', message);
  return parsed.data;
}

function checkedRepeat(repeat: ReminderRepeat): ReminderRepeat {
  const parsed = reminderRepeatSchema.safeParse(repeat);
  if (!parsed.success) throw new ReminderError('invalid', 'Répétition invalide.');
  return parsed.data;
}

/** The hour of a series, as `HH:mm` gives it, in minutes from midnight. */
function checkedSeriesMinutes(seriesTime: string): number {
  const parsed = timeOfDaySchema.safeParse(seriesTime);
  if (!parsed.success) throw new ReminderError('invalid', 'Heure de la série invalide.');
  return Number(parsed.data.slice(0, 2)) * 60 + Number(parsed.data.slice(3));
}

function checkedDueAt(dueAt: number): number {
  if (!Number.isFinite(dueAt)) throw new ReminderError('invalid', 'Date du rappel invalide.');
  return dueAt;
}

/** A row this code has just written is always readable: if not, it is a bug of its own. */
function requireReminder(row: ReminderRow): Reminder {
  const reminder = toReminder(row);
  if (reminder === undefined) throw new Error('Rappel illisible.');
  return reminder;
}

/** A timer row this code has just written, always readable like the others. */
function requireTimer(row: TimerRow): Timer {
  const timer = toTimer(row);
  if (timer === undefined) throw new Error('Minuteur illisible.');
  return timer;
}

export interface ReminderStore {
  /** The active reminders, the next to ring first; a repeating one late moves to its next ring. */
  list(): Reminder[];
  /**
   * The reminders done or cancelled, the most recently due first: the last `PAST_REMINDERS_LIMIT`,
   * or, given `ids`, those of these ids alone, whatever their age (#527).
   */
  listPast(options?: { ids?: readonly string[] }): Reminder[];
  get(id: string): Reminder | undefined;
  count(): number;
  /**
   * A reminder, from its text, the instant of its first ring, its time zone and its repetition.
   * A repeating one whose instant has gone by is set on its next occurrence at once. The hour of
   * the series is the one of `dueAt` in the zone, unless `seriesTime` says it: the hour asked
   * when the change of clock carried the first ring past a gap (02:30 rung at 03:30).
   */
  create(input: {
    text: string;
    dueAt: number;
    timeZone: string;
    repeat: ReminderRepeat;
    seriesTime?: string;
  }): Reminder;
  /**
   * Changes the text, the instant, the time zone or the repetition of an active reminder: the
   * others are refused. A repeating one moved in the past is set on its next occurrence.
   */
  update(
    id: string,
    change: { text?: string; dueAt?: number; timeZone?: string; repeat?: ReminderRepeat },
  ): Reminder;
  /**
   * « Fait »: a simple reminder is done; a repeating one is set on its next occurrence and stays
   * active, `doneAt` telling when it was last done. `occurrence` is the instant of the occurrence
   * being acknowledged, the `dueAt` the app read when it rang: one already behind — the catch-up
   * moved on between the ring and the « Fait », or the same occurrence acknowledged twice — only
   * writes `doneAt`, and the next ring does not skip.
   */
  markDone(id: string, occurrence: number): Reminder;
  /**
   * Puts the next ring of an active reminder off, from the occurrence said — the `dueAt` the app
   * read when the reminder rang, like « Fait »: one already behind, or one the catch-up has
   * moved past, starts the report from now; one still to come starts it from itself. The hour
   * of the series stays.
   */
  snooze(id: string, minutes: 10 | 60, occurrence: number): Reminder;
  /** Cancels an active reminder, which both lists leave. */
  cancel(id: string): Reminder;
}

export function createReminderStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
): ReminderStore {
  function countActive(): number {
    return (
      db
        .select({ total: sql<number>`count(*)` })
        .from(reminders)
        .where(eq(reminders.status, 'active'))
        .get()?.total ?? 0
    );
  }

  function requireRow(id: string): ReminderRow {
    const row = db.select().from(reminders).where(eq(reminders.id, id)).get();
    if (row === undefined) throw new ReminderError('not_found', REMINDER_NOT_FOUND);
    return row;
  }

  function writeRow(id: string, set: Partial<ReminderRow>): ReminderRow {
    const [row] = db
      .update(reminders)
      .set({ ...set, updatedAt: now() })
      .where(eq(reminders.id, id))
      .returning()
      .all();
    if (row === undefined) throw new ReminderError('not_found', REMINDER_NOT_FOUND);
    return row;
  }

  /**
   * A repeating reminder whose time has gone by moves to its next occurrence, once: the missed
   * ones are never made up, and the hour of the series, the anchor, is kept. A simple reminder
   * stays where it is, until « Fait » or « Annuler ».
   */
  function advance(row: ReminderRow, reminder: Reminder): Reminder {
    if (reminder.status !== 'active' || reminder.repeat.kind === 'none' || row.dueAt > now()) {
      return reminder;
    }
    const next = nextOccurrence({
      dueAt: row.dueAt,
      now: now(),
      anchorMinutes: row.anchorMinutes,
      repeat: reminder.repeat,
      timeZone: row.timeZone,
    });
    const written = writeRow(row.id, { dueAt: next });
    return toReminder(written) ?? reminder;
  }

  return {
    list() {
      return db.transaction(() => {
        const rows = db
          .select()
          .from(reminders)
          .where(eq(reminders.status, 'active'))
          .orderBy(asc(reminders.dueAt), asc(reminders.createdAt))
          .all();
        // The SQL orders by the instant as it was stored: a late repeating one the catch-up
        // moves to the next morning would come before a simple one of today. Ordered again,
        // once every next ring is known.
        return rows
          .flatMap((row) => {
            const reminder = toReminder(row);
            return reminder === undefined ? [] : [advance(row, reminder)];
          })
          .sort((left, right) => Date.parse(left.dueAt) - Date.parse(right.dueAt));
      });
    },
    listPast({ ids } = {}) {
      const past = ne(reminders.status, 'active');
      return db
        .select()
        .from(reminders)
        .where(ids === undefined ? past : and(past, inArray(reminders.id, [...ids])))
        .orderBy(desc(reminders.dueAt))
        .limit(ids === undefined ? PAST_REMINDERS_LIMIT : ids.length)
        .all()
        .flatMap((row) => {
          const reminder = toReminder(row);
          return reminder === undefined ? [] : [reminder];
        });
    },
    get(id) {
      const row = db.select().from(reminders).where(eq(reminders.id, id)).get();
      if (row === undefined) return undefined;
      const reminder = toReminder(row);
      return reminder === undefined ? undefined : advance(row, reminder);
    },
    count: countActive,
    create(input) {
      const text = checkedText(input.text, INVALID_REMINDER_TEXT);
      const repeat = checkedRepeat(input.repeat);
      const dueAt = checkedDueAt(input.dueAt);
      const seriesMinutes =
        input.seriesTime === undefined ? undefined : checkedSeriesMinutes(input.seriesTime);
      if (!isValidTimeZone(input.timeZone)) throw new ReminderError('invalid_zone', INVALID_ZONE);
      return db.transaction(() => {
        let dueAtMs = dueAt;
        // The hour of the series is the one asked for, and a repeating one stands on its rule:
        // a Monday-and-Wednesday asked for a Tuesday rings on the Wednesday, at the hour asked.
        const anchorMinutes = seriesMinutes ?? minutesOfDay(dueAtMs, input.timeZone);
        if (repeat.kind !== 'none') {
          if (dueAtMs <= now()) {
            // Created late: the first ring is the next occurrence, never a burst of missed ones.
            dueAtMs = nextOccurrence({
              dueAt: dueAtMs,
              now: now(),
              anchorMinutes,
              repeat,
              timeZone: input.timeZone,
            });
          } else if (!onOccurrence(dueAtMs, repeat, input.timeZone)) {
            dueAtMs = nextOccurrence({
              dueAt: dueAtMs,
              now: dueAtMs,
              anchorMinutes,
              repeat,
              timeZone: input.timeZone,
            });
          }
        }
        if (countActive() >= MAX_ACTIVE_REMINDERS) throw new ReminderError('full', REMINDERS_FULL);
        const timestamp = now();
        const row = db
          .insert(reminders)
          .values({
            id: newId(),
            text,
            dueAt: dueAtMs,
            anchorMinutes,
            timeZone: input.timeZone,
            repeat: JSON.stringify(repeat),
            status: 'active',
            doneAt: null,
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .returning()
          .get();
        return requireReminder(row);
      });
    },
    update(id, change) {
      const text =
        change.text === undefined ? undefined : checkedText(change.text, INVALID_REMINDER_TEXT);
      const repeat = change.repeat === undefined ? undefined : checkedRepeat(change.repeat);
      const dueAt = change.dueAt === undefined ? undefined : checkedDueAt(change.dueAt);
      if (change.timeZone !== undefined && !isValidTimeZone(change.timeZone)) {
        throw new ReminderError('invalid_zone', INVALID_ZONE);
      }
      return db.transaction(() => {
        const row = requireRow(id);
        const current = toReminder(row);
        if (current === undefined) throw new ReminderError('invalid', 'Rappel illisible.');
        if (row.status !== 'active') throw new ReminderError('conflict', REMINDER_CLOSED);
        const nextRepeat = repeat ?? current.repeat;
        const timeZone = change.timeZone ?? row.timeZone;
        const zoneChanged = change.timeZone !== undefined && change.timeZone !== row.timeZone;
        let dueAtMs = dueAt ?? row.dueAt;
        // An instant moved carries the hour of the series with it; a repetition changed keeps it.
        let anchorMinutes = dueAt === undefined ? row.anchorMinutes : minutesOfDay(dueAt, timeZone);
        if (zoneChanged && dueAt === undefined) {
          if (nextRepeat.kind === 'none') {
            // A simple one keeps its instant: the anchor follows it, whose local hour the change
            // of zone moved.
            anchorMinutes = minutesOfDay(row.dueAt, timeZone);
          } else {
            // The hour of the series is the one kept, read in the new zone; the instant is re-set
            // on the next occurrence at that hour. The kept one would ring at another hour, and
            // again at the hour of the series — twice the same day.
            dueAtMs = nextOccurrence({
              dueAt: row.dueAt,
              now: now(),
              anchorMinutes,
              repeat: nextRepeat,
              timeZone,
            });
          }
        }
        if (nextRepeat.kind !== 'none') {
          if (dueAtMs <= now()) {
            dueAtMs = nextOccurrence({
              dueAt: dueAtMs,
              now: now(),
              anchorMinutes,
              repeat: nextRepeat,
              timeZone,
            });
          } else if (
            (dueAt !== undefined || repeat !== undefined) &&
            !onOccurrence(dueAtMs, nextRepeat, timeZone)
          ) {
            // The instant asked for, or the repetition now in force, stands off the rule: the
            // ring moves to the first occurrence of the rule, at the hour of the series.
            dueAtMs = nextOccurrence({
              dueAt: dueAtMs,
              now: dueAtMs,
              anchorMinutes,
              repeat: nextRepeat,
              timeZone,
            });
          }
        }
        return requireReminder(
          writeRow(id, {
            ...(text === undefined ? {} : { text }),
            dueAt: dueAtMs,
            anchorMinutes,
            ...(change.timeZone === undefined ? {} : { timeZone: change.timeZone }),
            repeat: JSON.stringify(nextRepeat),
          }),
        );
      });
    },
    markDone(id, occurrence) {
      return db.transaction(() => {
        const row = requireRow(id);
        const current = toReminder(row);
        if (current === undefined) throw new ReminderError('invalid', 'Rappel illisible.');
        if (row.status !== 'active') throw new ReminderError('conflict', REMINDER_CLOSED);
        const doneAt = now();
        if (current.repeat.kind === 'none') {
          return requireReminder(writeRow(id, { status: 'done', doneAt }));
        }
        if (occurrence < row.dueAt) {
          // The occurrence acknowledged is already behind: the catch-up moved on between the
          // ring and the « Fait », or this occurrence was acknowledged twice. The next ring,
          // already set on the following one, does not skip.
          return requireReminder(writeRow(id, { doneAt }));
        }
        const next = nextOccurrence({
          dueAt: row.dueAt,
          now: doneAt,
          anchorMinutes: row.anchorMinutes,
          repeat: current.repeat,
          timeZone: row.timeZone,
        });
        return requireReminder(writeRow(id, { dueAt: next, doneAt }));
      });
    },
    snooze(id, minutes, occurrence) {
      return db.transaction(() => {
        const row = requireRow(id);
        const current = toReminder(row);
        if (current === undefined) throw new ReminderError('invalid', 'Rappel illisible.');
        if (row.status !== 'active') throw new ReminderError('conflict', REMINDER_CLOSED);
        // The report carries the occurrence it puts off, like « Fait »: one gone by — rung, maybe
        // already passed by the catch-up of a read — starts from now; one still to come, asked
        // before the hour, starts from itself, or the day would ring twice, once at the reported
        // hour and again at the hour of the series. The same report sent twice lands at the same
        // place either way. Only the next ring moves, the anchor — the hour of the series — stays
        // where it was.
        const from = occurrence > now() ? occurrence : now();
        return requireReminder(writeRow(id, { dueAt: from + minutes * 60_000 }));
      });
    },
    cancel(id) {
      return db.transaction(() => {
        const row = requireRow(id);
        const current = toReminder(row);
        if (current === undefined) throw new ReminderError('invalid', 'Rappel illisible.');
        if (row.status !== 'active') throw new ReminderError('conflict', REMINDER_CLOSED);
        return requireReminder(writeRow(id, { status: 'cancelled' }));
      });
    },
  };
}

/** How long a timer done stays listed after it rang: the app shows « terminé » while it is fresh. */
const TIMER_GRACE_MS = 60 * 60 * 1_000;

export interface TimerStore {
  /**
   * The timers still running, and those done for less than an hour, the next to end first; a
   * cancelled one, and a done one whose hour of grace has passed, stay out.
   */
  list(): Timer[];
  get(id: string): Timer | undefined;
  /** A timer, from its label and how long it runs; refused once the running ones are at the cap. */
  create(input: { label?: string | null; durationMs: number }): Timer;
  /** Stops a running timer; a done or cancelled one is refused. */
  cancel(id: string): Timer;
}

export function createTimerStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
): TimerStore {
  /** The timers still running, whose end has passed: they become `done` as they are read. */
  function sweepDone(): void {
    db.update(timers)
      .set({ status: 'done', updatedAt: now() })
      .where(and(eq(timers.status, 'running'), lte(timers.endsAt, now())))
      .run();
  }

  function requireRow(id: string): TimerRow {
    const row = db.select().from(timers).where(eq(timers.id, id)).get();
    if (row === undefined) throw new ReminderError('not_found', TIMER_NOT_FOUND);
    return row;
  }

  return {
    list() {
      return db.transaction(() => {
        sweepDone();
        return db
          .select()
          .from(timers)
          .where(
            and(
              ne(timers.status, 'cancelled'),
              or(eq(timers.status, 'running'), gt(timers.endsAt, now() - TIMER_GRACE_MS)),
            ),
          )
          .orderBy(asc(timers.endsAt), asc(timers.createdAt))
          .all()
          .flatMap((row) => {
            const timer = toTimer(row);
            return timer === undefined ? [] : [timer];
          });
      });
    },
    get(id) {
      return db.transaction(() => {
        const row = db.select().from(timers).where(eq(timers.id, id)).get();
        if (row === undefined) return undefined;
        if (row.status === 'running' && row.endsAt <= now()) {
          return toTimer(
            db
              .update(timers)
              .set({ status: 'done', updatedAt: now() })
              .where(eq(timers.id, id))
              .returning()
              .get(),
          );
        }
        return toTimer(row);
      });
    },
    create(input) {
      let label: string | null = null;
      if (input.label !== undefined && input.label !== null) {
        label = checkedText(input.label, INVALID_TIMER_LABEL);
      }
      const { durationMs } = input;
      if (
        !Number.isInteger(durationMs) ||
        durationMs < MIN_TIMER_DURATION_MS ||
        durationMs > MAX_TIMER_DURATION_MS
      ) {
        throw new ReminderError('invalid', INVALID_TIMER_DURATION);
      }
      return db.transaction(() => {
        sweepDone();
        const running =
          db
            .select({ total: sql<number>`count(*)` })
            .from(timers)
            .where(eq(timers.status, 'running'))
            .get()?.total ?? 0;
        if (running >= MAX_RUNNING_TIMERS) throw new ReminderError('full', TIMERS_FULL);
        const timestamp = now();
        const row = db
          .insert(timers)
          .values({
            id: newId(),
            label,
            endsAt: timestamp + durationMs,
            status: 'running',
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .returning()
          .get();
        return requireTimer(row);
      });
    },
    cancel(id) {
      const row = requireRow(id);
      if (row.status === 'done') throw new ReminderError('conflict', TIMER_DONE);
      if (row.status === 'cancelled') throw new ReminderError('conflict', TIMER_CANCELLED);
      if (row.endsAt <= now()) {
        // The end passed while nobody read the timer: it is written done — outside any
        // transaction, so that the refusal cannot take the write back — and refused like the
        // others that are over. Only a running one is written: a timer another writer turned
        // cancelled between the read and this write keeps its state.
        db.update(timers)
          .set({ status: 'done', updatedAt: now() })
          .where(and(eq(timers.id, id), eq(timers.status, 'running')))
          .run();
        throw new ReminderError('conflict', TIMER_DONE);
      }
      return db.transaction(() => {
        const [written] = db
          .update(timers)
          .set({ status: 'cancelled', updatedAt: now() })
          .where(and(eq(timers.id, id), eq(timers.status, 'running')))
          .returning()
          .all();
        if (written === undefined) throw new ReminderError('conflict', TIMER_DONE);
        return requireTimer(written);
      });
    },
  };
}
