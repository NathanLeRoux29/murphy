/** A blank string, as models often send for an argument they do not use, reads as absent. */
export function absentIfBlank(value: unknown): unknown {
  return typeof value === 'string' && value.trim() === '' ? undefined : value;
}
