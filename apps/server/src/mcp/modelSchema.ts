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

/** The types of JSON Schema. */
const TYPES = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null']);

const isString = (value: unknown): value is string => typeof value === 'string';
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
/** A length, a number of items or of properties: a whole number, never negative. */
const isCount = (value: unknown): boolean => Number.isInteger(value) && (value as number) >= 0;
const isNames = (value: unknown): boolean => Array.isArray(value) && value.every(isString);
const isType = (value: unknown): boolean => isString(value) && TYPES.has(value);

/**
 * The keywords that validate, given to the model as they are, each with the form it must have: a
 * schema where one has another is refused (`illFormedKeyword`), for nothing may come in through
 * it (#489).
 */
const KEPT_AS_IS: ReadonlyMap<string, (value: unknown) => boolean> = new Map([
  [
    'type',
    (value) => isType(value) || (Array.isArray(value) && value.length > 0 && value.every(isType)),
  ],
  ['enum', Array.isArray],
  // Any value; its texts are read by `verbatimTexts`.
  ['const', () => true],
  ['multipleOf', (value) => isNumber(value) && value > 0],
  ['maximum', isNumber],
  // A number, or a boolean of draft 4 (the sibling `maximum` exclusive).
  ['exclusiveMaximum', (value) => isNumber(value) || isBoolean(value)],
  ['minimum', isNumber],
  ['exclusiveMinimum', (value) => isNumber(value) || isBoolean(value)],
  ['maxLength', isCount],
  ['minLength', isCount],
  ['pattern', isString],
  ['maxItems', isCount],
  ['minItems', isCount],
  ['uniqueItems', isBoolean],
  ['maxContains', isCount],
  ['minContains', isCount],
  ['maxProperties', isCount],
  ['minProperties', isCount],
  ['required', isNames],
  ['dependentRequired', (value) => isRecord(value) && Object.values(value).every(isNames)],
  ['nullable', isBoolean],
]);

/** The keywords of free text the owner never sees on screen: neutralized, as any text of a service. */
const TEXTS = new Set(['title', 'description']);

/**
 * The formats given to the model: those of JSON Schema, and those zod checks. Any other is a word
 * of the service, dropped: the model does not read it, the tool is still offered.
 */
const KNOWN_FORMATS = new Set([
  'date-time',
  'date',
  'time',
  'duration',
  'email',
  'idn-email',
  'hostname',
  'idn-hostname',
  'ipv4',
  'ipv6',
  'uri',
  'uri-reference',
  'iri',
  'iri-reference',
  'uuid',
  'uri-template',
  'json-pointer',
  'relative-json-pointer',
  'regex',
  // Checked by zod besides (`z.fromJSONSchema`).
  'guid',
  'mac',
  'cidr',
  'cidr-v6',
  'base64',
  'base64url',
  'e164',
  'credit_card',
  'iban',
  'jwt',
  'emoji',
  'nanoid',
  'cuid',
  'cuid2',
  'ulid',
  'xid',
  'ksuid',
]);

/** A reference inside the schema (`#/$defs/note`): anything else is dropped. */
const REF = /^#(?:\/[\w$.~%-]+)*$/;

/** The longest reference, in characters: longer, it could hold a message, percent-encoded. */
const MAX_REF_LENGTH = 200;

/** The keywords given to the model under a condition, with the form they must have too. */
const FORMS: ReadonlyMap<string, (value: unknown) => boolean> = new Map([
  ...KEPT_AS_IS,
  ['format', isString],
  ['$ref', (value) => isString(value) && Array.from(value).length <= MAX_REF_LENGTH],
]);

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
    } else if (key === 'format' && typeof value === 'string' && KNOWN_FORMATS.has(value)) {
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
 * Every schema inside `schema`, itself first, at every depth: wherever `modelSchema` reads one.
 * The lists of names of `dependencies` are no schemas.
 */
function* subschemas(schema: unknown): Generator<Record<string, unknown>> {
  if (!isRecord(schema)) return;
  yield schema;
  for (const [key, value] of Object.entries(schema)) {
    if (ONE_SCHEMA.has(key)) {
      for (const one of Array.isArray(value) ? value : [value]) yield* subschemas(one);
    } else if (SCHEMA_LISTS.has(key)) {
      if (Array.isArray(value)) for (const one of value) yield* subschemas(one);
    } else if ((SCHEMA_MAPS.has(key) || key === 'dependencies') && isRecord(value)) {
      for (const one of Object.values(value)) if (!Array.isArray(one)) yield* subschemas(one);
    }
  }
}

/**
 * The texts of a schema the model reads as they are, since they validate (`enum`, `const`,
 * `pattern`, the names): whatever `modelSchema` keeps without neutralizing it, at every depth.
 * The catalog refuses a tool whose texts hide anything (#489). The names of `dependentSchemas`
 * are read with those of the other maps; `dependentRequired` is not read: zod refuses it, and the
 * tool with it (as it refuses `dependentSchemas`).
 */
export function* verbatimTexts(schema: unknown): Generator<{ kind: VerbatimKind; text: string }> {
  for (const one of subschemas(schema)) {
    for (const [key, value] of Object.entries(one)) {
      if (key === 'enum' || key === 'const') {
        for (const text of valueStrings(value)) yield { kind: 'value', text };
      } else if (key === 'pattern' && typeof value === 'string') {
        yield { kind: 'pattern', text: value };
      } else if (key === 'required' && Array.isArray(value)) {
        for (const name of value) if (typeof name === 'string') yield { kind: 'name', text: name };
      } else if (SCHEMA_MAPS.has(key) && isRecord(value)) {
        const kind = key === 'patternProperties' ? 'pattern' : 'name';
        for (const name of Object.keys(value)) yield { kind, text: name };
      } else if (key === 'dependencies' && isRecord(value)) {
        for (const [name, names] of Object.entries(value)) {
          yield { kind: 'name', text: name };
          if (Array.isArray(names)) {
            for (const item of names)
              if (typeof item === 'string') yield { kind: 'name', text: item };
          }
        }
      }
    }
  }
}

/**
 * The first keyword given to the model that does not have its form, at any depth (a `maximum`
 * that is a text, a `required` that is no list of names, a `$ref` too long…), or `null`: the
 * catalog refuses the tool, since such a value would reach the model as it is (#489).
 */
export function illFormedKeyword(schema: unknown): string | null {
  for (const one of subschemas(schema)) {
    for (const [key, value] of Object.entries(one)) {
      const form = FORMS.get(key);
      if (form !== undefined && !form(value)) return key;
    }
  }
  return null;
}
