import { describe, expect, it } from 'vitest';

import { toolContext } from '../../test/toolContext.js';
import { CALCULATE_TOOL_NAME, createCalculateTool } from './calculate.js';
import {
  createCurrencyRatesService,
  type CurrencyRatesService,
  type RatesOutcome,
} from './currencyRates.js';
import { createToolRegistry, toSdkTools, type ToolResult } from './registry.js';

const CONTEXT = toolContext();
/** The SDK's execute options (tool call id, messages…), unused by the definitions themselves. */
const NO_OPTIONS = {} as never;

/** Runs one expression through the tool and returns what the model would get. */
async function calculated(
  expression: string,
  tool: ReturnType<typeof createCalculateTool> = createCalculateTool(),
): Promise<{ ok: boolean; result?: string; error?: string }> {
  const parameters = tool.parameters.safeParse({ expression });
  if (!parameters.success) return { ok: false, error: 'Invalid arguments: expression' };
  const result: ToolResult = await tool.execute(parameters.data, CONTEXT);
  const value = result.ok ? (result.value as { result: unknown }) : undefined;
  return result.ok && typeof value?.result === 'string'
    ? { ok: true, result: value.result }
    : { ok: false, ...(result.ok ? {} : { error: result.error }) };
}

/** The result of a successful run. */
async function resultOf(
  expression: string,
  tool: ReturnType<typeof createCalculateTool> = createCalculateTool(),
): Promise<string> {
  const result = await calculated(expression, tool);
  if (!result.ok || typeof result.result !== 'string') {
    throw new Error(
      `the tool should succeed on ${JSON.stringify(expression)}: ${JSON.stringify(result)}`,
    );
  }
  return result.result;
}

/**
 * Setup code of a worker that hangs forever once `wait()` is called: what a hostile expression
 * would need to loop, since the allowed functions all run in bounded time.
 */
const WAIT_SETUP =
  "ALLOWED_FUNCTIONS.add('wait'); math.import({ wait: () => { while (true); } }, { override: true });";

/** Setup code of a worker that eats memory until the resource limit kills it, once `hog()` runs. */
const HOG_SETUP =
  "ALLOWED_FUNCTIONS.add('hog'); math.import({ hog: () => { const held = []; while (true) held.push(new Array(10000).fill(0.1)); } }, { override: true });";

describe('createCalculateTool', () => {
  it('is a read tool the registry accepts', () => {
    const tool = createCalculateTool();
    expect(tool.name).toBe('calculate');
    expect(tool.kind).toBe('read');
    expect(createToolRegistry([tool]).all()).toEqual([tool]);
  });

  it('words its bubble « Murphy calcule », without arguments', () => {
    const tool = createCalculateTool();
    expect(tool.labels[0]?.({})).toEqual({
      running: 'calcule',
      done: 'a calculé',
      failed: "n'a pas pu calculer",
    });
  });

  it('runs through the SDK tools with an expression the model sends', async () => {
    const tools = toSdkTools([createCalculateTool()], CONTEXT);
    const result: unknown = await tools['calculate']?.execute?.(
      { expression: '1 + 1' },
      NO_OPTIONS,
    );
    expect(result).toMatchObject({ ok: true, value: { result: '2' } });
  });
});

