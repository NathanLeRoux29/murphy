import { create, all } from 'mathjs';
import { object, string } from 'zod';

import type { ToolDefinition, ToolResult, ToolWording } from './registry.js';

/** How a result reads: plain numbers keep their digits past 1e5. */
interface FormatOptions {
  notation: 'auto';
  lowerExp: number;
  upperExp: number;
}

/** How a function of the sandbox is called: whatever the expression gives it. */
type SandboxFunction = (...args: never[]) => unknown;

/**
 * The small part of mathjs the tool uses. Declared apart: the library's own types drown under
 * the strict rules, and the sandbox only ever needs these five entries.
 */
interface Sandbox {
  evaluate: (expression: string) => unknown;
  format: (value: unknown, options: FormatOptions) => string;
  import: (definitions: Record<string, unknown>, options: { override: boolean }) => void;
  /** The functions kept but bounded: their originals, read before they are replaced. */
  factorial: SandboxFunction;
  gamma: SandboxFunction;
  permutations: SandboxFunction;
  combinations: SandboxFunction;
  combinationsWithRep: SandboxFunction;
  multinomial: SandboxFunction;
  stirlingS2: SandboxFunction;
  bellNumbers: SandboxFunction;
  catalan: SandboxFunction;
  composition: SandboxFunction;
}

/** The tool's name, as the model calls it: the system instructions follow whether it is offered. */
export const CALCULATE_TOOL_NAME = 'calculate';

/** The longest expression, in characters once trimmed (`MAX_QUERY_LENGTH` of the search tools). */
const MAX_EXPRESSION_LENGTH = 200;

/** The longest result the tool shows, in characters: anything longer is of no use to a reply. */
const MAX_RESULT_LENGTH = 500;

/** The largest argument of a function whose cost grows with it (factorial, gamma…). */
const MAX_COSTLY_ARGUMENT = 10_000;

/**
 * The expression uses something the sandbox refuses (a function that would reach outside of it,
 * a structure builder…): the model must reword it, not insist.
 */
class ForbiddenExpressionError extends Error {}

/** The expression is valid but would run for too long (a huge factorial, say). */
class CostlyExpressionError extends Error {}

/**
 * The mathjs instance of the sandbox: exact numbers (`BigNumber`, so `0.1 + 0.2` is `0.3`), built
 * once. `mathjs` is synchronous, so the cost is bounded by the guards below rather than by a
 * worker: every function whose run time grows with its argument refuses past
 * `MAX_COSTLY_ARGUMENT`, and the builders of arbitrarily large structures are banned.
 */
// The types of mathjs hand `all` over as if it could be missing (a read in an indexed record):
// it is the whole library, and the empty map could never build a working sandbox.
const math = create(all ?? {}, {
  number: 'BigNumber',
  precision: 32,
}) as unknown as Sandbox;

/** The one way in, kept before it is banned: the sandbox itself may use it. */
const evaluate = math.evaluate;

/** What the sandbox answers when the model calls one of the banned functions. */
function banned(): never {
  throw new ForbiddenExpressionError();
}

/**
 * Wraps a function whose cost grows with its numeric arguments: past `MAX_COSTLY_ARGUMENT`, it
 * refuses instead of running for minutes (the check reads the values, so a variable escapes
 * nothing). Whatever is not an exact number is left to the original function.
 */
function costly(original: SandboxFunction, names: readonly string[]): SandboxFunction {
  return (...args) => {
    for (const arg of args) {
      if ((arg as { isBigNumber?: boolean } | undefined)?.isBigNumber === true) {
        const value = (arg as { toNumber(): number }).toNumber();
        if (!Number.isFinite(value) || Math.abs(value) > MAX_COSTLY_ARGUMENT) {
          throw new CostlyExpressionError(`too costly: ${names.join(', ')}`);
        }
      }
    }
    return original(...args);
  };
}

/**
 * What the model may not reach, by name: the ways to run code or to touch the environment
 * (`import`, the nested `evaluate`, `parse`, `compile`, `parser`, the JSON `reviver`), the
 * symbolic algebra (a small expression can expand into a huge one), the builders of structures
 * of an arbitrary size (a matrix of a billion zeros) and `zeta`, whose series can fail to
 * converge in any reasonable time.
 */
const BANNED = [
  'import',
  'createUnit',
  'evaluate',
  'parse',
  'compile',
  'parser',
  'reviver',
  'simplify',
  'derivative',
  'resolve',
  'rationalize',
  'expand',
  'zeros',
  'ones',
  'identity',
  'eye',
  'range',
  'sequence',
  'linspace',
  'logspace',
  'repeat',
  'resize',
  'matrixFromFunction',
  'zeta',
] as const;

