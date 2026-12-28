import { createHash } from 'node:crypto';

import {
  MAX_ACTIVE_MCP_TOOLS,
  MAX_MCP_TOOL_DESCRIPTION_LENGTH,
  type McpToolChange,
  type McpToolRefusal,
  type McpToolReview,
} from '@murphy/shared';
import { z } from 'zod';

import { withoutServerNotes } from '../llm/history.js';
import { withoutControls } from '../text.js';
import { illFormedKeyword, verbatimTexts, type VerbatimKind } from './modelSchema.js';

/** The most tools Murphy reads of one server, in its order; the rest is ignored. */
export const MAX_LISTED_TOOLS = 100;

/** The largest schema of arguments Murphy takes, serialized, in bytes. */
const MAX_SCHEMA_BYTES = 8 * 1024;

/** The longest prefix of a server, drawn from its name. */
const MAX_PREFIX_LENGTH = 20;

/** The longest name the model sees (`toolNameSchema`). */
const MAX_EXPOSED_NAME_LENGTH = 64;

/** The longest original name, by the naming rule of MCP. */
const MAX_TOOL_NAME_LENGTH = 128;

/** How many characters of a hash tell apart two names that fall on the same one. */
const HASH_SUFFIX_LENGTH = 6;

/** The key Murphy keeps for itself in the arguments of an action: never a property of a tool. */
const RESERVED_PROPERTY = '__murphy';

const VALID_TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

/**
 * The longest text of a schema the model reads as it is, in code points, by what it holds: a
 * value of `enum` or `const`, a `pattern`, a name. Longer, it could hold a message (#489).
 */
const MAX_VERBATIM_LENGTH: Readonly<Record<VerbatimKind, number>> = {
  value: 200,
  pattern: 500,
  name: 64,
};

/**
 * The joiners and variation selectors of composed emoji (👩‍💻, 🏳️‍🌈): invisible, but they hide
 * nothing; the other invisible characters (bidirectional, tags…) still refuse the tool.
 */
const EMOJI_JOINERS = /\u200D|\uFE0F/g;

/** A tool as a server lists it (`tools/list`): untrusted, read with care. */
export interface ListedTool {
  name: string;
  description?: string | undefined;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown> | undefined;
}

/** A tool as Murphy keeps it (`mcp_tools`, without its server). */
export interface CatalogTool {
  name: string;
  exposedName: string;
  description: string;
  /** The schema as the server gave it, in JSON; `null` for a tool refused. */
  inputSchema: string | null;
  readOnly: boolean;
  fingerprint: string;
  enabled: boolean;
  confirm: boolean;
  confirmRestored: boolean;
  review: McpToolReview | null;
  changes: McpToolChange[];
  previousDescription: string | null;
  refused: McpToolRefusal | null;
  present: boolean;
  position: number;
}

/** What a reading found: for the log, numbers only. */
export interface ReconcileCounts {
  listed: number;
  changed: number;
  added: number;
  gone: number;
  ignored: number;
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** JSON with the keys of every object sorted: the same value always gives the same text. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : inner,
  );
}

/** What stands for a schema too deep to be written, in a fingerprint. */
const UNWRITABLE = '(schéma illisible)';

/** Whether `value` can be written in JSON: one too deep overflows the stack (`RangeError`). */
function writable(value: unknown): boolean {
  try {
    canonicalJson(value);
    return true;
  } catch {
    return false;
  }
}

/** Only `readOnlyHint: true` counts: the hint is a suggestion of the server, nothing more. */
function readOnlyOf(tool: ListedTool): boolean {
  return tool.annotations?.['readOnlyHint'] === true;
}

/**
 * The fingerprint of a tool: SHA-256 of its whole description (before any cut), its schema and its
 * read-only hint, in JSON with sorted keys. A change of any of the three pauses the tool.
 */
export function fingerprint(tool: ListedTool): string {
  return sha256(
    canonicalJson({
      description: tool.description ?? null,
      // A schema too deep to be written: its place marked, the tool refused (`bad_schema`).
      inputSchema: writable(tool.inputSchema) ? tool.inputSchema : UNWRITABLE,
      readOnly: readOnlyOf(tool),
    }),
  );
}

