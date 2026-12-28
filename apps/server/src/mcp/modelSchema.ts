import type { JSONSchema7 } from 'ai';

import { withoutServerNotes } from '../llm/history.js';
import { withoutControls } from '../text.js';

/** The keywords whose value is one schema (`items` may be a list of them too). */
const ONE_SCHEMA = new Set([
  'items',
  'additionalItems',
  'additionalProperties',
  'propertyNames',
  'contains',
  'not',
  'if',
  'then',
  'else',
  'unevaluatedItems',
  'unevaluatedProperties',
]);

/** The keywords whose value is a list of schemas. */
const SCHEMA_LISTS = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']);

/** The keywords whose value maps names to schemas. */
const SCHEMA_MAPS = new Set([
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas',
]);

/** The keywords that validate, given to the model as they are. */
const KEPT_AS_IS = new Set([
  'type',
  'enum',
  'const',
  'multipleOf',
  'maximum',
  'exclusiveMaximum',
  'minimum',
  'exclusiveMinimum',
  'maxLength',
  'minLength',
  'pattern',
  'maxItems',
  'minItems',
  'uniqueItems',
  'maxContains',
  'minContains',
  'maxProperties',
  'minProperties',
  'required',
  'dependentRequired',
  'nullable',
]);

/** The keywords of free text the owner never sees on screen: neutralized, as any text of a service. */
const TEXTS = new Set(['title', 'description']);

/** A name of a format: the known ones are short words; anything else is free text, dropped. */
const FORMAT = /^[A-Za-z0-9_-]{1,64}$/;

/** A reference inside the schema (`#/$defs/note`): anything else is dropped. */
const REF = /^#(?:\/[\w$.~%-]+)*$/;

/** A schema, or a boolean one (`true`: anything; `false`: nothing). */
type JSONSchema7Definition = JSONSchema7 | boolean;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A text of the service for the model: no control nor invisible character, no server note. */
function neutralText(text: string): string {
  return withoutServerNotes(withoutControls(text));
}

/** A map of schemas, its names kept (they are the arguments), each schema cleaned. */
function schemaMap(value: unknown): Record<string, JSONSchema7Definition> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, modelSchema(one)]));
}

/**
 * The schema of a tool of a service as the model reads it: what validates is kept as it is
 * (`enum`, `const`, `pattern`… untouched), its titles and descriptions neutralized, and every
 * other note of the service dropped, at every depth (`$comment`, `examples`, `default`, keywords
 * of its own…): a text the owner never sees on screen gives the model no orders. The arguments
 * are still checked against the schema as the service gave it.
 */
export function modelSchema(schema: unknown): JSONSchema7Definition {
  if (typeof schema === 'boolean') return schema;
  if (!isRecord(schema)) return {};
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (TEXTS.has(key)) {
      if (typeof value === 'string') kept[key] = neutralText(value);
    } else if (KEPT_AS_IS.has(key)) {
      kept[key] = value;
    } else if (ONE_SCHEMA.has(key)) {
      kept[key] = Array.isArray(value) ? value.map(modelSchema) : modelSchema(value);
    } else if (SCHEMA_LISTS.has(key)) {
      if (Array.isArray(value)) kept[key] = value.map(modelSchema);
    } else if (SCHEMA_MAPS.has(key)) {
      kept[key] = schemaMap(value);
    } else if (key === 'dependencies' && isRecord(value)) {
      kept[key] = Object.fromEntries(
        Object.entries(value).map(([name, one]) => [
          name,
          Array.isArray(one) ? one.filter((item) => typeof item === 'string') : modelSchema(one),
        ]),
      );
    } else if (key === 'format' && typeof value === 'string' && FORMAT.test(value)) {
      kept[key] = value;
    } else if (key === '$ref' && typeof value === 'string' && REF.test(value)) {
      kept[key] = value;
    }
  }
  return kept;
}

/**
 * What a text of the schema given as it is to the model holds (`modelSchema`): a value of `enum`
 * or `const`, a `pattern` (or a key of `patternProperties`), or a name (of a property, a
 * definition, a required argument).
 */
export type VerbatimKind = 'value' | 'pattern' | 'name';

/** Every string of a value of `enum` or `const`, its keys included, at any depth. */
function* valueStrings(value: unknown): Generator<string> {
  if (typeof value === 'string') yield value;
  else if (Array.isArray(value)) for (const item of value) yield* valueStrings(item);
  else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      yield key;
      yield* valueStrings(item);
    }
  }
}

/**
 * The texts of a schema the model reads as they are, since they validate (`enum`, `const`,
 * `pattern`, the names): whatever `modelSchema` keeps without neutralizing it, at every depth.
 * The catalog refuses a tool whose texts hide anything (#489).
 */
export function* verbatimTexts(schema: unknown): Generator<{ kind: VerbatimKind; text: string }> {
  if (!isRecord(schema)) return;
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'enum' || key === 'const') {
      for (const text of valueStrings(value)) yield { kind: 'value', text };
    } else if (key === 'pattern' && typeof value === 'string') {
      yield { kind: 'pattern', text: value };
    } else if (key === 'required' && Array.isArray(value)) {
      for (const name of value) if (typeof name === 'string') yield { kind: 'name', text: name };
    } else if (ONE_SCHEMA.has(key)) {
      for (const one of Array.isArray(value) ? value : [value]) yield* verbatimTexts(one);
    } else if (SCHEMA_LISTS.has(key)) {
      if (Array.isArray(value)) for (const one of value) yield* verbatimTexts(one);
    } else if (SCHEMA_MAPS.has(key) && isRecord(value)) {
      for (const [name, one] of Object.entries(value)) {
        yield { kind: key === 'patternProperties' ? 'pattern' : 'name', text: name };
        yield* verbatimTexts(one);
      }
    } else if (key === 'dependencies' && isRecord(value)) {
      for (const [name, one] of Object.entries(value)) {
        yield { kind: 'name', text: name };
        if (Array.isArray(one)) {
          for (const item of one) if (typeof item === 'string') yield { kind: 'name', text: item };
        } else yield* verbatimTexts(one);
      }
    }
    // `dependentRequired` and `dependentSchemas`: zod refuses them, and the tool with them.
  }
}
