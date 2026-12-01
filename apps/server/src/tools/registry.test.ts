import { getEventListeners } from 'node:events';
import { asSchema, zodSchema } from 'ai';
import { object, string } from 'zod';
import { describe, expect, it, vi } from 'vitest';

import type { Db } from '../db/client.js';
import {
  createToolRegistry,
  toSdkTools,
  type ToolDefinition,
  type ToolHooks,
  type ValidCall,
} from './registry.js';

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

  it('reports a tool that throws as a failure, without its message', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('secret du propriétaire'));
    const tools = toSdkTools([weatherTool(execute)], CONTEXT);
    const result: unknown = await tools['weather']?.execute?.({ city: 'Villebidon' }, NO_OPTIONS);
    expect(result).toEqual({ ok: false, error: 'Tool failed' });
  });

  it('does not run a tool once the reply is aborted', async () => {
    const execute = vi.fn();
    const tools = toSdkTools([weatherTool(execute)], { db: DB, signal: AbortSignal.abort() });
    const result: unknown = await tools['weather']?.execute?.({ city: 'Villebidon' }, NO_OPTIONS);
    expect(result).toEqual({ ok: false, error: 'Interrupted' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('stops waiting for a tool that ignores the abort of the reply', async () => {
    const controller = new AbortController();
    const execute = vi.fn(() => new Promise<never>(() => undefined));
    const tools = toSdkTools([weatherTool(execute)], { db: DB, signal: controller.signal });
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
    expect(result).toEqual({ ok: false, error: 'Tool failed' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('leaves no listener on the signal of the reply once the tool is done', async () => {
    const controller = new AbortController();
    const execute = vi.fn().mockResolvedValue({ ok: true, value: 'Soleil' });
    const tools = toSdkTools([weatherTool(execute)], { db: DB, signal: controller.signal });
    await tools['weather']?.execute?.({ city: 'Villebidon' }, NO_OPTIONS);
    expect(getEventListeners(controller.signal, 'abort')).toEqual([]);
  });
});

describe('toSdkTools with hooks', () => {
  /** What the SDK gives `execute`: the model's id of the call, among others. */
  const CALL_OPTIONS = { toolCallId: 'call_a' } as never;
  const SUNNY = { ok: true, value: { summary: 'Soleil' } } as const;

  /** The hooks, recording each step in `steps` as it happens. */
  function recordingHooks(approved?: Promise<boolean>) {
    const steps: string[] = [];
    const hooks: ToolHooks = {
      started: vi.fn((call: ValidCall) => {
        steps.push(`started ${call.modelCallId}`);
      }),
      ended: vi.fn((call: ValidCall, result: unknown) => {
        steps.push(`ended ${call.modelCallId} ${JSON.stringify(result)}`);
      }),
      ...(approved === undefined
        ? {}
        : {
            confirm: vi.fn((call: ValidCall) => {
              steps.push(`confirm ${call.modelCallId}`);
              return approved;
            }),
          }),
    };
    return { steps, hooks };
  }

  /** A write tool of the tests: it notes a city, once the owner agreed. */
  function noteTool(execute: ToolDefinition['execute']): ToolDefinition {
    return {
      ...weatherTool(execute),
      name: 'note',
      kind: 'write',
      proposal: (args) => ({ title: 'Noter', detail: (args as { city: string }).city }),
    };
  }

  it('tells the hooks when a read tool starts and ends, with the parsed arguments and the result', async () => {
    const { steps, hooks } = recordingHooks();
    const execute = vi.fn(() => {
      steps.push('execute');
      return Promise.resolve(SUNNY);
    });
    const tools = toSdkTools([weatherTool(execute)], CONTEXT, hooks);

    const result: unknown = await tools['weather']?.execute?.({ city: 'Villebidon' }, CALL_OPTIONS);

    expect(result).toEqual(SUNNY);
    expect(steps).toEqual(['started call_a', 'execute', `ended call_a ${JSON.stringify(SUNNY)}`]);
    expect(hooks.started).toHaveBeenCalledWith(
      expect.objectContaining({ modelCallId: 'call_a', args: { city: 'Villebidon' } }),
    );
  });

  it('tells the hooks nothing of a call the schema rejects', async () => {
    const { steps, hooks } = recordingHooks(Promise.resolve(true));
    const tools = toSdkTools([weatherTool(vi.fn()), noteTool(vi.fn())], CONTEXT, hooks);

    await tools['weather']?.execute?.({ city: 42 }, CALL_OPTIONS);
    await tools['note']?.execute?.({ city: 42 }, CALL_OPTIONS);

    expect(steps).toEqual([]);
  });

  it('never asks to confirm a read tool', async () => {
    const { steps, hooks } = recordingHooks(Promise.resolve(false));
    const tools = toSdkTools([weatherTool(vi.fn().mockResolvedValue(SUNNY))], CONTEXT, hooks);

    expect(await tools['weather']?.execute?.({ city: 'Villebidon' }, CALL_OPTIONS)).toEqual(SUNNY);
    expect(steps[0]).toBe('started call_a');
  });

  it('runs a write tool once the owner approved it, and only then', async () => {
    const { steps, hooks } = recordingHooks(Promise.resolve(true));
    const execute = vi.fn(() => {
      steps.push('execute');
      return Promise.resolve({ ok: true as const, value: 'noté' });
    });
    const tools = toSdkTools([noteTool(execute)], CONTEXT, hooks);

    const result: unknown = await tools['note']?.execute?.({ city: 'Villebidon' }, CALL_OPTIONS);

    expect(result).toEqual({ ok: true, value: 'noté' });
    expect(steps).toEqual([
      'confirm call_a',
      'started call_a',
      'execute',
      'ended call_a {"ok":true,"value":"noté"}',
    ]);
    expect(execute).toHaveBeenCalledOnce();
    expect(hooks.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ modelCallId: 'call_a', args: { city: 'Villebidon' } }),
    );
  });

  it('never runs a write tool the owner refused, and tells the model', async () => {
    const { steps, hooks } = recordingHooks(Promise.resolve(false));
    const execute = vi.fn();
    const tools = toSdkTools([noteTool(execute)], CONTEXT, hooks);

    const result: unknown = await tools['note']?.execute?.({ city: 'Villebidon' }, CALL_OPTIONS);

    expect(result).toEqual({ ok: false, error: 'Refused by the user' });
    expect(execute).not.toHaveBeenCalled();
    expect(steps).toEqual(['confirm call_a']);
  });

  it('never runs a write tool when the reply is aborted while the owner decides, even if the decision never comes', async () => {
    const controller = new AbortController();
    const { steps, hooks } = recordingHooks(new Promise<never>(() => undefined));
    const execute = vi.fn();
    const tools = toSdkTools([noteTool(execute)], { db: DB, signal: controller.signal }, hooks);

    const pending: unknown = tools['note']?.execute?.({ city: 'Villebidon' }, CALL_OPTIONS);
    await vi.waitFor(() => {
      expect(hooks.confirm).toHaveBeenCalled();
    });
    controller.abort();

    await expect(pending).resolves.toEqual({ ok: false, error: 'Interrupted' });
    expect(execute).not.toHaveBeenCalled();
    expect(steps).toEqual(['confirm call_a']);
    expect(getEventListeners(controller.signal, 'abort')).toEqual([]);
  });

  it('never runs a write tool approved after the abort of the reply', async () => {
    const controller = new AbortController();
    const hooks: ToolHooks = {
      confirm: vi.fn(() => {
        controller.abort();
        return Promise.resolve(true);
      }),
    };
    const execute = vi.fn();
    const tools = toSdkTools([noteTool(execute)], { db: DB, signal: controller.signal }, hooks);

    const result: unknown = await tools['note']?.execute?.({ city: 'Villebidon' }, CALL_OPTIONS);

    expect(result).toEqual({ ok: false, error: 'Interrupted' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('does not tell the hooks a tool ended once the reply is aborted', async () => {
    const controller = new AbortController();
    const { steps, hooks } = recordingHooks();
    const execute = vi.fn(() => {
      controller.abort();
      return Promise.resolve(SUNNY);
    });
    const tools = toSdkTools([weatherTool(execute)], { db: DB, signal: controller.signal }, hooks);

    await tools['weather']?.execute?.({ city: 'Villebidon' }, CALL_OPTIONS);

    expect(steps).toEqual(['started call_a']);
  });

  it('tells the hooks a tool that throws ended, as a failure without its message', async () => {
    const { steps, hooks } = recordingHooks();
    const execute = vi.fn().mockRejectedValue(new Error('secret du propriétaire'));
    const tools = toSdkTools([weatherTool(execute)], CONTEXT, hooks);

    const result: unknown = await tools['weather']?.execute?.({ city: 'Villebidon' }, CALL_OPTIONS);

    expect(result).toEqual({ ok: false, error: 'Tool failed' });
    expect(steps).toEqual(['started call_a', 'ended call_a {"ok":false,"error":"Tool failed"}']);
  });

  it('runs nothing when a hook throws, and reports a failure without its message', async () => {
    const execute = vi.fn();
    const tools = toSdkTools([weatherTool(execute), noteTool(execute)], CONTEXT, {
      started: () => {
        throw new Error('secret du propriétaire');
      },
      confirm: () => Promise.reject(new Error('secret du propriétaire')),
    });

    for (const name of ['weather', 'note']) {
      const result: unknown = await tools[name]?.execute?.({ city: 'Villebidon' }, CALL_OPTIONS);
      expect(result).toEqual({ ok: false, error: 'Tool failed' });
    }
    expect(execute).not.toHaveBeenCalled();
  });
});