describe('the expression the tool evaluates', () => {
  it('computes plain arithmetic exactly', async () => {
    expect(await resultOf('1 + 2')).toBe('3');
    expect(await resultOf('2 * (3 + 4)')).toBe('14');
    // Exact decimals: no 0.30000000000000004.
    expect(await resultOf('0.1 + 0.2')).toBe('0.3');
  });

  it('computes percentages the way a calculator does, natively', async () => {
    expect(await resultOf('150 + 10%')).toBe('165');
    expect(await resultOf('50 - 10%')).toBe('45');
    expect(await resultOf('20% * 250')).toBe('50');
    expect(await resultOf('10%')).toBe('0.1');
  });

  it('leaves the modulo operator alone', async () => {
    expect(await resultOf('7%2')).toBe('1');
    expect(await resultOf('mod(7; 2)')).toBe('1');
  });

  it('converts units, shown with fifteen significant digits at most', async () => {
    expect(await resultOf('3.5 mi to km')).toBe('5.632704 km');
    expect(await resultOf('180 degF to degC')).toBe('82.2222222222222 degC');
  });

  it('accepts the degree signs of a French message', async () => {
    expect(await resultOf('180 °F to °C')).toBe('82.2222222222222 degC');
    expect(await resultOf('180° in rad')).toBe('3.14159265358979 rad');
  });

  it('converts minutes, however they are written', async () => {
    expect(await resultOf('2 min to s')).toBe('120 s');
    expect(await resultOf('2min to s')).toBe('120 s');
    expect(await resultOf('2 minute to s')).toBe('120 s');
    // The target unit reads under the name it was translated to.
    expect(await resultOf('5 sec to min')).toBe('0.0833333333333333 minute');
  });

  it('keeps the unit system as the instance started it, whatever the units met', async () => {
    expect(await resultOf('10 kWh / 2 h')).toBe('5 kW');
    expect(await resultOf('1 ft')).toBe('1 ft');
    // The « auto » unit system keeps the units met along the way and would choose them for the
    // next derived results: `1 N * 1 m` would read uWh. It is put back after every calculation.
    expect(await resultOf('1 N * 1 m')).toBe('1 J');
    expect(await resultOf('1 J / 1 N')).toBe('1 m');
  });

  it('accepts the French decimal comma outside functions, and the semicolon inside them', async () => {
    expect(await resultOf('3,5 + 1')).toBe('4.5');
    // A French decimal reading, kept as documented: « 1,234 » is one and two hundredths…
    expect(await resultOf('1,234 + 1')).toBe('2.234');
    expect(await resultOf('round(3.14159; 2)')).toBe('3.14');
    expect(await resultOf('max(1; 2)')).toBe('2');
    // A comma followed by a space is a separator, as the model may write them.
    expect(await resultOf('max(1, 2)')).toBe('2');
  });

  it('shows one third with fifteen significant digits, the computation staying exact', async () => {
    expect(await resultOf('1/3')).toBe('0.333333333333333');
  });
});

