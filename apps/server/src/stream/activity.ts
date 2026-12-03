import { MAX_DISPLAY_TEXT_LENGTH, type ActivityEntry, type ToolResultState } from '@murphy/shared';

/** The bubble texts when a tool's builder gives nothing to show. */
const FALLBACK_LABEL = 'utilise un outil';
const FALLBACK_RESULT_LABEL = 'a utilisé un outil';
const FALLBACK_FAILURE_LABEL = "n'a pas pu utiliser un outil";
const ELLIPSIS = '…';

/**
 * A label the app can always display, and the stream always encode: trimmed, never blank, at most
 * `MAX_DISPLAY_TEXT_LENGTH` characters (code points, as the shared schemas count them). The tools'
 * builders already keep within these bounds: this only keeps a faulty one from breaking a reply.
 */
function displayLabel(label: string, fallback: string): string {
  const trimmed = label.trim();
  if (trimmed === '') return fallback;
  const characters = Array.from(trimmed);
  if (characters.length <= MAX_DISPLAY_TEXT_LENGTH) return trimmed;
  return (
    characters
      .slice(0, MAX_DISPLAY_TEXT_LENGTH - 1)
      .join('')
      .trimEnd() + ELLIPSIS
  );
}

/**
 * The tool bubbles of one reply, in the order the calls started: what the stream relays and the
 * reply row keeps. A call is keyed by the server's id of the call (`toolCallId`).
 */
export class ReplyActivity {
  readonly #entries: ActivityEntry[] = [];
  /** The calls still running → their entry. */
  readonly #running = new Map<string, ActivityEntry>();
  /** Every call ever started: a second start of one is ignored. */
  readonly #started = new Set<string>();

  /** How many calls are running: started, without a result yet. */
  get running(): number {
    return this.#running.size;
  }

  /** Adds a running call; returns its label as shown, or `undefined` for a call already started. */
  start(toolCallId: string, label: string): string | undefined {
    if (this.#started.has(toolCallId)) return undefined;
    this.#started.add(toolCallId);
    const entry: ActivityEntry = { label: displayLabel(label, FALLBACK_LABEL), state: 'running' };
    this.#entries.push(entry);
    this.#running.set(toolCallId, entry);
    return entry.label;
  }

  /**
   * The call ended: `done`, or `failed` when the service the tool relies on broke down (a refusal
   * of the tool itself stays `done`: the reply's text tells it). Returns its result label as
   * shown, or `undefined` for a call that is not running.
   */
  finish(toolCallId: string, label: string, state: ToolResultState = 'done'): string | undefined {
    const entry = this.#running.get(toolCallId);
    if (entry === undefined) return undefined;
    this.#running.delete(toolCallId);
    entry.label = displayLabel(
      label,
      state === 'failed' ? FALLBACK_FAILURE_LABEL : FALLBACK_RESULT_LABEL,
    );
    entry.state = state;
    return entry.label;
  }

  /** The reply ends: every call still running is cancelled. */
  cancelRunning(): void {
    for (const entry of this.#running.values()) entry.state = 'cancelled';
    this.#running.clear();
  }

  /** A copy of the bubbles, in order. */
  entries(): ActivityEntry[] {
    return this.#entries.map((entry) => ({ ...entry }));
  }
}
