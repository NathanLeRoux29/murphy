import { object, string } from 'zod';
import { describe, expect, it, vi } from 'vitest';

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

const DB = {} as Parameters<ToolDefinition['execute']>[1]['db'];
const SIGNAL = new AbortController().signal;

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
});

describe('toSdkTools', () => {
  it('converts each definition to an SDK tool with its name and description', () => {
    const weather = weatherTool(vi.fn());
    const tools = toSdkTools([weather], { db: DB, signal: SIGNAL });
    expect(Object.keys(tools)).toEqual(['weather']);
    expect(tools['weather']?.description).toBe(weather.description);
    // The schema is passed as is: the SDK converts it for the model.
    expect(tools['weather']?.inputSchema).toBe(weather.parameters);
  });

  it('runs the definition through the parsed arguments', async () => {
    const execute = vi.fn().mockResolvedValue({ ok: true, value: { summary: 'Soleil' } });
    const tools = toSdkTools([weatherTool(execute)], { db: DB, signal: SIGNAL });
    const result: unknown = await tools['weather']?.execute?.({ city: 'Lyon' }, {} as never);
    expect(result).toEqual({ ok: true, value: { summary: 'Soleil' } });
    expect(execute).toHaveBeenCalledWith({ city: 'Lyon' }, { db: DB, signal: SIGNAL });
  });

  it('refuses to run a tool with arguments the schema rejects, and reports it as a tool error', async () => {
    const execute = vi.fn();
    const tools = toSdkTools([weatherTool(execute)], { db: DB, signal: SIGNAL });
    const result: unknown = await tools['weather']?.execute?.({ city: 42 }, {} as never);
    expect(result).toEqual({ ok: false, error: 'Invalid arguments: city' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('passes a failed tool result through unchanged', async () => {
    const execute = vi.fn().mockResolvedValue({ ok: false, error: 'Service indisponible.' });
    const tools = toSdkTools([weatherTool(execute)], { db: DB, signal: SIGNAL });
    const result: unknown = await tools['weather']?.execute?.({ city: 'Lyon' }, {} as never);
    expect(result).toEqual({ ok: false, error: 'Service indisponible.' });
  });
});
