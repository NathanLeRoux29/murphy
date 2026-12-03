import { MAX_MEMORY_FACT_LENGTH, MAX_MEMORY_FACTS, type MemoryEvent } from '@murphy/shared';
import type { JSONValue } from 'ai';
import { z } from 'zod';

import { FACT_NOT_FOUND, MemoryError } from '../db/memory.js';
import type { ReplyMemory } from '../memory/replyMemory.js';
import type { ToolContext, ToolDefinition, ToolResult } from './registry.js';

/** The tool's name, as the model calls it: the system instructions follow whether it is offered. */
export const MEMORY_TOOL_NAME = 'memory';

// For the model, which tells the owner: fixed, without the fact's text.
export const MEMORY_FULL =
  `The memory card is full (${String(MAX_MEMORY_FACTS)} facts): nothing was saved. Pick the ` +
  'least useful fact of the card and call memory again: action remember, the same text, and ' +
  'replaces set to the ref of that fact. It is forgotten and the new one saved at once.';
export const NOT_NOTED_SECRET =
  'Not noted: it looks like a password, a code, a card number or a key, which the memory never ' +
  'keeps. Tell the owner you did not note it.';
export const NOT_NOTED_INVALID =
  `Not noted: a fact is one short sentence on one line, 1 to ${String(MAX_MEMORY_FACT_LENGTH)} ` +
  'characters. Write it shorter, or tell the owner you did not note it.';
export const UNKNOWN_REF =
  'Unknown ref: nothing was changed. Use the ref of a fact of the memory card (f1, f2…), or ' +
  'one the memory tool gave during this reply.';
export const NOT_ON_CARD =
  'This fact is no longer on the memory card (the owner deleted it): nothing was changed.';
export const MEMORY_UNAVAILABLE = 'Memory unavailable: nothing was changed.';

const ref = z.string().describe('The ref of a fact of the memory card: f1, f2…');
const origin = z
  .enum(['said', 'inferred'])
  .describe('said: the owner said it; inferred: your own solid deduction.');

type Origin = z.infer<typeof origin>;

/** What the model asks, once checked: each action with what it needs. */
type MemoryAction =
  | { action: 'remember'; text: string; origin: Origin; replaces?: string }
  | { action: 'update'; ref: string; text: string; origin: Origin }
  | { action: 'forget'; ref: string };

/**
 * One flat object rather than a union: some providers refuse a JSON Schema whose root is not an
 * object. What each action needs is checked after, under the name of the argument it misses. An
 * argument the action does not need may be absent or `null`, as models often send it.
 */
const memoryParameters = z
  .object({
    action: z.enum(['remember', 'update', 'forget']),
    text: z
      .string()
      .nullish()
      .describe(
        `remember, update: the fact, one short sentence (${String(MAX_MEMORY_FACT_LENGTH)} characters at most).`,
      ),
    origin: origin.nullish(),
    ref: ref.nullish().describe('update, forget: the ref of the fact, f1, f2…'),
    replaces: ref
      .nullish()
      .describe('remember, when the card is full: the ref of the fact to forget for the new one.'),
  })
  .transform((args, context): MemoryAction => {
    const missing = (path: 'text' | 'origin' | 'ref'): never => {
      context.addIssue({ code: 'custom', message: `${path} is required`, path: [path] });
      return z.NEVER;
    };
    if (args.action === 'forget') return { action: 'forget', ref: args.ref ?? missing('ref') };
    if (args.action === 'update') {
      return {
        action: 'update',
        ref: args.ref ?? missing('ref'),
        text: args.text ?? missing('text'),
        origin: args.origin ?? missing('origin'),
      };
    }
    return {
      action: 'remember',
      text: args.text ?? missing('text'),
      origin: args.origin ?? missing('origin'),
      ...(args.replaces == null ? {} : { replaces: args.replaces }),
    };
  });

/** A refusal of the tool: the model gets the message and tells the owner. */
function refusal(error: string): ToolResult {
  return { ok: false, error };
}

function success(value: JSONValue): ToolResult {
  return { ok: true, value };
}

