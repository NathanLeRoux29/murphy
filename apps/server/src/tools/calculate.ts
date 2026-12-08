import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { object, string } from 'zod';

import type { ToolDefinition, ToolWording } from './registry.js';
import { buildWorkerSource } from './calculateWorker.js';
import type { CurrencyRatesService } from './currencyRates.js';

/** The tool's name, as the model calls it: the system instructions follow whether it is offered. */
export const CALCULATE_TOOL_NAME = 'calculate';

/** The longest expression, in characters once trimmed (`MAX_QUERY_LENGTH` of the search tools). */
const MAX_EXPRESSION_LENGTH = 200;

/** The evaluation is abandoned, and the worker with it, after this long. */
const MAX_EVAL_MS = 1_000;

/** The heap the worker may keep (`resourceLimits`): a runaway computation dies well before it
 * starves the server. */
const MAX_WORKER_HEAP_MB = 64;

/** What the worker answers to the tool, as the message protocol carries it. */
type WorkerReply =
  { ok: true; result: string; closing?: true } | { ok: false; error: string; closing?: true };

/** The deadline was reached: the model must simplify, not insist. */
const TOO_LONG = 'The calculation took too long: simplify the expression.';

/** The worker died (its resource limit, say): the call is lost, the next one starts anew. */
const WORKER_DIED = 'The calculation failed.';

/** The expression of the model is refused before it reaches the sandbox. */
class RefusedExpressionError extends Error {}

/**
 * The `%` the model writes for a percentage is read by mathjs natively (`150 + 10%` is 165, and
 * `7%2` is the modulo), and the degree signs of a French message name the units mathjs knows:
 * « 180 °F to °C ».
 */
const DEGREES: readonly (readonly [RegExp, string])[] = [
  [/°F/g, 'degF'],
  [/°C/g, 'degC'],
  [/°/g, 'deg'],
];

/**
 * Reads the expression the model wrote as mathjs reads numbers and arguments: a comma between
 * two digits is a French decimal mark, but only outside functions and brackets — inside them it
 * is ambiguous (`max(1,2)` would silently become `max(1.2)`), so it is refused with the line
 * that says how to write it. A semicolon is an argument separator inside a call; anywhere else,
 * like any comma or any line break, it would chain statements together: refused. The same scan
 * never lets a silent wrong number through.
 */
function ofFrenchNotation(expression: string): string {
  let converted = '';
  let depth = 0;
  // By index, not by code points: whatever the characters the expression carries, each one is
  // copied as is, and the neighbours a rule reads (digits, brackets) are all single units.
  for (let index = 0; index < expression.length; index += 1) {
    const character = expression.charAt(index);
    const previous = expression[index - 1];
    const next = expression[index + 1];
    const digitsAround =
      (previous === undefined || /\d/.test(previous)) && (next === undefined || /\d/.test(next));
    switch (character) {
      case '\n':
      case '\r':
        throw new RefusedExpressionError('Invalid expression: one expression at a time.');
      case '(':
      case '[':
        depth += 1;
        converted += character;
        continue;
      case ')':
      case ']':
        depth = Math.max(depth - 1, 0);
        converted += character;
        continue;
      case ';':
        if (depth === 0) {
          throw new RefusedExpressionError('Invalid expression: one expression at a time.');
        }
        converted += ',';
        continue;
      case ',':
        if (depth === 0) {
          if (digitsAround) {
            converted += '.';
            continue;
          }
          throw new RefusedExpressionError('Invalid expression: one expression at a time.');
        }
        if (digitsAround) {
          throw new RefusedExpressionError(
            'Sépare les arguments par ; et écris les décimales avec un point dans les fonctions.',
          );
        }
        converted += ',';
        continue;
      default:
        converted += character;
    }
  }
  for (const [sign, unit] of DEGREES) converted = converted.replace(sign, unit);
  for (const [name, unit] of SHADOWED_UNITS) converted = converted.replace(name, unit);
  return converted;
}

/**
 * The unit names a function of the same name hides in mathjs: `2 min` would multiply by the
 * function `min`, `5 sec` by the secant. A `min` or a `sec` that does not call the function
 * means the unit, glued to a number or not. (The unit `chain` stays hidden: no other name
 * names it.)
 */
