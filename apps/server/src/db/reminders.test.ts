import {
  MAX_ACTIVE_REMINDERS,
  MAX_RUNNING_TIMERS,
  PAST_REMINDERS_LIMIT,
  reminderSchema,
  timerSchema,
  type Timer,
} from '@murphy/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db, type DrizzleDb } from './client';
import { createTimerStore, ReminderError, type ReminderRefusal } from './reminders';
import * as schema from './schema';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

function makeIds() {
  let counter = 0;
  return () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
}

/** The reminder error `fn` throws; any other error is thrown again. */
function refusal(fn: () => unknown): ReminderRefusal {
  try {
    fn();
  } catch (error) {
    if (error instanceof ReminderError) return error.reason;
    throw error;
  }
  throw new Error('Not refused.');
}

/**
 * A db whose first read of a row is followed by `flip`, run once: another writer has slipped in
 * between the read and the write that follows it, the way a second connection would.
 */
function dbRacingOnRead(inner: DrizzleDb, flip: () => void): DrizzleDb {
  const wrap = (built: object): unknown =>
    new Proxy(built, {
      get(chain, property): unknown {
        const value = (chain as Record<string | symbol, unknown>)[property];
        if (typeof value !== 'function') return value;
        return (...callArgs: unknown[]) => {
          const result = (value as (...args: unknown[]) => unknown).apply(chain, callArgs);
          if (property === 'get' || property === 'all' || property === 'run') {
            flip();
            return result;
          }
          return result !== null && typeof result === 'object' ? wrap(result) : result;
        };
      },
    });
  return new Proxy(inner, {
    get(target, property): unknown {
      if (property !== 'select') return Reflect.get(target, property);
      const select = Reflect.get(target, property) as (...selectArgs: unknown[]) => object;
      return (...selectArgs: unknown[]) => wrap(select.bind(target)(...selectArgs));
    },
  });
}

