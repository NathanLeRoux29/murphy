import {
  MAX_DISPLAY_TEXT_LENGTH,
  type ActionEntry,
  type ActivityEntry,
  type MessageActivityEntry,
} from '@murphy/shared';

/** The bubble texts when a tool's builder gives nothing to show. */
const FALLBACK_LABEL = 'utilise un outil';
const FALLBACK_RESULT_LABEL = 'a utilisé un outil';
/** The card's texts when a write tool's proposal gives nothing to show. */
const FALLBACK_TITLE = 'Action proposée';
const FALLBACK_DETAIL = 'Murphy propose une action.';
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
 * The tool bubbles and action cards of one reply, in the order they came: what the stream relays
 * and the reply row keeps. A call is keyed by the server's id of the call (`toolCallId`), an action
 * by its `actionId`.
 */
export class ReplyActivity {
  readonly #entries: MessageActivityEntry[] = [];
  /** The calls still running → their entry. */
  readonly #running = new Map<string, ActivityEntry>();
  /** The actions waiting for the owner's decision → their entry. */
  readonly #pending = new Map<string, ActionEntry>();
  /** Every call ever started and action ever proposed: a second one is ignored. */
  readonly #started = new Set<string>();

  /** How many calls are running or actions waiting for the owner: the reply waits for them. */
  get running(): number {
    return this.#running.size + this.#pending.size;
  }

  /** The ids of the actions still waiting for a decision, in the order they were proposed. */
  pendingActions(): string[] {
    return [...this.#pending.keys()];
  }

  /**
   * Adds an action waiting for the owner's decision; returns its card as shown, or `undefined` for
   * an action already proposed.
   */
  propose(
    actionId: string,
    title: string,
    detail: string,
  ): { title: string; detail: string } | undefined {
    if (this.#started.has(actionId)) return undefined;
    this.#started.add(actionId);
    const entry: ActionEntry = {
      kind: 'action',
      actionId,
      title: displayLabel(title, FALLBACK_TITLE),
      detail: displayLabel(detail, FALLBACK_DETAIL),
      state: 'pending',
    };
    this.#entries.push(entry);
    this.#pending.set(actionId, entry);
    return { title: entry.title, detail: entry.detail };
  }

  /** The owner decided; returns whether the action was waiting for it. */
  decide(actionId: string, approved: boolean): boolean {
    const entry = this.#pending.get(actionId);
    if (entry === undefined) return false;
    this.#pending.delete(actionId);
    entry.state = approved ? 'approved' : 'refused';
    return true;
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
   * The call is done, whether the tool succeeded or not: the reply's text tells which. Returns its
   * result label as shown, or `undefined` for a call that is not running.
   */
  finish(toolCallId: string, label: string): string | undefined {
    const entry = this.#running.get(toolCallId);
    if (entry === undefined) return undefined;
    this.#running.delete(toolCallId);
    entry.label = displayLabel(label, FALLBACK_RESULT_LABEL);
    entry.state = 'done';
    return entry.label;
  }

  /** The reply ends: every call still running, and every action still pending, is cancelled. */
  cancelRunning(): void {
    for (const entry of this.#running.values()) entry.state = 'cancelled';
    this.#running.clear();
    for (const entry of this.#pending.values()) entry.state = 'cancelled';
    this.#pending.clear();
  }

  /** A copy of the bubbles and cards, in order. */
  entries(): MessageActivityEntry[] {
    return this.#entries.map((entry) => ({ ...entry }));
  }
}