/** The functions whose cost grows with their argument, kept but bounded, with their originals. */
const COSTLY: Record<string, SandboxFunction> = {
  factorial: math.factorial,
  gamma: math.gamma,
  permutations: math.permutations,
  combinations: math.combinations,
  combinationsWithRep: math.combinationsWithRep,
  multinomial: math.multinomial,
  stirlingS2: math.stirlingS2,
  bellNumbers: math.bellNumbers,
  catalan: math.catalan,
  composition: math.composition,
};

/** The replacements, by name: a ban, or a bounded cost. */
const overrides: Record<string, SandboxFunction> = {};
for (const name of BANNED) overrides[name] = banned;
for (const [name, original] of Object.entries(COSTLY)) {
  overrides[name] = costly(original, [name]);
}
// One call, whatever it takes: banning `import` replaces `math.import` itself.
math.import(overrides, { override: true });

/**
 * A `%` right after a number (or a closing parenthesis) and not right before one is a percentage:
 * « 150 + 10% », « 20% * 250 ». With a digit on both sides it is the modulo operator, as the
 * model writes it (« 7%2 »): left alone.
 */
const PERCENT = /(?<=[\d)])%(?![\d.])/g;

/**
 * A comma between two digits, without a space, is a French decimal mark: « 3,5 ». One with a
 * space after it (« max(1, 2) ») is an argument separator, kept as is.
 */
const DECIMAL_COMMA = /(?<=\d),(?=\d)/g;

/** The semicolon is the argument separator the model writes (« round(3,14159; 2) »). */
const ARGUMENT_SEPARATOR = /;/g;

/** The expression of the model, read as mathjs reads numbers and arguments. */
function ofFrenchNotation(expression: string): string {
  return expression
    .replace(PERCENT, '/100')
    .replace(DECIMAL_COMMA, '.')
    .replace(ARGUMENT_SEPARATOR, ',');
}

/**
 * How a result reads: mathjs writes a number in exponential notation past 1e5 by default, far
 * too early for a reply; the bounds below are the ones of a plain number (`3628800`, not
 * `3.6288e+6`).
 */
const FORMAT_OPTIONS = { notation: 'auto' as const, lowerExp: -7, upperExp: 21 };

/** One short line of the reason an expression failed: what the model adapts to, never a stack. */
function shortReason(error: unknown): string {
  const firstLine = String(error instanceof Error ? error.message : error).split('\n')[0] ?? '';
  return firstLine.slice(0, 120);
}

/** The wordings of the bubble: the tool says the same thing whatever it computes (issue #271). */
const WORDINGS: readonly ToolWording[] = [
  () => ({ running: 'calcule', done: 'a calculé', failed: "n'a pas pu calculer" }),
];

/**
 * One expression, evaluated in the sandbox above: its formatted result, or the short message of
 * its refusal. Everything that fails — a syntax error, a banned function, a too costly argument —
 * comes back as a short message for the model, never as a breakdown of a service: the bubble
 * shows the refusal as done.
 */
function compute(expression: string): ToolResult {
  try {
    const value: unknown = evaluate(ofFrenchNotation(expression));
    const formatted = math.format(value, FORMAT_OPTIONS);
    if (formatted.length > MAX_RESULT_LENGTH) throw new CostlyExpressionError('result');
    return { ok: true, value: { result: formatted } };
  } catch (error) {
    if (error instanceof ForbiddenExpressionError) {
      return { ok: false, error: 'This expression uses a forbidden function.' };
    }
    if (error instanceof CostlyExpressionError) {
      return { ok: false, error: 'Expression too costly to evaluate.' };
    }
    return { ok: false, error: `Invalid expression: ${shortReason(error)}` };
  }
}

/**
 * The `calculate` tool: one expression in, its exact result out. Arithmetic, percentages, unit
 * conversions (« 3,5 mi to km »), in the sandbox above.
 */
export function createCalculateTool(): ToolDefinition {
  return {
    name: CALCULATE_TOOL_NAME,
    description:
      'Calculate one mathematical expression, exactly (no rounding drift): arithmetic, powers, ' +
      'percentages (write 10% for 10/100), functions, and unit conversions with `to` ' +
      '(3.5 mi to km, 180 degF to degC). Use it whenever a numeric result matters, instead of ' +
      'computing it yourself. Write decimals with a comma (3,5) and separate the arguments of a ' +
      'function with a semicolon (round(3,14159; 2)). It knows no currency exchange rate: search ' +
      'the web for one, then calculate with it. Nothing is kept between calls: one ' +
      'self-contained expression per call.',
    parameters: object({
      expression: string().trim().min(1).max(MAX_EXPRESSION_LENGTH),
    }),
    kind: 'read',
    labels: WORDINGS,
    execute: ({ expression }: { expression: string }) => Promise.resolve(compute(expression)),
  };
}
