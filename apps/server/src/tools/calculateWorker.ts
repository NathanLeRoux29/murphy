/**
 * The source of the worker thread that evaluates the expressions of `calculate`. The whole
 * sandbox of mathjs lives in the worker, built from a string so that the built server needs no
 * worker file: the instance of mathjs is never reachable from the main thread, and a worker that
 * misbehaves is terminated and replaced whole.
 */

/**
 * The operators the model may use: the four operations and their unary forms, powers, the
 * percentage (natively, `150 + 10%` is 165) and the modulo, and the unit conversions.
 */
const ALLOWED_OPERATORS = ['+', '-', '*', '/', '^', '%', 'to', 'in'];

/**
 * The functions the model may call: arithmetic, powers and roots, trigonometry and its
 * inverses, logarithms and exponentials, the roundings, and the few that answer « the smallest,
 * the largest, the average ». Everything else — the random, the primality tests, the bitwise
 * operations, the combinatories, the symbolic algebra, the builders of structures — is refused.
 */
const ALLOWED_FUNCTIONS = [
  'abs',
  'sqrt',
  'cbrt',
  'nthRoot',
  'pow',
  'exp',
  'log',
  'log10',
  'log2',
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'atan2',
  'sinh',
  'cosh',
  'tanh',
  'asinh',
  'acosh',
  'atanh',
  'round',
  'floor',
  'ceil',
  'fix',
  'min',
  'max',
  'sum',
  'mean',
  'median',
  'mod',
];

/** The named constants the model may read, besides every unit name (`Unit.isValuelessUnit`). */
const ALLOWED_SYMBOLS = ['pi', 'e', 'tau', 'phi', 'i', 'true', 'false'];

/** The most elements a matrix written in the expression may hold: enough for any calculation. */
const MAX_MATRIX_ELEMENTS = 100;

/** The result the tool shows, in characters: anything longer is of no use to a reply. */
const MAX_RESULT_LENGTH = 500;