describe('the expression the tool refuses', () => {
  it('answers a short message on an invalid expression, without a stack', async () => {
    const refused = await calculated('1 +');
    expect(refused).toMatchObject({ ok: false });
    const { error } = refused as { error: string };
    expect(error).toMatch(/^Invalid expression/);
    expect(error).not.toMatch(/\n/);
    expect(error.length).toBeLessThanOrEqual(160);
  });

  it('refuses a comma between digits inside functions or brackets, and says how to write them', async () => {
    for (const expression of ['max(1,2)', 'round(3,14159; 2)', '[1,2]', 'sum(1,2,3)']) {
      expect(await calculated(expression)).toMatchObject({
        ok: false,
        error:
          'Sépare les arguments par ; et écris les décimales avec un point dans les fonctions.',
      });
    }
  });

  it('refuses a comma outside a function call: one expression at a time', async () => {
    for (const expression of ['1, 2', '1; 2', 'a = 2', 'f(x) = x * x', 'x = 1\nx + 1']) {
      const refused = await calculated(expression);
      expect(refused.ok).toBe(false);
      expect(refused.error ?? '').toMatch(/^(Invalid expression|This expression uses a forbidden)/);
    }
  });

  it(
    'refuses a method call, whatever the object it hangs on, and the sandbox stays clean',
    { timeout: 20_000 },
    async () => {
      const forbidden = 'This expression uses a forbidden function.';
      // The method name is allowed, the object is not: evaluated, it would define a fake « km »
      // unit and corrupt every later conversion of the shared worker.
      expect(await calculated('createUnit("km", "1 m", {override: true}).abs(1)')).toMatchObject({
        ok: false,
        error: forbidden,
      });
      expect(await resultOf('5 km to m')).toBe('5000 m');
      expect(await calculated('config({number: "number"}).sqrt(4)')).toMatchObject({
        ok: false,
        error: forbidden,
      });
      expect(await resultOf('0.1 + 0.2')).toBe('0.3');
      expect(await calculated('random(1).abs(1)')).toMatchObject({ ok: false, error: forbidden });
      expect(await calculated('parse("1").sqrt(1)')).toMatchObject({ ok: false, error: forbidden });
      expect(await calculated('zeros([10^8]).abs(1)')).toMatchObject({
        ok: false,
        error: forbidden,
      });
      // The worker answers the next call: nothing died refusing these.
      expect(await resultOf('1 + 1')).toBe('2');
    },
  );

  it('refuses text constants: a calculation holds no words', async () => {
    const forbidden = 'This expression uses a forbidden function.';
    expect(await calculated('"abc"')).toMatchObject({ ok: false, error: forbidden });
    expect(await calculated('"1e400" + 1')).toMatchObject({ ok: false, error: forbidden });
  });

  it(
    'refuses a matrix raised to a power, however it is written, and keeps small matrices',
    { timeout: 15_000 },
    async () => {
      const forbidden = 'This expression uses a forbidden function.';
      expect(await calculated('[[1; 1]; [1; 1]]^(10^15)')).toMatchObject({
        ok: false,
        error: forbidden,
      });
      // Behind parentheses, or through the function `pow`: the same refusal.
      expect(await calculated('([[1; 1]; [1; 1]])^(10^15)')).toMatchObject({
        ok: false,
        error: forbidden,
      });
      expect(await calculated('pow([1; 1]; 2)')).toMatchObject({ ok: false, error: forbidden });
      expect(await resultOf('pow(2; 3)')).toBe('8');
      expect(await resultOf('(2)^3')).toBe('8');
      expect(await resultOf('sum([1; 2; 3])')).toBe('6');
    },
  );

  it('refuses a modulo beyond the precision of the numbers', { timeout: 10_000 }, async () => {
    // `mod(3^100, 7)` would answer 0 instead of 4: past the precision, a modulo reads nothing.
    const refused = await calculated('mod(3^100; 7)');
    expect(refused.ok).toBe(false);
    expect(refused.error ?? '').toMatch(/^Invalid expression/);
    expect(await resultOf('mod(10; 3)')).toBe('1');
    expect(await resultOf('10 % 3')).toBe('1');
  });

  it.each([
    ['config', 'config({number: "number"})'],
    ['import', "import('process')"],
    ['createUnit', "createUnit('dot', 'm')"],
    ['a nested evaluate', "evaluate('1 + 1')"],
    ['a nested parse', "parse('1 + 1')"],
    ['a nested compile', "compile('1 + 1')"],
    ['a nested parser', 'parser()'],
    ['random', 'random(10)'],
    ['a primality test', 'isPrime(10)'],
    ['a bitwise operation', 'bitAnd(7, 1)'],
    ['kron', 'kron([1], [2])'],
    ['format', 'format(1)'],
    ['simplify', 'simplify("2x + 3x")'],
    ['derivative', 'derivative("x^2", "x")'],
    ['a structure builder', 'zeros(10^9)'],
    ['another structure builder', 'range(1, 10^9)'],
    ['factorial', 'factorial(10)'],
  ])('refuses %s', async (_case, expression) => {
    expect(await calculated(expression)).toMatchObject({
      ok: false,
      error: 'This expression uses a forbidden function.',
    });
  });

  it('refuses a symbol outside the constants and the units', async () => {
    expect(await calculated('process')).toMatchObject({
      ok: false,
      error: 'Invalid expression: unknown symbol "process".',
    });
    expect(await calculated('typed')).toMatchObject({
      ok: false,
      error: 'Invalid expression: unknown symbol "typed".',
    });
  });

  it('keeps the shared sandbox untouched after a refused attempt to change it', async () => {
    // The configuration attack changes the instance for every later call; the allow-list keeps
    // it out, and the exact decimals stay exact.
    expect(await calculated('config({number: "number"})')).toMatchObject({ ok: false });
    expect(await resultOf('0.1 + 0.2')).toBe('0.3');
    expect(await calculated('config({precision: 100000})')).toMatchObject({ ok: false });
    expect(await resultOf('1/3')).toBe('0.333333333333333');
  });

  it('refuses an expression longer than the limit at the schema', () => {
    const tool = createCalculateTool();
    const onePoint = '1+1 '.repeat(50).trim();
    expect(onePoint.length).toBeLessThanOrEqual(200);
    expect(tool.parameters.safeParse({ expression: onePoint }).success).toBe(true);
    expect(tool.parameters.safeParse({ expression: `${'1'.repeat(201)} + 1` }).success).toBe(false);
  });

  it('answers in bounded time when the evaluation would loop, and still answers the next call', async () => {
    const tool = createCalculateTool({ extraWorkerSetup: WAIT_SETUP });
    const start = Date.now();
    expect((await calculated('wait()', tool)).error ?? '').toContain('too long');
    // The deadline itself is one second; the boot of the worker (loading mathjs) adds its own
    // time, up to seconds on a loaded machine.
    expect(Date.now() - start).toBeLessThan(5000);
    // The hung worker is gone: the next call runs on a fresh one.
    expect(await resultOf('1 + 1', tool)).toBe('2');
  }, 10_000);

  it('answers when the evaluation eats memory until its limit, and still answers the next call', async () => {
    const tool = createCalculateTool({ extraWorkerSetup: HOG_SETUP });
    const first = await calculated('hog()', tool);
    expect(first.ok).toBe(false);
    // The worker died of the resource limit: the next call runs on a fresh one.
    expect(await resultOf('1 + 1', tool)).toBe('2');
  }, 10_000);

  it(
    'answers an expression too costly for the deadline with the same message',
    { timeout: 15_000 },
    async () => {
      // A path the allow-list cannot rule out by name: huge but built of allowed pieces.
      const tool = createCalculateTool({
        extraWorkerSetup:
          "ALLOWED_FUNCTIONS.add('slowSum'); math.import({ slowSum: (n) => { let s = 0; for (let i = 0; i < n; i++) s += i; return s; } }, { override: true });",
      });
      expect((await calculated('slowSum(10^9)', tool)).error ?? '').toContain('too long');
    },
  );

  it('keeps the sandbox exact after a trigonometry that runs past the precision limit', async () => {
    // decimal.js raises the precision and the rounding of the BigNumber constructor for a
    // huge argument, and fails to restore them: every later number would be silently wrong.
    expect((await calculated('tan(10^1000)')).ok).toBe(false);
    expect(await resultOf('1/7')).toBe('0.142857142857143');
    expect(await resultOf('2^0.5')).toBe('1.4142135623731');
    expect(await resultOf('10 km to mi')).toBe('6.21371192237334 mi');
    expect((await calculated('sin(10^(10^15))')).ok).toBe(false);
    expect(await resultOf('1/3')).toBe('0.333333333333333');
  }, 10_000);

  it(
    'answers the call that follows an evaluation failure quickly, the worker having ended',
    { timeout: 10_000 },
    async () => {
      expect((await calculated('tan(10^1000)')).ok).toBe(false);
      const start = Date.now();
      expect(await resultOf('1 + 1')).toBe('2');
      // The worker ended with its error reply and its replacement boots at once: the next call
      // waits only for that boot (loading mathjs, up to a few seconds on a loaded machine),
      // never for the evaluation deadline on a dead worker.
      expect(Date.now() - start).toBeLessThan(3000);
    },
  );

  it(
    'does not rebuild the worker for a refusal that never evaluated anything',
    { timeout: 10_000 },
    async () => {
      let spawns = 0;
      const tool = createCalculateTool({
        onSpawn: () => {
          spawns += 1;
        },
      });
      await resultOf('1 + 1', tool);
      const before = spawns;
      expect((await calculated('1 +', tool)).ok).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 100));
      // A syntax error touches nothing in the sandbox: no replacement is being built for it,
      // the same worker answers on.
      expect(spawns).toBe(before);
      expect(await resultOf('1 + 1', tool)).toBe('2');
      expect(spawns).toBe(before);
    },
  );

  it(
    'does not rebuild a worker in advance when its boot cannot succeed',
    { timeout: 20_000 },
    async () => {
      let spawns = 0;
      const tool = createCalculateTool({
        // Thrown while loading, before the worker ever says « ready ».
        extraWorkerSetup: 'throw new Error("no boot");',
        onSpawn: () => {
          spawns += 1;
        },
      });
      expect((await calculated('1 + 1', tool)).ok).toBe(false);
      const after = spawns;
      expect(after).toBeGreaterThan(0);
      await new Promise((resolve) => setTimeout(resolve, 400));
      // No call, no replacement being built in advance: the boot cannot succeed, rebuilding it
      // without end would loop.
      expect(spawns).toBe(after);
      // A call builds workers again, bounded, and answers a short error.
      expect((await calculated('1 + 1', tool)).ok).toBe(false);
      expect(spawns).toBeGreaterThan(after);
    },
  );
});

