/** A saved JSON column, `undefined` when it does not parse: the caller's schema decides the rest. */
export function readJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}
