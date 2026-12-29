/** The units weighed or measured finely: to the unit below 100, then to 5, then to 10 beyond 500. */
const FINE_UNITS = new Set(['g', 'mg', 'ml']);

/** The large units of weight and volume: to the tenth below 10, to the unit beyond. */
const DECIMAL_UNITS = new Set(['kg', 'l', 'cl', 'dl']);

/** `value` rounded to a multiple of `1 / perUnit`, never 0: the smallest step stays. */
function roundTo(value: number, perUnit: number): number {
  return Math.max(Math.round(value * perUnit), 1) / perUnit;
}

/** `value` rounded to a multiple of `step` (a whole number), never 0. */
function roundToStep(value: number, step: number): number {
  return Math.max(Math.round(value / step), 1) * step;
}

function readable(value: number, unit: string | null): number {
  const key = unit?.toLowerCase() ?? null;
  if (key !== null && FINE_UNITS.has(key)) {
    if (value < 100) return roundToStep(value, 1);
    if (value <= 500) return roundToStep(value, 5);
    return roundToStep(value, 10);
  }
  if (key !== null && DECIMAL_UNITS.has(key)) {
    return value < 10 ? roundTo(value, 10) : roundToStep(value, 1);
  }
  // Spoons, pieces, cloves, pots, and any other unit: to the half.
  return roundTo(value, 2);
}

/**
 * A quantity of a recipe for `from` servings, recalculated for `to` and rounded so as to read
 * well (`readable`). A missing quantity (« sel, poivre ») never changes; nor does a quantity for
 * the same servings, nor one for servings that are not a positive number.
 */
export function scaleQuantity(
  quantity: number | null,
  unit: string | null,
  from: number,
  to: number,
): number | null {
  if (quantity === null) return null;
  if (from === to || !(from > 0) || !(to > 0)) return quantity;
  return readable((quantity * to) / from, unit);
}

/** The fractions below 1 written as one character. */
const FRACTIONS: readonly (readonly [number, string])[] = [
  [1 / 4, '¼'],
  [1 / 3, '⅓'],
  [1 / 2, '½'],
  [2 / 3, '⅔'],
  [3 / 4, '¾'],
];

/**
 * A quantity written in French: a comma for the decimals, two at most (« 1,5 »), and the common
 * fractions below 1 as one character (« ½ »), never 0 for a positive one (« 0,01 »). A missing
 * quantity is an empty text.
 */
export function formatQuantity(quantity: number | null): string {
  if (quantity === null) return '';
  const fraction = FRACTIONS.find(([value]) => Math.abs(quantity - value) < 0.005);
  if (fraction !== undefined) return fraction[1];
  const rounded = Math.round(quantity * 100) / 100;
  // A positive quantity never shows 0: the smallest written stays.
  return String(quantity > 0 && rounded === 0 ? 0.01 : rounded).replace('.', ',');
}
