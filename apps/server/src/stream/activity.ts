import {
  MAX_ACTIVITY_DETAIL_LENGTH,
  MAX_DISPLAY_TEXT_LENGTH,
  type ActivityEntry,
  type ListToolResult,
  type MailCardResult,
  type MealToolResult,
  type PantryToolResult,
  type RecipeToolResult,
  type ReminderToolResult,
  type TimerToolResult,
  type ToolResultState,
} from '@murphy/shared';

import { shortened } from '../text.js';

/** The cards a tool result may carry for the app, one per kind of card. */
interface ToolResultCards {
  list?: ListToolResult;
  reminder?: ReminderToolResult;
  timer?: TimerToolResult;
  mail?: MailCardResult;
  recipe?: RecipeToolResult;
  meal?: MealToolResult;
  pantry?: PantryToolResult;
}

/** The bubble texts when a tool's wording gives nothing to show. */
const FALLBACK_LABEL = 'utilise un outil';
const FALLBACK_RESULT_LABEL = 'a utilisé un outil';
const FALLBACK_FAILURE_LABEL = "n'a pas pu utiliser un outil";

/**
 * A label the app can always display, and the stream always encode: trimmed, never blank, at most
 * `MAX_DISPLAY_TEXT_LENGTH` characters (code points, as the shared schemas count them). The tools'
 * `labels` already keep within these bounds: this only keeps a faulty one from breaking a reply.
 */
function displayLabel(label: string, fallback: string): string {
  const trimmed = label.trim();
  if (trimmed === '') return fallback;
  return shortened(trimmed, MAX_DISPLAY_TEXT_LENGTH);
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

  /**
   * Adds a running call of the tool named `tool`, with the line under its bubble if any; returns
   * its label as shown, or `undefined` for a call already started.
   */
  start(toolCallId: string, tool: string, label: string, detail?: string): string | undefined {
    if (this.#started.has(toolCallId)) return undefined;
    this.#started.add(toolCallId);
    const line = detail?.trim() ?? '';
    const entry: ActivityEntry = {
      tool,
      label: displayLabel(label, FALLBACK_LABEL),
      state: 'running',
      ...(line === '' ? {} : { detail: shortened(line, MAX_ACTIVITY_DETAIL_LENGTH) }),
    };
    this.#entries.push(entry);
    this.#running.set(toolCallId, entry);
    return entry.label;
  }

  /**
   * The call ended: `done`, or `failed` when the service the tool relies on broke down (a refusal
   * of the tool itself stays `done`: the reply's text tells it). The cards the tool's result
   * carries for the app (the lists, the reminders, the timers) are kept with the bubble. Returns
   * its result label as shown, or `undefined` for a call that is not running.
   */
  finish(
    toolCallId: string,
    label: string,
    state: ToolResultState,
    cards?: ToolResultCards,
  ): string | undefined {
    const entry = this.#running.get(toolCallId);
    if (entry === undefined) return undefined;
    this.#running.delete(toolCallId);
    entry.label = displayLabel(
      label,
      state === 'failed' ? FALLBACK_FAILURE_LABEL : FALLBACK_RESULT_LABEL,
    );
    entry.state = state;
    if (cards?.list !== undefined) entry.list = cards.list;
    if (cards?.reminder !== undefined) entry.reminder = cards.reminder;
    if (cards?.timer !== undefined) entry.timer = cards.timer;
    if (cards?.mail !== undefined) entry.mail = cards.mail;
    if (cards?.recipe !== undefined) entry.recipe = cards.recipe;
    if (cards?.meal !== undefined) entry.meal = cards.meal;
    if (cards?.pantry !== undefined) entry.pantry = cards.pantry;
    return entry.label;
  }

  /** The line under the bubble of a call still running, as kept (`start`); none otherwise. */
  detailOf(toolCallId: string): string | undefined {
    return this.#running.get(toolCallId)?.detail;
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
