import { object, string } from 'zod';
import { describe, expect, it, vi } from 'vitest';

import type { Db } from '../db/client.js';
import { createToolRegistry, toSdkTools, type ToolDefinition } from './registry.js';

const CITY = object({ city: string().min(1).max(100) });

function weatherTool(execute: ToolDefinition['execute']): ToolDefinition {
  return {
    name: 'weather',
    description: 'Get the current weather of a city.',
    parameters: CITY,
    kind: 'read',
    label: (args) => `regarde la météo à ${(args as { city: string }).city}`,
    resultLabel: (args) => `a regardé la météo à ${(args as { city: string }).city}`,
    execute,
  };
}

const DB = {} as Db;
const SIGNAL = new AbortController().signal;
/** The SDK's execute options (tool call id, messages…), unused by the definitions themselves. */
const NO_OPTIONS = {} as never;
const CONTEXT = { db: DB, signal: SIGNAL };

describe('createToolRegistry', () => {
  it('exposes the definitions it was given', () => {
    const weather = weatherTool(vi.fn());
    const registry = createToolRegistry([weather]);
    expect(registry.all()).toEqual([weather]);
  });

  it('refuses two tools with the same name', () => {
    expect(() => createToolRegistry([weatherTool(vi.fn()), weatherTool(vi.fn())])).toThrow(
      'weather',
    );
  });

  it('refuses a write tool without a proposal', () => {
    const wipe = { ...weatherTool(vi.fn()), kind: 'write' as const };
    expect(() => createToolRegistry([wipe])).toThrow('proposal');
  });

  it.each([' Weather', 'été', 'x'.repeat(65), 'a b'])('refuses the malformed name %j', (name) => {
    const tool = { ...weatherTool(vi.fn()), name };
    expect(() => createToolRegistry([tool])).toThrow('name');
  });
});

describe('toSdkTools', () => {
  it('refuses two definitions with the same name', () => {
    expect(() => toSdkTools([weatherTool(vi.fn()), weatherTool(vi.fn())], CONTEXT)).toThrow(
      'weather',
    );
  });

  it('converts each definition to an SDK tool with its name and description', () => {
    const weather = weatherTool(vi.fn());
    const tools = toSdkTools([weather], CONTEXT);
    expect(Object.keys(tools)).toEqual(['weather']);
    expect(tools['weather']?.description).toBe(weather.description);
    // The schema is passed as is: the SDK converts it for the model.
    expect(tools['weather']?.inputSchema).toBe(weather.parameters);
  });

  it('runs the definition through the parsed arguments', async () => {
    const execute = vi.fn().mockResolvedValue({ ok: true, value: { summary: 'Soleil' } });
    const tools = toSdkTools([weatherTool(execute)], CONTEXT);
    const result: unknown = await tools['weather']?.execute?.({ city: 'Lyon' }, NO_OPTIONS);
    expect(result).toEqual({ ok: true, value: { summary: 'Soleil' } });
    expect(execute).toHaveBeenCalledWith({ city: 'Lyon' }, CONTEXT);
  });

  it('refuses to run a tool with arguments the schema rejects, and reports it as a tool error', async () => {
    const execute = vi.fn();
    const tools = toSdkTools([weatherTool(execute)], CONTEXT);
    const result: unknown = await tools['weather']?.execute?.({ city: 42 }, NO_OPTIONS);
    expect(result).toEqual({ ok: false, error: 'Invalid arguments: city' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('reports a rejected root as well, where the issue has no path', async () => {
    const execute = vi.fn();
    const tools = toSdkTools([weatherTool(execute)], CONTEXT);
    const result: unknown = await tools['weather']?.execute?.(42, NO_OPTIONS);
    expect(result).toEqual({ ok: false, error: 'Invalid arguments: input' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('passes a failed tool result through unchanged', async () => {
    const execute = vi.fn().mockResolvedValue({ ok: false, error: 'Service indisponible.' });
    const tools = toSdkTools([weatherTool(execute)], CONTEXT);
    const result: unknown = await tools['weather']?.execute?.({ city: 'Lyon' }, NO_OPTIONS);
    expect(result).toEqual({ ok: false, error: 'Service indisponible.' });
  });
});