describe('ReminderStore', () => {
  let db: Db;
  let clock: number;

  beforeEach(() => {
    clock = 1_000;
    const ids = makeIds();
    db = createDb(':memory:', {
      migrationsFolder,
      now: () => clock,
      newId: ids,
    });
  });
  afterEach(() => {
    db.close();
  });

  /** Moves the clock to `instant`, in milliseconds since the epoch. */
  function at(instant: number): void {
    clock = instant;
  }

  /** The instant of a Paris wall time, on a winter day (UTC+1): `dueAt('2026-12-14', 7)` is 06:00 UTC. */
  function dueAt(day: string, hour: number, minute = 0): number {
    return (
      Date.parse(
        `${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`,
      ) -
      60 * 60 * 1_000
    );
  }

  describe('create', () => {
    it('saves a reminder, its text trimmed and its repetition none by default', () => {
      at(dueAt('2026-12-14', 7));
      const reminder = db.reminders.create({
        text: '  Appeler le garage  ',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      expect(reminderSchema.parse(reminder)).toEqual({
        id: expect.any(String) as unknown,
        text: 'Appeler le garage',
        dueAt: '2026-12-14T06:00:00.000Z',
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
        status: 'active',
        doneAt: null,
        seriesTime: '07:00',
      });
    });

    it('keeps the hour of the series it is given, when the change of clock moved the first ring', () => {
      // 02:30 does not exist in Paris on 2027-03-28: the first ring stands at 03:30 (01:30 UTC),
      // the series stays at 02:30.
      at(Date.UTC(2027, 2, 1));
      const reminder = db.reminders.create({
        text: 'Prendre le médicament',
        dueAt: Date.UTC(2027, 2, 28, 1, 30),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
        seriesTime: '02:30',
      });
      expect(reminder).toMatchObject({ dueAt: '2027-03-28T01:30:00.000Z', seriesTime: '02:30' });
    });

    it('refuses an hour of the series it cannot read', () => {
      expect(
        refusal(() =>
          db.reminders.create({
            text: 'Prendre le médicament',
            dueAt: dueAt('2026-12-14', 7),
            timeZone: 'Europe/Paris',
            repeat: { kind: 'daily' },
            seriesTime: '25:00',
          }),
        ),
      ).toBe('invalid');
    });

    it('refuses a text that is empty, over-long or holds a hidden character', () => {
      const due = dueAt('2026-12-14', 7);
      expect(
        refusal(() =>
          db.reminders.create({
            text: '   ',
            dueAt: due,
            timeZone: 'Europe/Paris',
            repeat: { kind: 'none' },
          }),
        ),
      ).toBe('invalid');
      expect(
        refusal(() =>
          db.reminders.create({
            text: 'a'.repeat(121),
            dueAt: due,
            timeZone: 'Europe/Paris',
            repeat: { kind: 'none' },
          }),
        ),
      ).toBe('invalid');
      expect(
        refusal(() =>
          db.reminders.create({
            text: 'invisi\u200bble',
            dueAt: due,
            timeZone: 'Europe/Paris',
            repeat: { kind: 'none' },
          }),
        ),
      ).toBe('invalid');
    });

    it('refuses a time zone Intl does not know', () => {
      expect(
        refusal(() =>
          db.reminders.create({
            text: 'Rappel',
            dueAt: dueAt('2026-12-14', 7),
            timeZone: 'Mars/Olympus',
            repeat: { kind: 'none' },
          }),
        ),
      ).toBe('invalid_zone');
    });

    it('refuses the reminder beyond the cap of active reminders', () => {
      for (let index = 0; index < MAX_ACTIVE_REMINDERS; index += 1) {
        db.reminders.create({
          text: `Rappel ${String(index)}`,
          dueAt: dueAt('2026-12-14', 7) + index * 60_000,
          timeZone: 'Europe/Paris',
          repeat: { kind: 'none' },
        });
      }
      expect(
        refusal(() =>
          db.reminders.create({
            text: 'Un de trop',
            dueAt: dueAt('2026-12-14', 7),
            timeZone: 'Europe/Paris',
            repeat: { kind: 'none' },
          }),
        ),
      ).toBe('full');
    });

    it('normalizes a repeating reminder created late, to its next occurrence', () => {
      // A daily reminder of 07:00 in Paris, created on December 14th at 08:00 local: it rings the
      // day after, at 07:00.
      at(dueAt('2026-12-14', 8));
      const reminder = db.reminders.create({
        text: 'Sortir les poubelles',
        dueAt: dueAt('2026-12-10', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      expect(reminder.dueAt).toBe('2026-12-15T06:00:00.000Z');
    });

    it('keeps a simple reminder created late, the app showing it as gone by', () => {
      at(dueAt('2026-12-14', 8));
      const reminder = db.reminders.create({
        text: 'Déjà passé',
        dueAt: dueAt('2026-12-10', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      expect(reminder.dueAt).toBe('2026-12-10T06:00:00.000Z');
      expect(reminder.status).toBe('active');
    });

    it('sets the first ring of a repeating one on the first occurrence of its rule', () => {
      // Mondays and Wednesdays at 08:00, created with a Tuesday: it rings on the Wednesday. The
      // 15th of every month, created with the 3rd: it rings on the 15th.
      at(dueAt('2026-12-01', 8));
      const weekly = db.reminders.create({
        text: 'Semaine',
        dueAt: dueAt('2026-12-15', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'weekly', weekdays: [1, 3] },
      });
      expect(weekly.dueAt).toBe('2026-12-16T06:00:00.000Z');
      const monthly = db.reminders.create({
        text: 'Mois',
        dueAt: dueAt('2026-12-03', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'monthly', monthDay: 15 },
      });
      expect(monthly.dueAt).toBe('2026-12-15T06:00:00.000Z');
    });
  });

  describe('list and listPast', () => {
    it('lists the active reminders, the next to ring first, and the past ones apart', () => {
      const first = db.reminders.create({
        text: 'Premier',
        dueAt: dueAt('2026-12-15', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      const second = db.reminders.create({
        text: 'Second',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      const done = db.reminders.create({
        text: 'Fait',
        dueAt: dueAt('2026-12-13', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      db.reminders.markDone(done.id, dueAt('2026-12-13', 7));
      expect(db.reminders.list().map((reminder) => reminder.id)).toEqual([second.id, first.id]);
      expect(db.reminders.listPast().map((reminder) => reminder.id)).toEqual([done.id]);
    });

    it(`lists the ${String(PAST_REMINDERS_LIMIT)} past reminders most recently due, or those of the ids asked, whatever their age (#527)`, () => {
      const past = Array.from({ length: PAST_REMINDERS_LIMIT + 2 }, (_, index) => {
        const reminder = db.reminders.create({
          text: `Rappel ${String(index)}`,
          dueAt: Date.UTC(2026, 0, 1) + index * 60_000,
          timeZone: 'Europe/Paris',
          repeat: { kind: 'none' },
        });
        db.reminders.cancel(reminder.id);
        return reminder;
      });
      const recent = db.reminders.listPast();
      expect(recent).toHaveLength(PAST_REMINDERS_LIMIT);
      expect(recent[0]?.id).toBe(past.at(-1)?.id);
      expect(recent.map(({ id }) => id)).not.toContain(past[0]?.id);

      const active = db.reminders.create({
        text: 'Encore actif',
        dueAt: dueAt('2026-12-20', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      const asked = db.reminders.listPast({
        ids: [past[0]?.id ?? '', past[1]?.id ?? '', active.id, UNKNOWN_ID],
      });
      expect(asked.map(({ id }) => id)).toEqual([past[1]?.id, past[0]?.id]);
    });

    it('advances a repeating reminder whose time has gone by, once, when it is read', () => {
      // A daily reminder of 08:00, seen three days later: its dueAt has moved to the next
      // morning, and the past list does not hold it.
      db.reminders.create({
        text: 'Quotidien',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      at(dueAt('2026-12-17', 8));
      const [reminder] = db.reminders.list();
      expect(reminder?.dueAt).toBe('2026-12-18T06:00:00.000Z');
      // The advance is written: the next read does not move it again.
      at(dueAt('2026-12-17', 9));
      expect(db.reminders.list()[0]?.dueAt).toBe('2026-12-18T06:00:00.000Z');
      expect(db.reminders.listPast()).toEqual([]);
    });

    it('leaves a simple reminder whose time has gone by where it is, until « Fait » or « Annuler »', () => {
      db.reminders.create({
        text: 'Passé',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      at(dueAt('2026-12-17', 8));
      expect(db.reminders.list()[0]?.dueAt).toBe('2026-12-14T06:00:00.000Z');
    });

    it('orders the list by the next rings, after the catch-up moved a late one', () => {
      // A daily 07:00 in Paris, one day behind, and a simple reminder of today 11:00: the simple
      // one rings first, although the daily one was due before the catch-up moved it.
      db.reminders.create({
        text: 'Quotidien',
        dueAt: dueAt('2026-12-13', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      db.reminders.create({
        text: 'Simple',
        dueAt: dueAt('2026-12-14', 11),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      at(dueAt('2026-12-14', 8));
      expect(db.reminders.list().map((reminder) => reminder.text)).toEqual(['Simple', 'Quotidien']);
    });
  });

  describe('update', () => {
    it('changes the text, the instant, the time zone and the repetition', () => {
      const reminder = db.reminders.create({
        text: 'Avant',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      const updated = db.reminders.update(reminder.id, {
        text: 'Après',
        dueAt: dueAt('2026-12-21', 7),
        timeZone: 'UTC',
        repeat: { kind: 'weekly', weekdays: [1] },
      });
      expect(updated.text).toBe('Après');
      expect(updated.dueAt).toBe('2026-12-21T06:00:00.000Z');
      expect(updated.timeZone).toBe('UTC');
      expect(updated.repeat).toEqual({ kind: 'weekly', weekdays: [1] });
      expect(updated.status).toBe('active');
    });

    it('normalizes a repeating reminder moved in the past, to its next occurrence', () => {
      const reminder = db.reminders.create({
        text: 'Quotidien',
        dueAt: dueAt('2026-12-20', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      at(dueAt('2026-12-22', 8));
      const updated = db.reminders.update(reminder.id, { dueAt: dueAt('2026-12-14', 7) });
      expect(updated.dueAt).toBe('2026-12-23T06:00:00.000Z');
    });

    it('realigns a repeating reminder whose repetition changes, at the hour it had', () => {
      // The 15th of every month at 08:00, whose repetition becomes the 1st: it rings on January
      // 1st, at 08:00, not on the 15th any more.
      const reminder = db.reminders.create({
        text: 'Mois',
        dueAt: dueAt('2026-12-15', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'monthly', monthDay: 15 },
      });
      at(dueAt('2026-12-10', 9));
      const updated = db.reminders.update(reminder.id, {
        repeat: { kind: 'monthly', monthDay: 1 },
      });
      expect(updated.dueAt).toBe('2027-01-01T06:00:00.000Z');
    });

    it('keeps the hour of the series in the new zone when the time zone changes', () => {
      // A daily 08:00 in Paris becomes a daily 08:00 in New York: the instant moves to the next
      // 08:00 of the new zone, so the day rings once, at the hour of the series read there — not
      // at the instant kept, which reads 02:00 in New York, and again at 08:00.
      const reminder = db.reminders.create({
        text: 'Quotidien',
        dueAt: Date.parse('2026-12-15T07:00:00.000Z'),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      at(Date.parse('2026-12-14T12:00:00.000Z'));
      const updated = db.reminders.update(reminder.id, { timeZone: 'America/New_York' });
      // 08:00 in New York reads 13:00 UTC in December.
      expect(updated.dueAt).toBe('2026-12-15T13:00:00.000Z');
      expect(updated.seriesTime).toBe('08:00');
      // The day of the change rings once: « Fait » after that ring sets the next one on the day
      // after, at 08:00 in New York again, not twice the same day.
      at(Date.parse('2026-12-15T13:05:00.000Z'));
      const done = db.reminders.markDone(reminder.id, Date.parse('2026-12-15T13:00:00.000Z'));
      expect(done.dueAt).toBe('2026-12-16T13:00:00.000Z');
    });

    it('keeps the hour of the series when the zone and the repetition change together', () => {
      // The zone reads the hour, the repetition reads the days: a daily 08:00 of Paris made
      // weekly on the Wednesday and moved to New York rings the Wednesday to come at 08:00 of
      // New York; a simple one made daily rings this very day at 08:00 of New York; a repeating
      // one made simple keeps its instant, whose hour of the series follows it.
      at(Date.parse('2026-12-14T06:00:00.000Z')); // Monday, 07:00 in Paris
      const daily = db.reminders.create({
        text: 'Quotidien',
        dueAt: Date.parse('2026-12-14T07:00:00.000Z'),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      const weekly = db.reminders.update(daily.id, {
        timeZone: 'America/New_York',
        repeat: { kind: 'weekly', weekdays: [3] },
      });
      // 08:00 in New York reads 13:00 UTC in December; the 14th is a Monday, the 16th a Wednesday.
      expect(weekly.dueAt).toBe('2026-12-16T13:00:00.000Z');
      expect(weekly.seriesTime).toBe('08:00');

      at(Date.parse('2026-12-14T07:00:00.000Z')); // Monday, 08:00 in Paris
      const simple = db.reminders.create({
        text: 'Simple',
        dueAt: Date.parse('2026-12-14T07:00:00.000Z'),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      const madeDaily = db.reminders.update(simple.id, {
        timeZone: 'America/New_York',
        repeat: { kind: 'daily' },
      });
      expect(madeDaily.dueAt).toBe('2026-12-14T13:00:00.000Z');
      expect(madeDaily.seriesTime).toBe('08:00');

      at(Date.parse('2026-12-14T06:00:00.000Z')); // Monday, 07:00 in Paris
      const once = db.reminders.create({
        text: 'Unique',
        dueAt: Date.parse('2026-12-14T07:00:00.000Z'),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      at(Date.parse('2026-12-14T07:00:00.000Z')); // Monday, 08:00 in Paris
      const madeOnce = db.reminders.update(once.id, {
        timeZone: 'America/New_York',
        repeat: { kind: 'none' },
      });
      expect(madeOnce.dueAt).toBe('2026-12-14T07:00:00.000Z');
      // A simple one keeps its instant, and the hour of the series follows it, read in the new
      // zone: 07:00 UTC reads 02:00 in New York.
      expect(madeOnce.seriesTime).toBe('02:00');
    });

    it('refuses an unknown time zone and an unknown reminder', () => {
      const reminder = db.reminders.create({
        text: 'Rappel',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      expect(refusal(() => db.reminders.update(reminder.id, { timeZone: 'Mars/Olympus' }))).toBe(
        'invalid_zone',
      );
      expect(refusal(() => db.reminders.update(UNKNOWN_ID, { text: 'Nouveau' }))).toBe('not_found');
    });

    it('refuses a reminder done or cancelled', () => {
      const done = db.reminders.create({
        text: 'Fait',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      db.reminders.markDone(done.id, dueAt('2026-12-14', 7));
      expect(refusal(() => db.reminders.update(done.id, { text: 'Après' }))).toBe('conflict');
      const cancelled = db.reminders.create({
        text: 'Annulé',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      db.reminders.cancel(cancelled.id);
      expect(refusal(() => db.reminders.update(cancelled.id, { text: 'Après' }))).toBe('conflict');
    });
  });

  describe('markDone', () => {
    it('makes a simple reminder done, with the time of the « Fait »', () => {
      const reminder = db.reminders.create({
        text: 'Simple',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      at(dueAt('2026-12-14', 9));
      const done = db.reminders.markDone(reminder.id, dueAt('2026-12-14', 7));
      expect(done.status).toBe('done');
      expect(done.doneAt).toBe('2026-12-14T08:00:00.000Z');
      expect(done.dueAt).toBe('2026-12-14T06:00:00.000Z');
      expect(db.reminders.list()).toEqual([]);
      expect(db.reminders.listPast().map((past) => past.id)).toEqual([reminder.id]);
    });

    it('moves a repeating reminder to its next occurrence, and keeps it active', () => {
      const reminder = db.reminders.create({
        text: 'Quotidien',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      at(dueAt('2026-12-14', 9));
      const done = db.reminders.markDone(reminder.id, dueAt('2026-12-14', 7));
      expect(done.status).toBe('active');
      expect(done.dueAt).toBe('2026-12-15T06:00:00.000Z');
      expect(done.doneAt).toBe('2026-12-14T08:00:00.000Z');
      expect(db.reminders.list().map((active) => active.id)).toEqual([reminder.id]);
      expect(db.reminders.listPast()).toEqual([]);
    });

    it('moves a repeating reminder marked done early, past the occurrence it was done for', () => {
      // The reminder of 17:30 is marked done at 09:00: it will not ring again today.
      const reminder = db.reminders.create({
        text: 'Soir',
        dueAt: dueAt('2026-12-14', 17, 30),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      at(dueAt('2026-12-14', 9));
      expect(db.reminders.markDone(reminder.id, dueAt('2026-12-14', 17, 30)).dueAt).toBe(
        '2026-12-15T16:30:00.000Z',
      );
    });

    it('advances once when the occurrence said is the one that stands', () => {
      // The daily 08:00 rang at 08:00; « Fait » at 08:05 with that occurrence: the next ring is
      // tomorrow at 08:00, not the day after.
      const reminder = db.reminders.create({
        text: 'Quotidien',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      at(dueAt('2026-12-14', 7) + 5 * 60_000);
      const done = db.reminders.markDone(reminder.id, dueAt('2026-12-14', 7));
      expect(done.dueAt).toBe('2026-12-15T06:00:00.000Z');
      expect(done.doneAt).toBe('2026-12-14T06:05:00.000Z');
    });

    it('only writes « Fait » when the occurrence said is already behind', () => {
      // The daily 08:00 rang, and a reading at 08:05 advanced it to the next morning: « Fait »
      // with the occurrence that rang (08:00) must not skip that morning too. And a second
      // « Fait » with the same occurrence moves nothing again.
      const reminder = db.reminders.create({
        text: 'Quotidien',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      at(dueAt('2026-12-14', 7) + 5 * 60_000);
      expect(db.reminders.list()[0]?.dueAt).toBe('2026-12-15T06:00:00.000Z');
      const done = db.reminders.markDone(reminder.id, dueAt('2026-12-14', 7));
      expect(done.dueAt).toBe('2026-12-15T06:00:00.000Z');
      expect(done.doneAt).toBe('2026-12-14T06:05:00.000Z');
      const again = db.reminders.markDone(reminder.id, dueAt('2026-12-14', 7));
      expect(again.dueAt).toBe('2026-12-15T06:00:00.000Z');
      expect(again.doneAt).toBe('2026-12-14T06:05:00.000Z');
    });

    it('refuses a reminder done twice, and an unknown one', () => {
      const reminder = db.reminders.create({
        text: 'Simple',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      db.reminders.markDone(reminder.id, dueAt('2026-12-14', 7));
      expect(refusal(() => db.reminders.markDone(reminder.id, dueAt('2026-12-14', 7)))).toBe(
        'conflict',
      );
      expect(refusal(() => db.reminders.markDone(UNKNOWN_ID, dueAt('2026-12-14', 7)))).toBe(
        'not_found',
      );
    });
  });

  describe('snooze', () => {
    it('puts the occurrence said off, from now when it is already behind', () => {
      const reminder = db.reminders.create({
        text: 'Rappel',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      at(dueAt('2026-12-14', 9));
      expect(db.reminders.snooze(reminder.id, 10, dueAt('2026-12-14', 7)).dueAt).toBe(
        '2026-12-14T08:10:00.000Z',
      );
      at(dueAt('2026-12-14', 10));
      expect(
        db.reminders.snooze(reminder.id, 60, Date.parse('2026-12-14T08:10:00.000Z')).dueAt,
      ).toBe('2026-12-14T10:00:00.000Z');
      expect(reminder.status).toBe('active');
    });

    it('reports the ring a read advanced, the same day, twice sent without adding up', () => {
      // The daily 08:00 rang, and the read at 08:05 moved the reminder on to the next morning.
      // The report carries the occurrence that rang: it rings this very day at 08:15, not the
      // day after at 08:10 — and the same report sent twice does not add the reports up.
      const reminder = db.reminders.create({
        text: 'Quotidien',
        dueAt: dueAt('2026-12-14', 8),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      at(dueAt('2026-12-14', 8, 5));
      expect(db.reminders.list()[0]?.dueAt).toBe('2026-12-15T07:00:00.000Z');
      const occurrence = dueAt('2026-12-14', 8);
      expect(db.reminders.snooze(reminder.id, 10, occurrence).dueAt).toBe(
        '2026-12-14T07:15:00.000Z',
      );
      expect(db.reminders.snooze(reminder.id, 10, occurrence).dueAt).toBe(
        '2026-12-14T07:15:00.000Z',
      );
    });

    it('moves only the next ring: the series keeps its hour', () => {
      // A daily reminder of 07:00, snoozed at 08:00 by ten minutes: it rings at 08:10, and the
      // series is back the day after at 07:00 — the report does not move the series' hour.
      const reminder = db.reminders.create({
        text: 'Quotidien',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      at(dueAt('2026-12-14', 8));
      const snoozed = db.reminders.snooze(reminder.id, 10, dueAt('2026-12-14', 7));
      expect(snoozed.dueAt).toBe('2026-12-14T07:10:00.000Z');
      expect(db.reminders.markDone(reminder.id, Date.parse(snoozed.dueAt)).dueAt).toBe(
        '2026-12-15T06:00:00.000Z',
      );
    });

    it('starts a report asked before the hour from the occurrence to come', () => {
      // A daily 08:00 due at 07:00 UTC, put off by ten minutes at 06:30: the next ring is 07:10,
      // not 06:40 — which would ring twice the same day, at 06:40 and again at 08:00.
      const reminder = db.reminders.create({
        text: 'Quotidien',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      at(dueAt('2026-12-14', 6, 30));
      const snoozed = db.reminders.snooze(reminder.id, 10, dueAt('2026-12-14', 7));
      expect(snoozed.dueAt).toBe('2026-12-14T06:10:00.000Z');
      at(dueAt('2026-12-14', 7) + 10 * 60_000);
      const done = db.reminders.markDone(reminder.id, Date.parse(snoozed.dueAt));
      expect(done.dueAt).toBe('2026-12-15T06:00:00.000Z');
    });

    it('keeps a report asked before the hour where it is when it is sent twice', () => {
      // The same report sent again (a press queued, then resent) must not move the ring back to
      // 06:40: it still starts from the occurrence to come, 07:00.
      const reminder = db.reminders.create({
        text: 'Quotidien',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      at(dueAt('2026-12-14', 6, 30));
      db.reminders.snooze(reminder.id, 10, dueAt('2026-12-14', 7));
      const again = db.reminders.snooze(reminder.id, 10, dueAt('2026-12-14', 7));
      expect(again.dueAt).toBe('2026-12-14T06:10:00.000Z');
    });

    it('tells the hour of the series, unchanged by a report', () => {
      // The report moves the next ring alone: seriesTime still reads the hour of the series, the
      // one the app needs to program the occurrences to come.
      const reminder = db.reminders.create({
        text: 'Quotidien',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      expect(reminder.seriesTime).toBe('07:00');
      at(dueAt('2026-12-14', 8));
      const snoozed = db.reminders.snooze(reminder.id, 10, dueAt('2026-12-14', 7));
      expect(snoozed.dueAt).toBe('2026-12-14T07:10:00.000Z');
      expect(snoozed.seriesTime).toBe('07:00');
    });

    it('refuses a reminder done or cancelled, and an unknown one', () => {
      const reminder = db.reminders.create({
        text: 'Rappel',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      db.reminders.markDone(reminder.id, dueAt('2026-12-14', 7));
      expect(refusal(() => db.reminders.snooze(reminder.id, 10, dueAt('2026-12-14', 7)))).toBe(
        'conflict',
      );
      expect(refusal(() => db.reminders.snooze(UNKNOWN_ID, 10, dueAt('2026-12-14', 7)))).toBe(
        'not_found',
      );
    });
  });

  describe('the hour of the series', () => {
    it('comes back to it the day after the hour the change of clock removes', () => {
      // A daily 02:30 in Paris, due on March 28th: it rings 03:30 on the 29th (the missing hour
      // carried after the gap), then 02:30 again on the 30th, on summer time.
      at(Date.parse('2026-03-28T01:00:00.000Z'));
      const reminder = db.reminders.create({
        text: 'Nuit',
        dueAt: Date.parse('2026-03-28T01:30:00.000Z'),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      at(Date.parse('2026-03-29T00:30:00.000Z'));
      expect(db.reminders.get(reminder.id)?.dueAt).toBe('2026-03-29T01:30:00.000Z');
      at(Date.parse('2026-03-29T03:00:00.000Z'));
      expect(db.reminders.get(reminder.id)?.dueAt).toBe('2026-03-30T00:30:00.000Z');
    });

    it('comes back to it the month after the hour the change of clock removes', () => {
      // A monthly 29 at 02:30 in Paris, created on February 27th: it rings February 28th (the
      // month has no 29th), then 03:30 on March 29th, and 02:30 again on April 29th.
      at(Date.parse('2026-02-27T01:00:00.000Z'));
      const reminder = db.reminders.create({
        text: 'Mensuel',
        dueAt: Date.parse('2026-02-27T01:30:00.000Z'),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'monthly', monthDay: 29 },
      });
      expect(reminder.dueAt).toBe('2026-02-28T01:30:00.000Z');
      at(Date.parse('2026-03-29T00:00:00.000Z'));
      expect(db.reminders.get(reminder.id)?.dueAt).toBe('2026-03-29T01:30:00.000Z');
      at(Date.parse('2026-03-29T03:00:00.000Z'));
      expect(db.reminders.get(reminder.id)?.dueAt).toBe('2026-04-29T00:30:00.000Z');
    });
  });

  describe('cancel', () => {
    it('cancels a reminder, which leaves both lists', () => {
      const reminder = db.reminders.create({
        text: 'Rappel',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      const cancelled = db.reminders.cancel(reminder.id);
      expect(cancelled.status).toBe('cancelled');
      expect(cancelled.doneAt).toBeNull();
      expect(db.reminders.list()).toEqual([]);
      expect(db.reminders.listPast().map((past) => past.id)).toEqual([reminder.id]);
    });

    it('refuses a reminder cancelled twice, and an unknown one', () => {
      const reminder = db.reminders.create({
        text: 'Rappel',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'none' },
      });
      db.reminders.cancel(reminder.id);
      expect(refusal(() => db.reminders.cancel(reminder.id))).toBe('conflict');
      expect(refusal(() => db.reminders.cancel(UNKNOWN_ID))).toBe('not_found');
    });
  });

  describe('get', () => {
    it('reads a reminder by its id, and advances a repeating one whose time has gone by', () => {
      const reminder = db.reminders.create({
        text: 'Rappel',
        dueAt: dueAt('2026-12-14', 7),
        timeZone: 'Europe/Paris',
        repeat: { kind: 'daily' },
      });
      expect(db.reminders.get(reminder.id)?.text).toBe('Rappel');
      at(dueAt('2026-12-15', 8));
      expect(db.reminders.get(reminder.id)?.dueAt).toBe('2026-12-16T06:00:00.000Z');
      expect(db.reminders.get(UNKNOWN_ID)).toBeUndefined();
    });
  });
});

describe('TimerStore', () => {
  let db: Db;
  let clock: number;

  beforeEach(() => {
    clock = 1_000;
    const ids = makeIds();
    db = createDb(':memory:', {
      migrationsFolder,
      now: () => clock,
      newId: ids,
    });
  });
  afterEach(() => {
    db.close();
  });

  function at(instant: number): void {
    clock = instant;
  }

  function createTimer(overrides: { label?: string | null; durationMs?: number } = {}): Timer {
    return db.timers.create({ label: null, durationMs: 60_000, ...overrides });
  }

  describe('create', () => {
    it('saves a timer, its label when said, its end from the clock', () => {
      const timer = createTimer({ label: 'Pâtes', durationMs: 90_000 });
      expect(timerSchema.parse(timer)).toEqual({
        id: expect.any(String) as unknown,
        label: 'Pâtes',
        endsAt: new Date(1_000 + 90_000).toISOString(),
        status: 'running',
      });
      expect(createTimer().label).toBeNull();
    });

    it('refuses a duration out of bounds, and a label with a hidden character', () => {
      expect(refusal(() => createTimer({ durationMs: 999 }))).toBe('invalid');
      expect(refusal(() => createTimer({ durationMs: 24 * 60 * 60 * 1_000 + 1 }))).toBe('invalid');
      expect(refusal(() => createTimer({ label: 'invisi\u200bble' }))).toBe('invalid');
    });

    it('refuses the timer beyond the cap of running timers, and counts the ended ones no more', () => {
      for (let index = 0; index < MAX_RUNNING_TIMERS; index += 1)
        createTimer({ durationMs: 60_000 * (index + 1) });
      expect(refusal(() => createTimer())).toBe('full');
      // The first timer ends: its room is free again.
      at(1_000 + 60_000);
      expect(createTimer().status).toBe('running');
    });
  });

  describe('list', () => {
    it('lists the timers that are not cancelled, the next to end first', () => {
      const first = createTimer({ durationMs: 120_000 });
      const second = createTimer({ durationMs: 60_000 });
      expect(db.timers.list().map((timer) => timer.id)).toEqual([second.id, first.id]);
    });

    it('reads a timer whose end has passed as done, and writes it so', () => {
      const timer = createTimer({ durationMs: 60_000 });
      at(1_000 + 60_000);
      expect(db.timers.list()[0]?.status).toBe('done');
      at(1_000 + 120_000);
      expect(db.timers.list()[0]?.status).toBe('done');
      expect(db.timers.get(timer.id)?.status).toBe('done');
    });

    it('leaves a cancelled timer out of the list', () => {
      const timer = createTimer();
      db.timers.cancel(timer.id);
      expect(db.timers.list()).toEqual([]);
    });

    it('lists the timers done for less than an hour, and hides the older ones', () => {
      const ended = createTimer({ durationMs: 60_000 });
      at(1_000 + 60_000 + 60 * 60 * 1_000 - 1);
      expect(db.timers.list().map((timer) => timer.id)).toEqual([ended.id]);
      at(1_000 + 60_000 + 60 * 60 * 1_000);
      expect(db.timers.list()).toEqual([]);
    });
  });

  describe('cancel', () => {
    it('cancels a running timer', () => {
      const timer = createTimer();
      expect(db.timers.cancel(timer.id).status).toBe('cancelled');
    });

    it('refuses a timer whose end has passed, and writes it done', () => {
      // No reading came between the end and the cancel: the cancel writes the timer done, and
      // refuses it like the others that are over.
      const timer = createTimer({ durationMs: 60_000 });
      at(1_000 + 120_000);
      expect(refusal(() => db.timers.cancel(timer.id))).toBe('conflict');
      expect(db.timers.get(timer.id)?.status).toBe('done');
    });

    it('does not write done over a timer cancelled between the read and the write', () => {
      // Another writer — a second connection, say — turns the running timer cancelled while the
      // cancel is reading it: the `done` written before the refusal must not bring it back, and
      // the cancel is refused all the same.
      const sqlite = new Database(':memory:');
      sqlite.pragma('journal_mode = WAL');
      const inner = drizzle(sqlite, { schema });
      migrate(inner, { migrationsFolder });
      let raced: string | undefined;
      const store = createTimerStore(
        dbRacingOnRead(inner, () => {
          if (raced === undefined) return;
          inner
            .update(schema.timers)
            .set({ status: 'cancelled', updatedAt: clock })
            .where(eq(schema.timers.id, raced))
            .run();
          raced = undefined;
        }),
        () => clock,
        makeIds(),
      );
      const timer = store.create({ label: null, durationMs: 60_000 });
      raced = timer.id;
      at(1_000 + 120_000);
      expect(refusal(() => store.cancel(timer.id))).toBe('conflict');
      const status = sqlite.prepare('SELECT status FROM timers WHERE id = ?').get(timer.id) as
        { status: string } | undefined;
      sqlite.close();
      expect(status?.status).toBe('cancelled');
    });

    it('keeps the timer whose end has passed written done once the base is read again', () => {
      // The refusal must not take the write back: on a file base, reopened after the 409, the
      // timer reads done — the `done` of an ended timer is not lost to a rollback.
      const directory = mkdtempSync(join(tmpdir(), 'murphy-timer-'));
      const file = join(directory, 'timers.sqlite');
      try {
        let clock = 1_000;
        const written = createDb(file, { migrationsFolder, now: () => clock, newId: makeIds() });
        const timer = written.timers.create({ label: null, durationMs: 60_000 });
        clock = 200_000;
        expect(refusal(() => written.timers.cancel(timer.id))).toBe('conflict');
        written.close();
        // A raw read of the row, the stores' catch-up out of the way: the write stood.
        const raw = new Database(file);
        const status = raw.prepare('SELECT status FROM timers WHERE id = ?').get(timer.id) as
          { status: string } | undefined;
        raw.close();
        expect(status?.status).toBe('done');
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });

    it('refuses a timer already done or cancelled, and an unknown one', () => {
      const timer = createTimer({ durationMs: 60_000 });
      at(1_000 + 60_000);
      expect(db.timers.list()[0]?.status).toBe('done');
      expect(refusal(() => db.timers.cancel(timer.id))).toBe('conflict');
      const cancelled = createTimer();
      db.timers.cancel(cancelled.id);
      expect(refusal(() => db.timers.cancel(cancelled.id))).toBe('conflict');
      expect(refusal(() => db.timers.cancel(UNKNOWN_ID))).toBe('not_found');
    });
  });

  describe('get', () => {
    it('reads a timer by its id, and an unknown one as undefined', () => {
      const timer = createTimer({ label: 'Pâtes' });
      expect(db.timers.get(timer.id)?.label).toBe('Pâtes');
      expect(db.timers.get(UNKNOWN_ID)).toBeUndefined();
    });
  });
});
