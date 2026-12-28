import type { Action, ActionArgs, McpCard } from '@murphy/shared';

import type { ActionContent, FoldedLine } from './actionCard';

/**
 * The card of an action of a tool of a service the owner plugged in (MCP), or `null` for another
 * action: one this version cannot read was read as none, the detail standing alone.
 */
export function mcpActionCard(action: Action): McpCard | null {
  return action.proposal.mcp ?? null;
}

/**
 * Characters that turn text around or hide it (bidirectional controls), and control characters
 * but the tab, the line feed and the carriage return: what a service could use to make a text
 * read otherwise than it is.
 */
const HIDING =
  // eslint-disable-next-line no-control-regex -- the control characters are what is replaced
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/**
 * A text of a service (a name, a description, an argument, an error) as the app shows it: plain
 * text, each character that would turn it around or hide it shown as « � ».
 */
export function plainServiceText(text: string): string {
  return text.replace(HIDING, '\uFFFD');
}

/** The most rows an object of the arguments shows; the rest is in « Voir tel quel ». */
export const MAX_ARG_ROWS = 30;

/** The most bullets a list of the arguments shows; the rest is in « Voir tel quel ». */
export const MAX_LIST_ITEMS = 20;

/** The most items a list shows as chips (maquette: « des pastilles pour les listes courtes »). */
const MAX_CHIPS = 5;

/** The longest chip, in code points. */
const MAX_CHIP_LENGTH = 24;

/** A text longer than this, in code points, is folded to 3 lines until « Lire tout ». */
const LONG_TEXT_LENGTH = 100;

/** A text of more lines than this is folded until « Lire tout ». */
const FOLDED_LINES = 3;

/**
 * How deep the arguments are drawn: past it, an object or a list is written in JSON, on one line,
 * so that no nesting, however deep, draws a view per level.
 */
const MAX_NESTING = 2;

/** How deep « Voir tel quel » indents: past it, the JSON is written on one line, exact still. */
const MAX_INDENTED_DEPTH = 8;

/**
 * The longest text of an argument shown, in code points, and the longest « Voir tel quel », in
 * characters: past them, cut, and said. The server never sends more than 8 KB of arguments; these
 * only keep a card that would hold more from freezing the conversation.
 */
export const MAX_SHOWN_TEXT = 10_000;
export const MAX_RAW_LENGTH = 20_000;

/** What ends a text cut for the screen. */
const CUT = '… (coupé)';

function bounded(text: string): string {
  if (text.length <= MAX_SHOWN_TEXT) return text;
  const points = Array.from(text);
  if (points.length <= MAX_SHOWN_TEXT) return text;
  return `${points.slice(0, MAX_SHOWN_TEXT).join('')}${CUT}`;
}

/** How a value of the arguments reads. */
export type McpArgValue =
  /** A text, a number, a boolean (« oui » / « non »): `long` folds it until « Lire tout ». */
  | { kind: 'text'; text: string; long: boolean }
  /** A short list of short values: chips. */
  | { kind: 'chips'; items: string[] }
  /** Another list: a bullet per item; `more` items are left out. */
  | { kind: 'bullets'; items: McpArgValue[]; more: number }
  /** An object: its rows, set in under a rule; `more` rows are left out. */
  | { kind: 'object'; rows: McpArgRow[]; more: number };

/** A row of the arguments: its key, or the title the schema gives it, and its value. */
export interface McpArgRow {
  key: string;
  /** What the row shows: the title of the key, or the key. */
  label: string;
  /** Whether `label` is a title of the schema (in plain letters) or the key (in code letters). */
  titled: boolean;
  value: McpArgValue;
  /** What a screen reader says of the row (« tags : vélo, entretien »); an object: its label. */
  spoken: string;
}

export function codePoints(text: string): number {
  return Array.from(text).length;
}

function textValue(full: string): McpArgValue {
  const text = bounded(full);
  const long = codePoints(text) > LONG_TEXT_LENGTH || text.split('\n').length > FOLDED_LINES;
  return { kind: 'text', text, long };
}

/** A value that is neither an object nor a list, as a word: `null` when it is one. */
function scalarText(value: unknown): string | null {
  if (value === null) return '(vide)';
  if (typeof value === 'boolean') return value ? 'oui' : 'non';
  if (typeof value === 'number') return JSON.stringify(value);
  if (typeof value === 'string') return value === '' ? '(texte vide)' : plainServiceText(value);
  return null;
}

