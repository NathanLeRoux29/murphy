import { describe, expect, it } from 'vitest';
import { formatQuantity, scaleQuantity } from './recipeQuantities';

describe('scaleQuantity', () => {
  it.each([
    // g and ml: to the unit below 100, then to 5, then to 10 beyond 500.
    [250, 'g', 4, 6, 375],
    [100, 'g', 4, 3, 75],
    [33, 'g', 3, 2, 22],
    [150, 'g', 4, 6, 225],
    [130, 'g', 3, 4, 175],
    [400, 'ml', 4, 6, 600],
    [370, 'ml', 3, 5, 620],
    [17, 'mg', 1, 3, 51],
    // Never 0: the smallest step stays.
    [1, 'g', 10, 1, 1],
    // kg, l, cl, dl: to the tenth below 10, to the unit beyond.
    [1, 'kg', 4, 6, 1.5],
    [1, 'kg', 3, 2, 0.7],
    [20, 'cl', 4, 6, 30],
    [25, 'cl', 4, 2, 13],
    [25, 'cl', 4, 3, 19],
    [0.5, 'l', 4, 1, 0.1],
    // Spoons, pieces, cloves, pots…: to the half.
    [2, 'c. à s.', 4, 6, 3],
    [1, 'c. à c.', 4, 6, 1.5],
    [3, null, 4, 6, 4.5],
    [3, null, 4, 5, 4],
    [1, 'gousse', 4, 2, 0.5],
    [1, 'pincée', 4, 1, 0.5],
    [1, 'pot', 4, 10, 2.5],
    // An unknown unit is counted to the half too.
    [3, 'bâton', 4, 5, 4],
  ])('%s %s for %s → %s for %s', (quantity, unit, from, to, expected) => {
    expect(scaleQuantity(quantity, unit, from, to)).toBe(expected);
  });

  it('never changes a missing quantity', () => {
    expect(scaleQuantity(null, null, 4, 8)).toBeNull();
    expect(scaleQuantity(null, 'g', 4, 8)).toBeNull();
  });

  it('gives the quantity as it is for the same servings, unrounded', () => {
    expect(scaleQuantity(33.3, 'g', 4, 4)).toBe(33.3);
    expect(scaleQuantity(1 / 3, null, 2, 2)).toBe(1 / 3);
  });

  it('gives the quantity as it is when the servings are not a positive number', () => {
    expect(scaleQuantity(250, 'g', 0, 4)).toBe(250);
    expect(scaleQuantity(250, 'g', 4, 0)).toBe(250);
    expect(scaleQuantity(250, 'g', Number.NaN, 4)).toBe(250);
  });

  it('reads the unit whatever its case', () => {
    expect(scaleQuantity(130, 'G', 3, 4)).toBe(175);
  });
});

describe('formatQuantity', () => {
  it.each([
    [null, ''],
    [250, '250'],
    [1.5, '1,5'],
    [2.25, '2,25'],
    [0.5, '½'],
    [0.25, '¼'],
    [0.75, '¾'],
    [1 / 3, '⅓'],
    [2 / 3, '⅔'],
    [0.1, '0,1'],
    [12.5, '12,5'],
    [1.333333, '1,33'],
    [3.0, '3'],
    [1000, '1000'],
    // A positive quantity never shows 0.
    [0.001, '0,01'],
    [0.004, '0,01'],
  ])('%s → %s', (quantity, expected) => {
    expect(formatQuantity(quantity)).toBe(expected);
  });
});