/**
 * The daily file the fake ECB serves the currency tests: rates chosen so the conversions come out
 * on plain numbers, and one that repeats, dated. The quotes are single, as in the real file.
 */
const RATES_FILE = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/21/2005">
<Cube>
<Cube time='2026-12-04'>
<Cube currency='USD' rate='1.25'/>
<Cube currency='JPY' rate='150'/>
<Cube currency='GBP' rate='0.5'/>
<Cube currency='SEK' rate='3'/>
</Cube>
</Cube>
</gesmes:Envelope>`;

/** The rates of the fake ECB, fresh, or the last known ones when `stale` says so. */
function ratesServiceOf(outcome: RatesOutcome): CurrencyRatesService {
  return { rates: () => Promise.resolve(outcome) };
}

/** A rates service that counts its calls: what « the rates are not consulted » means. */
function countingRates(outcome: RatesOutcome): {
  service: CurrencyRatesService;
  calls: () => number;
} {
  let calls = 0;
  return {
    service: {
      rates: () => {
        calls += 1;
        return Promise.resolve(outcome);
      },
    },
    calls: () => calls,
  };
}

/** The rates of the fake ECB, read from its file. */
function freshRates(): CurrencyRatesService {
  return createCurrencyRatesService({ read: () => Promise.resolve(RATES_FILE) });
}

const FRESH: RatesOutcome = {
  ok: true,
  stale: false,
  rates: { date: '2026-12-04', rates: { EUR: '1', USD: '1.25', JPY: '150', GBP: '0.5', SEK: '3' } },
};

/** Runs one expression through a tool wired to `rates`, and gives the whole value or error. */
async function calculatedWithRates(
  expression: string,
  rates: CurrencyRatesService,
): Promise<
  | { ok: true; value: { result: string; rateDate: string; stale?: true } }
  | { ok: false; error: string }
> {
  const tool = createCalculateTool({ rates });
  const parameters = tool.parameters.safeParse({ expression });
  if (!parameters.success) return { ok: false, error: 'Invalid arguments: expression' };
  const result: ToolResult = await tool.execute(parameters.data, CONTEXT);
  return result.ok
    ? { ok: true, value: result.value as { result: string; rateDate: string; stale?: true } }
    : { ok: false, error: result.error };
}

describe('the currency conversions', () => {
  it('converts a currency into another at the rate of the file, and gives its date', async () => {
    await expect(calculatedWithRates('120 USD to EUR', freshRates())).resolves.toEqual({
      ok: true,
      value: { result: '96 EUR', rateDate: '2026-12-04' },
    });
    await expect(calculatedWithRates('120 USD to JPY', freshRates())).resolves.toEqual({
      ok: true,
      value: { result: '14400 JPY', rateDate: '2026-12-04' },
    });
    await expect(calculatedWithRates('3.5 EUR to USD', freshRates())).resolves.toEqual({
      ok: true,
      value: { result: '4.375 USD', rateDate: '2026-12-04' },
    });
    await expect(calculatedWithRates('10 GBP to USD', freshRates())).resolves.toEqual({
      ok: true,
      value: { result: '25 USD', rateDate: '2026-12-04' },
    });
  });

  it('accepts an expression as the amount, and the French decimal comma', async () => {
    await expect(calculatedWithRates('3 * 40 USD to EUR', freshRates())).resolves.toEqual({
      ok: true,
      value: { result: '96 EUR', rateDate: '2026-12-04' },
    });
    await expect(calculatedWithRates('1200,50 USD to EUR', freshRates())).resolves.toEqual({
      ok: true,
      value: { result: '960.4 EUR', rateDate: '2026-12-04' },
    });
  });

  it('accepts the codes however they are cased, and « in » for « to »', async () => {
    await expect(calculatedWithRates('120 usd to eur', freshRates())).resolves.toEqual({
      ok: true,
      value: { result: '96 EUR', rateDate: '2026-12-04' },
    });
    await expect(calculatedWithRates('120 USD in EUR', freshRates())).resolves.toEqual({
      ok: true,
      value: { result: '96 EUR', rateDate: '2026-12-04' },
    });
  });

  it('answers a division that repeats, cut at fifteen significant digits', async () => {
    await expect(calculatedWithRates('1 SEK to USD', freshRates())).resolves.toEqual({
      ok: true,
      value: { result: '0.416666666666667 USD', rateDate: '2026-12-04' },
    });
  });

  it('says when the rates are the last known ones, and still converts with them', async () => {
    const stale: RatesOutcome = { ...FRESH, stale: true };
    await expect(calculatedWithRates('120 USD to EUR', ratesServiceOf(stale))).resolves.toEqual({
      ok: true,
      value: { result: '96 EUR', rateDate: '2026-12-04', stale: true },
    });
  });

  it('answers a clear error for an unknown currency, without anything internal', async () => {
    const refused = await calculatedWithRates('120 XDX to EUR', freshRates());
    expect(refused).toMatchObject({ ok: false });
    const { error } = refused as { error: string };
    expect(error).toMatch(/unknown symbol "XDX"/);
    expect(error).not.toMatch(/\n/);
    expect(error).not.toMatch(/rate|Bank|ecb/i);
  });

  it('answers a clear error when no rate is known at all, without anything internal', async () => {
    const refused = await calculatedWithRates('120 USD to EUR', ratesServiceOf({ ok: false }));
    expect(refused).toMatchObject({ ok: false });
    const { error } = refused as { error: string };
    expect(error).toMatch(/^Currency rates are unavailable/);
    expect(error).not.toMatch(/\n/);
  });

  it('does not consult the rates for a conversion of plain units', async () => {
    const { service, calls } = countingRates(FRESH);
    await expect(calculatedWithRates('10 bar to psi', service)).resolves.toEqual({
      ok: true,
      value: { result: '145.037737738703 psi' },
    });
    await expect(calculatedWithRates('10 kip to lbf', service)).resolves.toEqual({
      ok: true,
      value: { result: '10000 lbf' },
    });
    expect(calls()).toBe(0);
  });

  it('refuses an amount that is not a plain number, and says so', async () => {
    // A unit glued to the amount, a complex result, parentheses that do not balance: none of
    // them means anything once a rate is applied.
    const withUnit = await calculatedWithRates('5 km USD to EUR', freshRates());
    expect(withUnit).toMatchObject({ ok: false });
    expect(withUnit.ok ? '' : withUnit.error).toMatch(/plain number/);
    const complex = await calculatedWithRates('sqrt(-1) USD to EUR', freshRates());
    expect(complex).toMatchObject({ ok: false });
    expect(complex.ok ? '' : complex.error).toMatch(/plain number/);
    const unbalanced = await calculatedWithRates('1) + (2 USD to EUR', freshRates());
    expect(unbalanced).toMatchObject({ ok: false });
    expect(unbalanced.ok ? '' : unbalanced.error).toMatch(/^Invalid expression/);
    // The plain amounts still convert.
    await expect(calculatedWithRates('120 USD to EUR', freshRates())).resolves.toMatchObject({
      ok: true,
      value: { result: '96 EUR', rateDate: '2026-12-04' },
    });
  });

  it('still converts the plain units when the rates are wired', async () => {
    await expect(calculatedWithRates('10 bar to kPa', freshRates())).resolves.toEqual({
      ok: true,
      value: { result: '1000 kPa' },
    });
    await expect(calculatedWithRates('2 min to s', freshRates())).resolves.toEqual({
      ok: true,
      value: { result: '120 s' },
    });
  });

  it('lets the tool without any rates service refuse a currency like an unknown symbol', async () => {
    const tool = createCalculateTool();
    const parameters = tool.parameters.safeParse({ expression: '120 USD to EUR' });
    const result: ToolResult = await tool.execute(parameters.data ?? {}, CONTEXT);
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? '' : result.error).toMatch(/unknown symbol "USD"/);
  });
});

describe('the name the server instructions point to', () => {
  it('is the tool name', () => {
    expect(CALCULATE_TOOL_NAME).toBe('calculate');
  });
});