/** The description Murphy keeps: 1 000 code points at most, followed by « … » once cut. */
function keptDescription(description: string | undefined): string {
  if (description === undefined || description.trim() === '') return '(sans description)';
  const points = Array.from(withoutControls(description));
  return points.length > MAX_MCP_TOOL_DESCRIPTION_LENGTH
    ? `${points.slice(0, MAX_MCP_TOOL_DESCRIPTION_LENGTH).join('')}…`
    : points.join('');
}

/**
 * Whether a text the model reads as it is hides something: a control or invisible character (bidi,
 * tags…, but the joiners of composed emoji), a server note, or a length past its kind's.
 */
function hidesText(kind: VerbatimKind, text: string): boolean {
  if (Array.from(text).length > MAX_VERBATIM_LENGTH[kind]) return true;
  const shown = text.replace(EMOJI_JOINERS, '');
  return withoutServerNotes(withoutControls(shown)) !== shown;
}

/** Why the schema of a tool cannot be offered to the model, or `null` when it can. */
function schemaRefusal(schema: Record<string, unknown>): McpToolRefusal | null {
  let json: string;
  try {
    json = JSON.stringify(schema);
  } catch {
    // Too deep to be written (`RangeError`).
    return 'bad_schema';
  }
  if (Buffer.byteLength(json) > MAX_SCHEMA_BYTES) return 'too_big';
  if (schema['type'] !== 'object') return 'bad_schema';
  const properties = schema['properties'];
  if (typeof properties === 'object' && properties !== null && RESERVED_PROPERTY in properties) {
    return 'bad_schema';
  }
  // What validates goes to the model untouched (`modelSchema`): of its form, hiding nothing (#489).
  if (illFormedKeyword(schema) !== null) return 'bad_schema';
  for (const { kind, text } of verbatimTexts(schema)) {
    if (hidesText(kind, text)) return 'bad_schema';
  }
  try {
    // Turned once into zod: what the model gives is checked by it (#477). Only local `$ref`.
    z.fromJSONSchema(schema);
  } catch {
    return 'bad_schema';
  }
  return null;
}

/**
 * The prefix of a new server's tools, from its name: lowercase, without accents, `_` for anything
 * else, never two `_` in a row, 20 characters at most; « service » when nothing is left. A prefix
 * taken gets `_2`, `_3`… within the same 20 characters.
 */
