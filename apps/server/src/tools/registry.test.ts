import { getEventListeners } from 'node:events';
import { asSchema, zodSchema } from 'ai';
import { object, string } from 'zod';
import { describe, expect, it, vi } from 'vitest';

import { toolContext } from '../../test/toolContext.js';
import { createToolRegistry, toSdkTools, type ToolDefinition } from './registry.js';

const CITY = object({ city: string().min(1).max(100) });

function weatherTool(execute: ToolDefinition['execute']): ToolDefinition {
  return {
    name: 'weather',
    description: 'Get the current weather of a city.',
    parameters: CITY,
    kind: 'read',
    labels: [
      (args) => {
        const { city } = args as { city: string };
        return {
          running: `regarde la météo à ${city}`,
          done: `a regardé la météo à ${city}`,
          failed: `n'a pas pu regarder la météo à ${city}`,
        };
      },
    ],
    execute,
  };
}

const SIGNAL = new AbortController().signal;
/** The SDK's execute options (tool call id, messages…), unused by the definitions themselves. */
const NO_OPTIONS = {} as never;
const CONTEXT = toolContext({ signal: SIGNAL });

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

  it('refuses a tool without any wording for its bubbles', () => {
    const mute = { ...weatherTool(vi.fn()), labels: [] };
    expect(() => createToolRegistry([mute])).toThrow('wording');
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

  it('converts each definition to an SDK tool with its name, description and JSON schema', async () => {
    const weather = weatherTool(vi.fn());
    const tools = toSdkTools([weather], CONTEXT);
    expect(Object.keys(tools)).toEqual(['weather']);
    expect(tools['weather']?.description).toBe(weather.description);
    // The model gets the SDK's conversion of the zod schema, but the SDK does not validate with
    // it: the wrapper validates what the model sent, once.
    const schema = asSchema(tools['weather']?.inputSchema);
    expect(await schema.jsonSchema).toEqual(await zodSchema(weather.parameters).jsonSchema);
    expect(schema.validate).toBeUndefined();
  });

  it('runs the definition through the parsed arguments', async () => {
    const execute = vi.fn().mockResolvedValue({ ok: true, value: { summary: 'Soleil' } });
    const tools = toSdkTools([weatherTool(execute)], CONTEXT);
    const result: unknown = await tools['weather']?.execute?.({ city: 'Villebidon' }, NO_OPTIONS);
    expect(result).toEqual({ ok: true, value: { summary: 'Soleil' } });
    expect(execute).toHaveBeenCalledWith({ city: 'Villebidon' }, CONTEXT);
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
    const result: unknown = await tools['weather']?.execute?.({ city: 'Villebidon' }, NO_OPTIONS);
    expect(result).toEqual({ ok: false, error: 'Service indisponible.' });
  });

  it('passes the outage of a service through unchanged, for the bubble', async () => {
    const outage = { ok: false, error: 'Weather service unavailable.', outage: true };
    const tools = toSdkTools([weatherTool(vi.fn().mockResolvedValue(outage))], CONTEXT);
    const result: unknown = await tools['weather']?.execute?.({ city: 'Villebidon' }, NO_OPTIONS);
    expect(result).toEqual(outage);
  });

  describe('what the model gets of a result', () => {
    async function forModel(output: unknown): Promise<unknown> {
      const tools = toSdkTools([weatherTool(vi.fn())], CONTEXT);
      const convert = tools['weather']?.toModelOutput;
      if (convert === undefined) throw new Error('No conversion for the model.');
      return convert({ toolCallId: 'call_a', input: { city: 'Villebidon' }, output });
    }

    it('is the result as is, in JSON', async () => {
      await expect(forModel({ ok: true, value: { summary: 'Soleil' } })).resolves.toEqual({
        type: 'json',
        value: { ok: true, value: { summary: 'Soleil' } },
      });
      await expect(forModel({ ok: false, error: 'City not found.' })).resolves.toEqual({
        type: 'json',
        value: { ok: false, error: 'City not found.' },
      });
    });

    it('never shows the outage flag, which is for the bubble only', async () => {
      await expect(
        forModel({ ok: false, error: 'Weather service unavailable.', outage: true }),
      ).resolves.toEqual({
        type: 'json',
        value: { ok: false, error: 'Weather service unavailable.' },
      });
    });
  });

  it('never runs a write tool, which waits for the confirmation, and reports it to the model', async () => {
    const execute = vi.fn().mockResolvedValue({ ok: true, value: 'done' });
    const wipe = {
      ...weatherTool(execute),
      kind: 'write' as const,
      proposal: () => ({ title: 'Effacer', detail: 'Tout effacer' }),
    };
    const tools = toSdkTools([wipe], CONTEXT);
    const result: unknown = await tools['weather']?.execute?.({ city: 'Villebidon' }, NO_OPTIONS);
    expect(result).toEqual({ ok: false, error: 'Confirmation required' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('reports a tool that throws as a failure, without its message, and a breakdown for the bubble', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('secret du propriétaire'));
    const tools = toSdkTools([weatherTool(execute)], CONTEXT);
    const result: unknown = await tools['weather']?.execute?.({ city: 'Villebidon' }, NO_OPTIONS);
    expect(result).toEqual({ ok: false, error: 'Tool failed', outage: true });
  });

  it('does not run a tool once the reply is aborted', async () => {
    const execute = vi.fn();
    const tools = toSdkTools([weatherTool(execute)], toolContext({ signal: AbortSignal.abort() }));
    const result: unknown = await tools['weather']?.execute?.({ city: 'Villebidon' }, NO_OPTIONS);
    expect(result).toEqual({ ok: false, error: 'Interrupted' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('stops waiting for a tool that ignores the abort of the reply', async () => {
    const controller = new AbortController();
    const execute = vi.fn(() => new Promise<never>(() => undefined));
    const tools = toSdkTools([weatherTool(execute)], toolContext({ signal: controller.signal }));
    const pending: unknown = tools['weather']?.execute?.({ city: 'Villebidon' }, NO_OPTIONS);
    await vi.waitFor(() => {
      expect(execute).toHaveBeenCalled();
    });
    controller.abort();
    await expect(pending).resolves.toEqual({ ok: false, error: 'Interrupted' });
  });

  it('reports a schema that throws while validating as a failure, without its message', async () => {
    const execute = vi.fn();
    const fragile = {
      ...weatherTool(execute),
      parameters: object({ city: string() }).refine(() => {
        throw new Error('secret du propriétaire');
      }),
    };
    const tools = toSdkTools([fragile], CONTEXT);
    const result: unknown = await tools['weather']?.execute?.({ city: 'Villebidon' }, NO_OPTIONS);
    expect(result).toEqual({ ok: false, error: 'Tool failed', outage: true });
    expect(execute).not.toHaveBeenCalled();
  });

  it('leaves no listener on the signal of the reply once the tool is done', async () => {
    const controller = new AbortController();
    const execute = vi.fn().mockResolvedValue({ ok: true, value: 'Soleil' });
    const tools = toSdkTools([weatherTool(execute)], toolContext({ signal: controller.signal }));
    await tools['weather']?.execute?.({ city: 'Villebidon' }, NO_OPTIONS);
    expect(getEventListeners(controller.signal, 'abort')).toEqual([]);
  });
});