/** Why the memory refused, for the model: what to do next, never the fact's text. */
function refusalOf(error: MemoryError): ToolResult {
  switch (error.reason) {
    case 'secret':
      return refusal(NOT_NOTED_SECRET);
    case 'invalid':
      return refusal(NOT_NOTED_INVALID);
    case 'full':
      return refusal(MEMORY_FULL);
    case 'not_found':
      // A fact gone since the reply started, or the reply itself (its conversation deleted).
      return refusal(error.message === FACT_NOT_FOUND ? NOT_ON_CARD : MEMORY_UNAVAILABLE);
    case 'changed':
    case 'undone':
      return refusal(MEMORY_UNAVAILABLE);
  }
}

/**
 * Passes the events on to the app. A failure stays here: the write is done and kept with the
 * reply, and the line shows on reload; the model must not believe it failed and write again.
 */
function emitAll(memory: ReplyMemory, events: readonly MemoryEvent[]): void {
  try {
    for (const event of events) memory.emit(event);
  } catch {
    // The stream is broken: nothing listens any more.
  }
}

/** Runs the action on the store, the refs translated: a refusal of the store becomes the model's. */
function act(action: MemoryAction, { db, memory }: ToolContext): ToolResult {
  const { messageId } = memory;
  const factOf = (key: string): string | undefined => memory.factId(key);
  try {
    switch (action.action) {
      case 'remember': {
        const { text, origin: from, replaces } = action;
        if (replaces === undefined) {
          const { fact, event } = db.memory.remember({ messageId, text, origin: from });
          emitAll(memory, [event]);
          return success({ saved: memory.refer(fact.id) });
        }
        const factId = factOf(replaces);
        if (factId === undefined) return refusal(UNKNOWN_REF);
        const { fact, events } = db.memory.replace({ messageId, factId, text, origin: from });
        memory.release(replaces);
        emitAll(memory, events);
        return success({ saved: memory.refer(fact.id), forgotten: normalizedRef(replaces) });
      }
      case 'update': {
        const factId = factOf(action.ref);
        if (factId === undefined) return refusal(UNKNOWN_REF);
        const { event } = db.memory.update({
          messageId,
          factId,
          text: action.text,
          origin: action.origin,
        });
        emitAll(memory, [event]);
        return success({ updated: normalizedRef(action.ref) });
      }
      case 'forget': {
        const factId = factOf(action.ref);
        if (factId === undefined) return refusal(UNKNOWN_REF);
        const { event } = db.memory.forget({ messageId, factId });
        memory.release(action.ref);
        emitAll(memory, [event]);
        return success({ forgotten: normalizedRef(action.ref) });
      }
    }
  } catch (error) {
    if (!(error instanceof MemoryError)) throw error;
    // A fact gone from the card since the reply started: its ref no longer holds.
    const named = action.action === 'remember' ? action.replaces : action.ref;
    if (error.reason === 'not_found' && error.message === FACT_NOT_FOUND && named !== undefined) {
      memory.release(named);
    }
    return refusalOf(error);
  }
}

/** A ref as the card writes it, for the results: `F2 ` is `f2`. */
function normalizedRef(key: string): string {
  return key.trim().toLowerCase();
}

/**
 * The memory card, for Murphy: remember a fact, update one, forget one. Every write goes through
 * the store (the filter of secrets, the length, the cap), belongs to the reply in progress, and is
 * passed on to the app as it is done, for the line under the reply: hence no bubble.
 */
export function createMemoryTool(): ToolDefinition {
  return {
    name: MEMORY_TOOL_NAME,
    description:
      "Keep the owner's memory card, the facts about the owner you read in the instructions, " +
      'each under its ref (f1, f2…). action remember saves a new fact (text, origin); update ' +
      'rewrites the fact of ref (text, origin), rather than saving a second one; forget forgets ' +
      `the fact of ref. A fact is one short sentence, ${String(MAX_MEMORY_FACT_LENGTH)} ` +
      'characters at most, without a subject: « Habite à Grenoble ». origin is said when the ' +
      'owner said it, inferred only for a solid deduction of yours. Never a password, a code, a ' +
      `card number or a key: they are refused. The card holds ${String(MAX_MEMORY_FACTS)} facts: ` +
      'once full, remember needs replaces, the ref of the least useful fact, forgotten for the ' +
      'new one at once. The owner sees every change under your reply, and can undo it.',
    parameters: memoryParameters,
    kind: 'read',
    bubble: false,
    labels: [],
    execute(args, context) {
      return Promise.resolve(act(args as MemoryAction, context));
    },
  };
}