const SHADOWED_UNITS: readonly (readonly [RegExp, string])[] = [
  [/(?<![a-zA-Z])min\b(?!\s*\()/g, ' minute'],
  [/(?<![a-zA-Z])sec\b(?!\s*\()/g, ' second'],
];

/** The resolved path of mathjs, as the worker requires it, whatever the working directory. */
const mathjsPath = createRequire(import.meta.url).resolve('mathjs');

/**
 * A currency conversion the model wrote: an amount, then the source code and the target one. The
 * codes are read however they are cased, and only ones the rates table knows are currencies —
 * anything else (a unit of three letters, say) goes to the sandbox as any expression would.
 */
const CURRENCY_CONVERSION = /^(.+?)\s+([A-Za-z]{3})\s+(?:to|in)\s+([A-Za-z]{3})\s*$/;

/** A real number without a unit, as the worker formats one: the only thing a rate converts. */
const PLAIN_NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/**
 * The message when no rate is known at all and the codes are no units of the sandbox: the bank
 * is the problem, not the expression. A word of its own, instead of the refusal of an unknown
 * symbol, which would read like a typo.
 */
const RATES_UNAVAILABLE =
  'Currency rates are unavailable right now: say so, or search the web for a rate and calculate with it.';

/** The message when the amount before the codes is not a plain number: no unit, no complex. */
const PLAIN_AMOUNT_ONLY = 'The amount to convert must be a plain number: write 120 USD to EUR.';

/**
 * One worker thread and its queue. The worker holds the whole sandbox; a call that does not
 * answer before `MAX_EVAL_MS` is abandoned and the worker terminated — a fresh one is built at
 * once and waits ready. A worker that dies (its resource limit, its own end after a failed
 * evaluation, say) is replaced the same way. The calls of one evaluator wait for one another:
 * the worker answers them in order.
 */
function createEvaluator(
  source: string,
  onSpawn?: () => void,
): { evaluate(expression: string): Promise<WorkerReply> } {
  let worker: Worker | undefined;
  /** Settles once the worker said it is ready: loading mathjs is not part of the deadline. */
  let ready: Promise<void> = Promise.resolve();
  /** The workers that said « ready »: only those are replaced in advance. */
  const readyWorkers = new Set<Worker>();
  let queue: Promise<void> = Promise.resolve();

  function spawnWorker(): Worker {
    const spawned = new Worker(source, {
      eval: true,
      resourceLimits: { maxOldGenerationSizeMb: MAX_WORKER_HEAP_MB },
    });
    onSpawn?.();
    // The process must be able to stop without waiting for an idle worker.
    spawned.unref();
    // A worker that dies (its heap limit, say) raises an `error`: swallowed here, the call in
    // flight learns the death from `exit`, and a fresh worker is built at once.
    spawned.on('error', () => undefined);
    // A worker may end on its own (an evaluation that failed, its sandbox being unusable after
    // it): heard for good, so no call is ever sent to a worker that is gone.
    spawned.on('exit', () => {
      if (worker === spawned) discard(spawned);
    });
    worker = spawned;
    ready = new Promise((resolveReady) => {
      const onReady = (): void => {
        spawned.off('exit', onExit);
        readyWorkers.add(spawned);
        resolveReady();
      };
      const onExit = (): void => {
        spawned.off('message', onReady);
        resolveReady();
      };
      spawned.once('message', onReady);
      spawned.once('exit', onExit);
    });
    return spawned;
  }

  /**
   * Loses a worker that is gone. One that had said « ready » is replaced at once: the boot of
   * its replacement (loading mathjs) starts while the model rewords its expression, instead of
   * delaying the next call by as much. One that never made it that far is not — its boot cannot
   * succeed, and replacing it in advance would loop; the next call builds one itself, and
   * answers a short error if that fails again.
   */
  function discard(dying: Worker): void {
    if (worker !== dying) return;
    worker = undefined;
    if (readyWorkers.delete(dying)) spawnWorker();
  }

  function ensureWorker(): Worker {
    return worker ?? spawnWorker();
  }

  async function runOnce(expression: string, attempts = 0): Promise<WorkerReply> {
    const current = ensureWorker();
    // The worker may still be loading mathjs: the deadline arms once it is ready. If it died
    // while loading, its replacement is already built: this call starts over on it.
    await ready;
    if (worker !== current) {
      if (attempts >= 3) return { ok: false, error: WORKER_DIED };
      return runOnce(expression, attempts + 1);
    }
    return new Promise((resolve) => {
      let settled = false;
      const onMessage = (reply: unknown): void => {
        const heard = reply as WorkerReply;
        // A `closing` reply is the worker's last word: its sandbox was shaken (a computation
        // that failed, a configuration that moved), it ends with it, and its replacement starts
        // at once, without racing its exit event. A refusal that never evaluated anything does
        // not close it.
        if (heard.closing) discard(current);
        settle(heard);
      };
      const onExit = (): void => {
        // Whatever killed it (a timeout elsewhere, its heap limit), the worker is gone.
        discard(current);
        settle({ ok: false, error: WORKER_DIED });
      };
      const timer = setTimeout(() => {
        void current.terminate();
        discard(current);
        settle({ ok: false, error: TOO_LONG });
      }, MAX_EVAL_MS);
      function settle(reply: WorkerReply): void {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        current.off('message', onMessage);
        current.off('exit', onExit);
        resolve(reply);
      }
      current.once('message', onMessage);
      current.once('exit', onExit);
      current.postMessage({ expression });
    });
  }

  return {
    evaluate(expression: string): Promise<WorkerReply> {
      const run = queue.then(() => runOnce(expression));
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
}

/** The evaluator every tool shares: one worker for the whole server. */
let sharedEvaluator: ReturnType<typeof createEvaluator> | undefined;

/**
 * Whether a code of a conversion is a unit of the sandbox, read as the model wrote it: `1 code`
 * evaluates for a unit, and is refused for anything else (a currency, a word the model left
 * in). The sandbox itself is the only list of units, and it is case-sensitive where the
 * currencies are not.
 */
async function unitCodeOf(
  evaluator: ReturnType<typeof createEvaluator>,
  code: string,
): Promise<boolean> {
  return (await evaluator.evaluate(`1 ${code}`)).ok;
}

/** The wordings of the bubble: the tool says the same thing whatever it computes (issue #271). */
const WORDINGS: readonly ToolWording[] = [
  () => ({ running: 'calcule', done: 'a calculé', failed: "n'a pas pu calculer" }),
];

/** The options of the tool: the tests may plant a function of their own in the worker. */
export interface CalculateOptions {
  /**
   * Code run once, in the worker, after the sandbox is built: how a test plants a function that
   * loops or eats memory, to prove the deadline and the resource limit hold. Never given in
   * production, which uses the shared worker.
   */
  extraWorkerSetup?: string;
  /** Called each time the evaluator builds a worker: how a test counts the boots. */
  onSpawn?: () => void;
  /**
   * Where the currency rates come from: the daily file of the ECB in production, read at most
   * once a day and kept in memory; a fake in the tests, which never reach the network. Without
   * it, no currency is known and the conversions are refused like any unknown symbol.
   */
  rates?: CurrencyRatesService;
}

/**
 * The `calculate` tool: one expression in, its exact result out. Arithmetic, percentages, unit
 * conversions (« 3,5 mi to km »), evaluated in a worker thread that a hostile expression cannot
 * hold for long: the deadline ends it, the heap limit starves it, and the allow-list leaves
 * nothing that would reach outside of the sandbox. Every refusal comes back as a short message
 * for the model, never as a breakdown of a service: the bubble shows the refusal as done.
 */
export function createCalculateTool(options: CalculateOptions = {}): ToolDefinition {
  // Any option of the tests gives the tool its own worker: the shared one stays anonymous.
  const evaluator =
    options.extraWorkerSetup === undefined && options.onSpawn === undefined
      ? (sharedEvaluator ??= createEvaluator(buildWorkerSource({ mathjsPath })))
      : createEvaluator(
          buildWorkerSource({
            mathjsPath,
            ...(options.extraWorkerSetup === undefined
              ? {}
              : { extraSetup: options.extraWorkerSetup }),
          }),
          options.onSpawn,
        );
  return {
    name: CALCULATE_TOOL_NAME,
    description:
      'Calculate one mathematical expression, exactly (no rounding drift): arithmetic, powers, ' +
      'percentages (150 + 10% is 165), functions, and unit conversions with `to` (3.5 mi to km, ' +
      '180 °F to °C). Use it whenever a numeric result matters, instead of computing it ' +
      'yourself. Write decimals with a comma outside functions (3,5), and with a dot inside ' +
      'them, separating the arguments with a semicolon (round(3.14159; 2)). It converts ' +
      'currencies too, written as their 3-letter code (120 USD to EUR), at the daily rate of ' +
      'the European Central Bank: the answer gives rateDate, the date of the rate, and stale ' +
      'when the bank could not be reached and these are the last known rates. Nothing is kept ' +
      'between calls: one single-line expression per call.',
    parameters: object({
      expression: string().trim().min(1).max(MAX_EXPRESSION_LENGTH),
    }),
    kind: 'read',
    labels: WORDINGS,
    execute: async ({ expression }: { expression: string }) => {
      let converted: string;
      try {
        converted = ofFrenchNotation(expression);
      } catch (error) {
        if (error instanceof RefusedExpressionError) {
          return { ok: false, error: error.message };
        }
        throw error;
      }
      const ratesService = options.rates;
      if (ratesService !== undefined) {
        const conversion = CURRENCY_CONVERSION.exec(converted);
        if (conversion !== null) {
          const amount = conversion[1] ?? '';
          const from = conversion[2] ?? '';
          const to = conversion[3] ?? '';
          // Probed as written: the units of the sandbox are case-sensitive, the currencies are
          // not. Two units (`10 bar to psi`) are a conversion of the sandbox alone: the rates
          // are not even consulted.
          const [unitFrom, unitTo] = await Promise.all([
            unitCodeOf(evaluator, from),
            unitCodeOf(evaluator, to),
          ]);
          if (!(unitFrom && unitTo)) {
            const rates = await ratesService.rates();
            if (rates.ok) {
              const rateFrom = rates.rates.rates[from.toUpperCase()];
              const rateTo = rates.rates.rates[to.toUpperCase()];
              // Only known codes are currencies: anything else (a word the model left in, a
              // currency the bank does not publish) goes to the sandbox, which answers its own
              // refusal or converts the units it knows there.
              if (rateFrom !== undefined && rateTo !== undefined) {
                // The amount is evaluated first, alone: a rate means something only on a plain
                // number, without a unit and without a complex part, and its evaluation refuses
                // an amount whose parentheses do not balance.
                const amountReply = await evaluator.evaluate(amount);
                if (!amountReply.ok) return { ok: false, error: amountReply.error };
                if (!PLAIN_NUMBER.test(amountReply.result)) {
                  return { ok: false, error: PLAIN_AMOUNT_ONLY };
                }
                // The conversion itself stays in the sandbox: the exact numbers and the
                // formatting of every other result are the same here. The rates travel inside
                // the expression, as plain numbers the parser of the file already validated:
                // they were read in the main thread, and the sandbox evaluates the arithmetic
                // as for any expression.
                const reply = await evaluator.evaluate(
                  `${amountReply.result} / ${rateFrom} * ${rateTo}`,
                );
                if (!reply.ok) return { ok: false, error: reply.error };
                return {
                  ok: true,
                  value: {
                    result: `${reply.result} ${to.toUpperCase()}`,
                    rateDate: rates.rates.date,
                    ...(rates.stale ? { stale: true } : {}),
                  },
                };
              }
            } else {
              // No rate at all, and at least one code is no unit: the rates are the problem.
              return { ok: false, error: RATES_UNAVAILABLE };
            }
          }
        }
      }
      const reply = await evaluator.evaluate(converted);
      return reply.ok
        ? { ok: true, value: { result: reply.result } }
        : { ok: false, error: reply.error };
    },
  };
}
