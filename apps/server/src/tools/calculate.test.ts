import { describe, expect, it } from 'vitest';

import { toolContext } from '../../test/toolContext.js';
import { CALCULATE_TOOL_NAME, createCalculateTool } from './calculate.js';
import { createToolRegistry, toSdkTools, type ToolResult } from './registry.js';

const CONTEXT = toolContext();
/** The SDK's execute options (tool call id, messages…), unused by the definitions themselves. */
const NO_OPTIONS = {} as never;

/** Runs one expression through the tool and returns what the model would get. */
async function calculated(
  expression: string,
): Promise<{ ok: boolean; result?: string; error?: string }> {
  const tool = createCalculateTool();
  const parameters = tool.parameters.safeParse({ expression });
  if (!parameters.success) return { ok: false, error: 'Invalid arguments: expression' };
  const result: ToolResult = await tool.execute(parameters.data, CONTEXT);
  const value = result.ok ? (result.value as { result: unknown }) : undefined;
  return result.ok && typeof value?.result === 'string'
    ? { ok: true, result: value.result }
    : { ok: false, ...(result.ok ? {} : { error: result.error }) };
}

/** The result of a successful run. */
async function resultOf(expression: string): Promise<string> {
  const result = await calculated(expression);
  if (!result.ok || typeof result.result !== 'string') {
    throw new Error(
      `the tool should succeed on ${JSON.stringify(expression)}: ${JSON.stringify(result)}`,
    );
  }
  return result.result;
}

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

  it('computes percentages as hundredths', async () => {
    expect(await resultOf('20% * 250')).toBe('50');
    expect(await resultOf('80 - 80 * 15%')).toBe('68');
    expect(await resultOf('150 + 10%')).toBe('150.1');
  });

  it('leaves the modulo operator alone', async () => {
    expect(await resultOf('7 % 2')).toBe('1');
  });

  it('converts units', async () => {
    expect(await resultOf('3.5 mi to km')).toBe('5.632704 km');
    expect(await resultOf('180 degF to degC')).toMatch(/^82\.2\d* degC$/);
  });

  it('accepts the French decimal comma, without touching the argument separators', async () => {
    expect(await resultOf('3,5 + 1')).toBe('4.5');
    expect(await resultOf('round(3,14159; 2)')).toBe('3.14');
    expect(await resultOf('max(1; 2)')).toBe('2');
    // A comma followed by a space is a separator, as the model writes them.
    expect(await resultOf('max(1, 2)')).toBe('2');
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

  it.each([
    ['import', "import('process')"],
    ['createUnit', "createUnit('dot', 'm')"],
    ['a nested evaluate', "evaluate('1 + 1')"],
    ['a nested parse', "parse('1 + 1')"],
    ['a nested compile', "compile('1 + 1')"],
    ['a nested parser', 'parser()'],
    ['simplify', 'simplify("2x + 3x")'],
    ['derivative', 'derivative("x^2", "x")'],
    ['resolve', 'resolve("x + 1", "x")'],
    ['rationalize', 'rationalize("x^2 + y")'],
    ['a structure builder', 'zeros(10^9)'],
    ['another structure builder', 'range(1, 10^9)'],
    ['an access to the environment', 'process'],
  ])('refuses %s', async (_case, expression) => {
    const refused = await calculated(expression);
    expect(refused.ok).toBe(false);
    expect(refused.error ?? '').toMatch(/^(Invalid expression|This expression uses a forbidden)/);
  });

  it('refuses an expression longer than the limit at the schema', () => {
    const tool = createCalculateTool();
    const onePoint = '1+1 '.repeat(50).trim();
    expect(onePoint.length).toBeLessThanOrEqual(200);
    expect(tool.parameters.safeParse({ expression: onePoint }).success).toBe(true);
    expect(tool.parameters.safeParse({ expression: `${'1'.repeat(201)} + 1` }).success).toBe(false);
  });

  it('refuses a factorial that would run for a long time, even through a variable', async () => {
    const start = Date.now();
    expect((await calculated('factorial(10^8)')).error ?? '').toContain('too costly');
    expect((await calculated('n = 10^8\nfactorial(n)')).error ?? '').toContain('too costly');
    // A long factorial would run for minutes: the refusal must be immediate.
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it('refuses a gamma that would run for a long time', async () => {
    expect((await calculated('gamma(10^9)')).error ?? '').toContain('too costly');
  });

  it('still computes small costly functions', async () => {
    expect(await resultOf('factorial(10)')).toBe('3628800');
    expect(await resultOf('gamma(5)')).toBe('24');
  });
});

describe('the name the server instructions point to', () => {
  it('is the tool name', () => {
    expect(CALCULATE_TOOL_NAME).toBe('calculate');
  });
});
