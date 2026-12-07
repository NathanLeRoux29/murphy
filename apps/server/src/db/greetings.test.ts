import type { Greeting } from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { createDb } from './client';

/** 2026-12-07T09:00:00.000Z, a Monday. */
const NOW = Date.UTC(2026, 11, 7, 9, 0);

const greeting = (period: Greeting['period'], title: string): Greeting => ({
  period,
  title,
  subtitle: `Sous-titre ${title}`,
});

function db() {
  return createDb(':memory:', {
    migrationsFolder: new URL('../../drizzle', import.meta.url).pathname,
    now: () => NOW,
    newId: (() => {
      let index = 0;
      return () => `g${String(++index).padStart(3, '0')}`;
    })(),
  });
}

describe('greeting store', () => {
  it('finds no greeting at first', () => {
    expect(db().greetings.listForDate('2026-12-07')).toEqual([]);
  });

  it('records a batch for its date, each period in order, its greetings in insertion order', () => {
    const store = db().greetings;
    store.saveBatch('2026-12-07', [
      greeting('evening', 'E2'),
      greeting('morning', 'M1'),
      greeting('morning', 'M2'),
      greeting('morning', 'M3'),
      greeting('midday', 'D1'),
      greeting('midday', 'D2'),
      greeting('midday', 'D3'),
      greeting('afternoon', 'A1'),
      greeting('afternoon', 'A2'),
      greeting('afternoon', 'A3'),
      greeting('evening', 'E1'),
      greeting('evening', 'E3'),
      greeting('night', 'N1'),
      greeting('night', 'N2'),
      greeting('night', 'N3'),
    ]);
    expect(store.listForDate('2026-12-07').map((g) => g.title)).toEqual([
      'M1',
      'M2',
      'M3',
      'D1',
      'D2',
      'D3',
      'A1',
      'A2',
      'A3',
      // The batch gave E2 first: within a period, the insertion order is kept.
      'E2',
      'E1',
      'E3',
      'N1',
      'N2',
      'N3',
    ]);
  });

  it('replaces the batch of a date it already holds', () => {
    const store = db().greetings;
    store.saveBatch(
      '2026-12-07',
      [greeting('morning', 'Old')].flatMap((g) => [g, g, g]),
    );
    store.saveBatch('2026-12-07', [
      greeting('morning', 'New'),
      greeting('morning', 'New'),
      greeting('morning', 'New'),
    ]);
    expect(store.listForDate('2026-12-07').map((g) => g.title)).toEqual(['New', 'New', 'New']);
  });

  it('keeps the batches of the two last days, erases the older ones', () => {
    const store = db().greetings;
    // Yesterday and today: kept. The day before: erased. Tomorrow: kept, the phone may be ahead.
    store.saveBatch('2026-12-05', [greeting('morning', 'Trois jours')]);
    store.saveBatch('2026-12-06', [greeting('morning', 'Hier')]);
    store.saveBatch('2026-12-07', [greeting('morning', "Aujourd'hui")]);
    store.saveBatch('2026-12-08', [greeting('morning', 'Demain')]);
    expect(store.listForDate('2026-12-05')).toEqual([]);
    expect(store.listForDate('2026-12-06').map((g) => g.title)).toEqual(['Hier']);
    expect(store.listForDate('2026-12-07').map((g) => g.title)).toEqual(["Aujourd'hui"]);
    expect(store.listForDate('2026-12-08').map((g) => g.title)).toEqual(['Demain']);
  });

  it('reads the greetings of another date alone', () => {
    const store = db().greetings;
    store.saveBatch('2026-12-07', [greeting('morning', "Aujourd'hui")]);
    store.saveBatch('2026-12-06', [greeting('morning', 'Hier')]);
    expect(store.listForDate('2026-12-06').map((g) => g.title)).toEqual(['Hier']);
  });
});