function isShortScalar(value: unknown): boolean {
  if (typeof value === 'string') {
    return value !== '' && !value.includes('\n') && codePoints(value) <= MAX_CHIP_LENGTH;
  }
  return typeof value === 'number' || typeof value === 'boolean';
}

function valueOf(value: unknown, depth: number): McpArgValue {
  const scalar = scalarText(value);
  if (scalar !== null) return textValue(scalar);
  if (Array.isArray(value)) {
    if (value.length === 0) return textValue('(liste vide)');
    if (depth >= MAX_NESTING) return textValue(plainServiceText(JSON.stringify(value)));
    if (value.length <= MAX_CHIPS && value.every(isShortScalar)) {
      return { kind: 'chips', items: value.map((item) => scalarText(item) ?? '') };
    }
    return {
      kind: 'bullets',
      items: value.slice(0, MAX_LIST_ITEMS).map((item) => valueOf(item, depth + 1)),
      more: Math.max(value.length - MAX_LIST_ITEMS, 0),
    };
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return textValue('(objet vide)');
    if (depth >= MAX_NESTING) return textValue(plainServiceText(JSON.stringify(value)));
    const { rows, more } = rowsOf(entries, {}, depth + 1);
    return { kind: 'object', rows, more };
  }
  // Not JSON: the schema of the card lets none through.
  return textValue('(illisible)');
}

/**
 * Whether a value holds a text folded until « Lire tout »: itself, or in its items or rows (a
 * list, an object set in a list).
 */
export function holdsLongText(value: McpArgValue): boolean {
  switch (value.kind) {
    case 'text':
      return value.long;
    case 'chips':
      return false;
    case 'bullets':
      return value.items.some(holdsLongText);
    case 'object':
      return value.rows.some((row) => holdsLongText(row.value));
  }
}

/** What a screen reader says of a value. */
function spokenValue(value: McpArgValue): string {
  switch (value.kind) {
    case 'text':
      return value.text;
    case 'chips':
      return value.items.join(', ');
    case 'bullets':
      return value.items.map(spokenValue).join(', ');
    case 'object':
      return '';
  }
}

function rowsOf(
  entries: [string, unknown][],
  titles: Readonly<Record<string, string>>,
  depth: number,
): { rows: McpArgRow[]; more: number } {
  const rows = entries.slice(0, MAX_ARG_ROWS).map(([key, raw]): McpArgRow => {
    const title = Object.hasOwn(titles, key) ? titles[key] : undefined;
    const label = plainServiceText(title ?? key);
    const value = valueOf(raw, depth);
    const spoken = value.kind === 'object' ? label : `${label} : ${spokenValue(value)}`;
    return { key, label, titled: title !== undefined, value, spoken };
  });
  return { rows, more: Math.max(entries.length - MAX_ARG_ROWS, 0) };
}

/**
 * The arguments of a card as the owner reads them (maquette MCP, section 5): a row per key (its
 * title, if the schema gives one), « oui » / « non », chips for a short list, a bullet per item of
 * another, an object set in, a long text folded. Bounded: `MAX_ARG_ROWS` rows, `MAX_LIST_ITEMS`
 * bullets, `MAX_NESTING` levels; « Voir tel quel » shows all of it.
 */
export function mcpArgRows(card: Pick<McpCard, 'args' | 'titles'>): {
  rows: McpArgRow[];
  more: number;
} {
  return rowsOf(Object.entries(card.args), card.titles, 0);
}

/** How deep a value nests, counted up to `limit + 1` only. */
function depthOf(value: unknown, limit: number): number {
  if (value === null || typeof value !== 'object') return 0;
  if (limit < 0) return 1;
  let deepest = 0;
  for (const item of Object.values(value)) {
    deepest = Math.max(deepest, depthOf(item, limit - 1));
    if (deepest > limit) break;
  }
  return deepest + 1;
}

/**
 * Invisible characters (format characters: `\p{Cf}`), DEL and the C1 controls, which
 * `JSON.stringify` leaves as they are: only ever inside a JSON string.
 */