export function serverPrefix(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+/, '')
      .slice(0, MAX_PREFIX_LENGTH)
      .replace(/_+$/, '') || 'service';
  if (!taken.has(base)) return base;
  for (let index = 2; ; index += 1) {
    const suffix = `_${String(index)}`;
    const candidate = `${base.slice(0, MAX_PREFIX_LENGTH - suffix.length).replace(/_+$/, '')}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * The name the model sees: `<prefix>__<name>`, anything but `[A-Za-z0-9_-]` turned into `_`, 64
 * characters at most. Too long, or already taken, it is cut and followed by `_` and 6 characters
 * of the hash of the original name; that one taken too, by `_2`, `_3`… until a name is free. The
 * same names, in the same order, always give the same.
 */
function exposedName(prefix: string, name: string, taken: ReadonlySet<string>): string {
  const whole = `${prefix}__${name.replace(/[^A-Za-z0-9_-]/g, '_') || 'outil'}`;
  if (whole.length <= MAX_EXPOSED_NAME_LENGTH && !taken.has(whole)) return whole;
  const hash = `_${sha256(name).slice(0, HASH_SUFFIX_LENGTH)}`;
  for (let index = 1; ; index += 1) {
    const suffix = index === 1 ? hash : `${hash}_${String(index)}`;
    const candidate = `${whole.slice(0, MAX_EXPOSED_NAME_LENGTH - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** What Murphy keeps of one listed tool, whatever it knew of it before. */
interface Reading {
  name: string;
  description: string;
  inputSchema: string | null;
  readOnly: boolean;
  fingerprint: string;
  refused: McpToolRefusal | null;
}

function read(tool: ListedTool): Reading {
  const validName = VALID_TOOL_NAME.test(tool.name);
  const refused = validName ? schemaRefusal(tool.inputSchema) : 'bad_name';
  return {
    name: validName
      ? tool.name
      : withoutControls(tool.name).slice(0, MAX_TOOL_NAME_LENGTH) || '(sans nom)',
    description: keptDescription(tool.description),
    inputSchema: refused === null ? JSON.stringify(tool.inputSchema) : null,
    readOnly: readOnlyOf(tool),
    fingerprint: fingerprint(tool),
    refused,
  };
}

/** What changed between the tool Murphy knew and the one listed now. */
function changesOf(known: CatalogTool, now: Reading): McpToolChange[] {
  const changes: McpToolChange[] = [];
  if (known.description !== now.description) changes.push('description');
  if (known.inputSchema !== now.inputSchema) changes.push('schema');
  if (known.readOnly !== now.readOnly) changes.push('readOnly');
  // A change past the 1 000 characters kept: the description, all the same.
  return changes.length === 0 ? ['description'] : changes;
}

/** A known tool listed again: unchanged, or paused with what changed. */
function again(known: CatalogTool, now: Reading, position: number): CatalogTool {
  if (known.fingerprint === now.fingerprint) return { ...known, present: true, position };
  const changes = changesOf(known, now);
  const merged =
    known.review === 'changed' ? [...new Set([...known.changes, ...changes])] : changes;
  const ordered = (['description', 'schema', 'readOnly'] as const).filter((change) =>
    merged.includes(change),
  );
  const keptBefore = known.review === 'changed' ? known.previousDescription : null;
  return {
    ...known,
    ...now,
    name: known.name,
    confirm: true,
    confirmRestored: known.confirmRestored || !known.confirm,
    review: 'changed',
    changes: ordered,
    previousDescription: changes.includes('description')
      ? (keptBefore ?? known.description)
      : keptBefore,
    present: true,
    position,
  };
}

/**
 * Brings what a server lists now together with what Murphy knew of its tools, by original name:
 * - a known tool with the same fingerprint stays as it is;
 * - a known tool that changed is paused (`review = 'changed'`), its changes added up until
 *   « J'ai lu », the description before kept, the validation put back on;
 * - a new tool comes off, with validation (`review = 'new'`), but at the adding of the server
 *   (`adding`): then every tool comes on, with validation, in the order of the server, until 20 are
 *   active with those of the other servers (`activeElsewhere`);
 * - a tool no longer listed stays, absent (`present = false`).
 * 100 tools are read at most, a name listed twice once; a tool whose name, or schema, Murphy cannot
 * take is kept refused, never on. Names given to the model are kept once given.
 */
export function reconcileTools(input: {
  prefix: string;
  known: readonly CatalogTool[];
  listed: readonly ListedTool[];
  adding: boolean;
  activeElsewhere: number;
}): { tools: CatalogTool[]; counts: ReconcileCounts } {
  const known = new Map(input.known.map((tool) => [tool.name, tool]));
  const taken = new Set(input.known.map((tool) => tool.exposedName));
  const seen = new Set<string>();
  const tools: CatalogTool[] = [];
  const counts: ReconcileCounts = { listed: 0, changed: 0, added: 0, gone: 0, ignored: 0 };
  let active = input.activeElsewhere;
  for (const listed of input.listed) {
    const now = read(listed);
    if (seen.has(now.name) || seen.size === MAX_LISTED_TOOLS) {
      counts.ignored += 1;
      continue;
    }
    seen.add(now.name);
    const position = tools.length;
    const before = known.get(now.name);
    if (before !== undefined) {
      const tool = again(before, now, position);
      if (tool.review === 'changed' && before.fingerprint !== now.fingerprint) counts.changed += 1;
      tools.push(tool);
      continue;
    }
    const name = exposedName(input.prefix, now.name, taken);
    taken.add(name);
    const enabled = input.adding && now.refused === null && active < MAX_ACTIVE_MCP_TOOLS;
    if (enabled) active += 1;
    if (!input.adding) counts.added += 1;
    tools.push({
      ...now,
      exposedName: name,
      enabled,
      confirm: true,
      confirmRestored: false,
      review: input.adding ? null : 'new',
      changes: [],
      previousDescription: null,
      present: true,
      position,
    });
  }
  counts.listed = tools.length;
  for (const tool of input.known) {
    if (seen.has(tool.name)) continue;
    if (tool.present) counts.gone += 1;
    tools.push({ ...tool, present: false, position: tools.length });
  }
  return { tools, counts };
}
