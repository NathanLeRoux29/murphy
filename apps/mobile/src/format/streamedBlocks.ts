/** A line that opens or closes a block of code: three backticks or tildes, up to 3 spaces in. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** A line that starts an item of a list: it may continue the list before a blank line. */
const LIST_ITEM = /^(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;

/**
 * A reply coming in, cut in two (#525): `done`, the blocks already finished, which the cell keeps
 * as they were rendered, and `tail`, the last block, the only one read again at each piece of the
 * stream. The cut is made after the last blank line followed by a line that starts a block of its
 * own: never inside a block of code, nor before an indented line or an item of a list, which may
 * belong to the block before. Once the reply is over, the whole text is read again in one go.
 */
export function streamedBlocks(text: string): { done: string; tail: string } {
  let cut = 0;
  let fence: string | undefined;
  let blank = false;
  let at = 0;
  for (const line of text.split('\n')) {
    const marker = FENCE.exec(line)?.[1];
    if (fence === undefined && blank && at > 0 && /^\S/.test(line) && !LIST_ITEM.test(line)) {
      cut = at;
    }
    if (marker !== undefined && (fence === undefined || marker.startsWith(fence))) {
      fence = fence === undefined ? marker : undefined;
    }
    blank = fence === undefined && line.trim() === '';
    at += line.length + 1;
  }
  return { done: text.slice(0, cut), tail: text.slice(cut) };
}