const INVISIBLE = /[\p{Cf}\u007F-\u009F]/gu;

/** The first `length` characters of `text`, one less rather than half of a surrogate pair. */
function cutAt(text: string, length: number): string {
  const last = text.charCodeAt(length - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? length - 1 : length);
}

/**
 * « Voir tel quel »: the exact JSON that goes to the service, indented — on one line past
 * `MAX_INDENTED_DEPTH` levels, cut past `MAX_RAW_LENGTH` (on a code point). Each invisible
 * character is written `\uXXXX`, which the JSON reads the same.
 */
export function mcpRawJson(args: ActionArgs): string {
  const indented = depthOf(args, MAX_INDENTED_DEPTH) <= MAX_INDENTED_DEPTH;
  const whole = indented ? JSON.stringify(args, null, 2) : JSON.stringify(args);
  const json = whole.length <= MAX_RAW_LENGTH ? whole : `${cutAt(whole, MAX_RAW_LENGTH)}${CUT}`;
  return json.replace(
    INVISIBLE,
    (character) => `\\u${(character.codePointAt(0) ?? 0).toString(16).padStart(4, '0')}`,
  );
}

/** Why the call failed, in the app's words; the service's own between quotes. */
function failedText(action: Action, service: string): string {
  if (action.serviceError !== undefined) {
    return `${service} a répondu par une erreur : « ${plainServiceText(action.serviceError)} ».`;
  }
  switch (action.failure) {
    // No answer, too late, too big or unreadable: one reason for all on the server.
    case 'outage':
      return `${service} n’a pas répondu à temps, ou pas comme attendu.`;
    case 'disconnected':
      return `${service} refuse l’accès de Murphy : vérifie sa clé dans Réglages › Services.`;
    case 'gone':
      return `Cet outil, ou ${service}, n’est plus disponible.`;
    case 'refused':
    case undefined:
      return `${service} a répondu par une erreur.`;
    // Never for a call to a service, which nothing reviews: a text that invents no error.
    case 'changed':
      return 'L’action n’a pas abouti.';
  }
}

/** The lead of the folded line and the heading of the detail, by state. */
const LEADS: Partial<Record<Action['state'], { mark: FoldedLine['mark']; lead: string }>> = {
  done: { mark: 'done', lead: 'Fait' },
  failed: { mark: 'failed', lead: 'Échec' },
  cancelled: { mark: 'cancelled', lead: 'Annulé' },
};

/**
 * What the card of a tool of a service shows (maquette MCP, section 5): « Utiliser un outil de
 * Notes de test », « Valider », « Notes de test travaille… »; once decided, a line « Fait ·
 * note_create · Révision du vélo », « Échec · … » or « Annulé · … » that opens the detail. Never
 * « Réessayer » (`final`): a call to a service is not run twice. Every text of the service is
 * plain (`plainServiceText`).
 */
export function mcpContent(action: Action, card: McpCard): ActionContent {
  const service = plainServiceText(card.service);
  const tool = plainServiceText(card.tool);
  const lineTitle =
    card.summary === undefined ? tool : `${tool} · ${plainServiceText(card.summary)}`;
  const decided = LEADS[action.state];
  const heading =
    decided === undefined ? `Utiliser un outil de ${service}` : `${decided.lead} · ${service}`;
  const failed = failedText(action, service);
  const line: FoldedLine | null =
    decided === undefined
      ? null
      : { ...decided, label: `${decided.lead} : ${lineTitle}. Ouvrir le détail` };
  const announcement =
    action.state === 'done'
      ? `Fait : ${lineTitle}`
      : action.state === 'cancelled'
        ? 'Annulé'
        : action.state === 'failed'
          ? `Échec : ${failed}`
          : null;
  return {
    heading,
    headerLabel: `${heading} : ${tool}`,
    labels: [],
    notice: null,
    confirmLabel: 'Valider',
    runningText: `${service} travaille…`,
    failedText: failed,
    failedAnnouncement: `Échec : ${failed}`,
    linkLabel: '',
    cancelledText: `Annulé : rien n’est parti vers ${service}.`,
    line,
    lineTitle,
    lineStruck: false,
    announcement,
    editable: false,
    doneText: `Fait : ${lineTitle}`,
    final: true,
  };
}
