import { StringDecoder } from 'node:string_decoder';

/** The lines of the error output kept, the last ones. */
const MAX_LINES = 20;

/** The most characters kept, the lines together. */
const MAX_CHARACTERS = 4096;

/** The longest last line given. */
const MAX_LAST_LINE = 200;

/** A value of a variable at least this long is hidden in the last line. */
const MIN_HIDDEN_LENGTH = 4;

const HIDDEN = '••••';

/** Control characters, those of format (bidirectional, zero width) too. */
const CONTROLS = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

/**
 * The end of the error output of a local server: its last 20 lines, 4 KB at most. It never goes
 * to a log nor to the model: only its last line, cleaned, to the app.
 */
export interface StderrTail {
  append(chunk: Buffer): void;
  /** The lines kept, the line still being written last. */
  lines(): string[];
  /**
   * The last line that is not blank, each value of `hidden` of 4 characters or more replaced by
   * `••••`, control characters taken out, cut at 200 characters; `null` without one.
   */
  lastLine(hidden: readonly string[]): string | null;
  clear(): void;
}

function hide(line: string, values: readonly string[]): string {
  let hidden = line;
  for (const value of values) {
    if (value.length >= MIN_HIDDEN_LENGTH) hidden = hidden.split(value).join(HIDDEN);
  }
  return hidden;
}

export function createStderrTail(): StderrTail {
  let decoder = new StringDecoder('utf8');
  let done: string[] = [];
  let current = '';

  /** The lines kept, the line still being written last. */
  const kept = (): string[] => [...done, ...(current === '' ? [] : [current])];

  /** The oldest lines dropped past 20 lines or 4 KB; the newest is always kept. */
  const trim = (): void => {
    const room = current === '' ? MAX_LINES : MAX_LINES - 1;
    if (done.length > room) done = done.slice(-room);
    while (done.length > 0 && kept().join('\n').length > MAX_CHARACTERS) done.shift();
  };

  return {
    append(chunk) {
      const parts = decoder.write(chunk).split('\n');
      current += parts[0] ?? '';
      for (const part of parts.slice(1)) {
        done.push(current.slice(0, MAX_CHARACTERS));
        current = part;
      }
      current = current.slice(0, MAX_CHARACTERS);
      trim();
    },
    lines: kept,
    lastLine(hidden) {
      const lines = [...done, current];
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = hide(hide(lines[index] ?? '', hidden).replace(CONTROLS, ''), hidden).trim();
        if (line !== '') return line.slice(0, MAX_LAST_LINE);
      }
      return null;
    },
    clear() {
      decoder = new StringDecoder('utf8');
      done = [];
      current = '';
    },
  };
}