/** The source of the worker, as it runs: CommonJS, on the resolved path of mathjs. */
export function buildWorkerSource({
  mathjsPath,
  extraSetup = '',
}: {
  mathjsPath: string;
  extraSetup?: string;
}): string {
  return `
const { create, all } = require(${JSON.stringify(mathjsPath)});
const math = create(all, { number: 'BigNumber', precision: 32 });
const ALLOWED_OPERATORS = new Set(${JSON.stringify(ALLOWED_OPERATORS)});
const ALLOWED_FUNCTIONS = new Set(${JSON.stringify(ALLOWED_FUNCTIONS)});
const ALLOWED_SYMBOLS = new Set(${JSON.stringify(ALLOWED_SYMBOLS)});
const MAX_MATRIX_ELEMENTS = ${String(MAX_MATRIX_ELEMENTS)};
const MAX_RESULT_LENGTH = ${String(MAX_RESULT_LENGTH)};
const FORBIDDEN = 'This expression uses a forbidden function.';

/** Thrown by the check below: the model must reword the expression, not insist. */
class ForbiddenExpressionError extends Error {}

/** Thrown by the check below for a name the sandbox does not know: a typo, most likely. */
class UnknownSymbolError extends Error {}

/** How many elements a matrix literal holds, its nested rows included. */
function countElements(node) {
  if (node.type !== 'ArrayNode' && node.type !== 'MatrixNode') return 1;
  return (node.items ?? []).reduce((total, item) => total + countElements(item), 0);
}

/**
 * Walks the tree and refuses everything outside the lists above. Default deny on the kinds of
 * node too: only plain numbers, allowed symbols and operators, allowed function calls (the
 * called function must be a bare name, never a method on an object), parentheses and small
 * matrices are read — an assignment, a function definition, an index, an accessor or a text is
 * refused, so nothing can change the state of the instance from one call to the next.
 */
function check(node) {
  switch (node.type) {
    case 'ConstantNode': {
      // Numbers arrive as BigNumber objects (the instance config), booleans as booleans:
      // anything else — a quoted text, say — is not a calculation.
      const value = node.value;
      const number =
        typeof value === 'number' ||
        typeof value === 'boolean' ||
        (value !== null && typeof value === 'object' && value.isBigNumber === true);
      if (!number) throw new ForbiddenExpressionError();
      return;
    }
    case 'ParenthesisNode':
      check(node.content);
      return;
    case 'OperatorNode': {
      if (!ALLOWED_OPERATORS.has(node.op)) throw new ForbiddenExpressionError();
      const args = node.args ?? [];
      // A matrix raised to a power grows without bound: refused, however small it looks,
      // however it is written (behind parentheses too).
      if (node.op === '^' && isMatrix(operandOf(args[0]))) throw new ForbiddenExpressionError();
      if (node.fn && typeof node.fn === 'object') check(node.fn);
      args.forEach(check);
      return;
    }
    case 'FunctionNode': {
      if (
        !node.fn ||
        node.fn.type !== 'SymbolNode' ||
        !ALLOWED_FUNCTIONS.has(node.fn.name)
      ) {
        throw new ForbiddenExpressionError();
      }
      // pow raises its first argument: a matrix there grows without bound, refused as with ^.
      if (node.fn.name === 'pow' && isMatrix(operandOf((node.args ?? [])[0]))) {
        throw new ForbiddenExpressionError();
      }
      (node.args ?? []).forEach(check);
      return;
    }
    case 'SymbolNode':
      if (!ALLOWED_SYMBOLS.has(node.name) && !math.Unit.isValuelessUnit(node.name)) {
        throw new UnknownSymbolError('Invalid expression: unknown symbol "' + node.name + '".');
      }
      return;
    case 'ArrayNode':
    case 'MatrixNode':
      if (countElements(node) > MAX_MATRIX_ELEMENTS) throw new ForbiddenExpressionError();
      (node.items ?? []).forEach(check);
      return;
    default:
      throw new ForbiddenExpressionError();
  }
}

/** One short line of the reason an expression failed: what the model adapts to, never a stack. */
function shortReason(error) {
  return String(error && error.message ? error.message : error).split('\\n')[0].slice(0, 120);
}

/** The operand, parentheses stripped: what it really is. */
function operandOf(node) {
  while (node && node.type === 'ParenthesisNode') node = node.content;
  return node;
}

/** Whether the node is a matrix literal, however nested. */
function isMatrix(node) {
  return node !== undefined && (node.type === 'ArrayNode' || node.type === 'MatrixNode');
}

const { parentPort } = require('node:worker_threads');
${extraSetup}
// The configuration of the exact numbers, as the instance built it: a function of decimal.js
// raises it and fails to restore it (a trigonometry on a huge argument, say), and every later
// number would be silently wrong until it is put back.
const BigNumberConstructor = math.BigNumber;
const SANDBOX_CONFIG = {
  precision: BigNumberConstructor.precision,
  rounding: BigNumberConstructor.rounding,
};
// The « auto » system of units keeps every unit met along the way and would choose it for the
// next derived results (1 N * 1 m would read uWh after a kWh): what it held at the start is
// put back after every message.
const UNIT_SYSTEM = math.Unit.UNIT_SYSTEMS.auto;
const UNIT_SYSTEM0 = { ...UNIT_SYSTEM };
// The modulo past the precision of the numbers reads a wrong result (mod(3^100, 7) would
// answer 0 instead of 4): it refuses. The % operator evaluates through mod as well.
const MOD_LIMIT = math.bignumber('1e32');
const mod = math.mod;
math.import(
  {
    mod: (x, y) => {
      if (x && x.isBigNumber && x.abs().gte(MOD_LIMIT)) {
        throw new Error('a modulo that large is beyond the precision of the numbers');
      }
      return mod(x, y);
    },
  },
  { override: true },
);
// The main thread waits for this before it sends anything: loading mathjs is not part of the
// evaluation deadline.
parentPort.postMessage({ ready: true });
parentPort.on('message', ({ expression }) => {
  // Set once the sandbox starts computing: a failure from there on may leave decimal.js in a
  // state nothing outside can fully reset, and the worker ends with its reply. A refusal made
  // before any evaluation (a syntax error, a forbidden function) touches nothing: the worker
  // answers on.
  let computing = false;
  let failed = false;
  let reply = { ok: false, error: 'No answer.' };
  try {
    const tree = math.parse(expression);
    check(tree);
    computing = true;
    const value = tree.evaluate();
    const formatted = math.format(value, {
      notation: 'auto',
      lowerExp: -7,
      upperExp: 21,
      precision: 15,
    });
    if (formatted.length > MAX_RESULT_LENGTH) throw new Error('Result too large to show.');
    reply = { ok: true, result: formatted };
  } catch (error) {
    if (computing) failed = true;
    if (error instanceof ForbiddenExpressionError) {
      reply = { ok: false, error: FORBIDDEN };
    } else if (error instanceof UnknownSymbolError) {
      reply = { ok: false, error: error.message };
    } else {
      reply = { ok: false, error: 'Invalid expression: ' + shortReason(error) };
    }
  } finally {
    // Back exactly where the instance started, after every message, error or not: the
    // configuration of the exact numbers, and the units the « auto » system kept on the way.
    const precision = BigNumberConstructor.precision;
    const rounding = BigNumberConstructor.rounding;
    BigNumberConstructor.set(SANDBOX_CONFIG);
    const configChanged =
      precision !== SANDBOX_CONFIG.precision || rounding !== SANDBOX_CONFIG.rounding;
    for (const name of Object.keys(UNIT_SYSTEM)) {
      if (!(name in UNIT_SYSTEM0)) delete UNIT_SYSTEM[name];
    }
    Object.assign(UNIT_SYSTEM, UNIT_SYSTEM0);
    // A configuration that moved, or a computation that failed, may have shaken the sandbox
    // deeper than the values above show: the worker ends, saying so, and the next call runs on
    // a fresh one.
    const closing = failed || configChanged;
    parentPort.postMessage(closing ? { ...reply, closing: true } : reply);
    if (closing) parentPort.close();
  }
});
`;
}
