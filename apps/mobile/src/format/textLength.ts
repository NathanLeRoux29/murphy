/**
 * The length of a text as the shared schemas count it: without the spaces at its start and end,
 * in code points rather than UTF-16 units (an emoji is one). The counters of the personality and
 * of a memory fact show it.
 */
export function countedLength(text: string): number {
  return Array.from(text.trim()).length;
}
