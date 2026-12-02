import { object } from 'zod';

import type { ToolDefinition } from './registry.js';

interface DateTimeOptions {
  /** The clock; the system's by default. */
  now?: () => Date;
  /** An IANA time zone; the server's by default. */
  timeZone?: string;
}

const LABEL = "la date et l'heure";

/**
 * The process's time zone, when Intl accepts it; UTC otherwise. An empty `TZ` resolves to
 * `Etc/Unknown`, which Intl then refuses, and an unknown one to no zone at all: neither must keep
 * the server from starting, nor reach the model.
 */
function serverTimeZone(): string {
  const resolved: unknown = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (typeof resolved !== 'string') return 'UTC';
  try {
    new Intl.DateTimeFormat('fr-FR', { timeZone: resolved });
    return resolved;
  } catch {
    return 'UTC';
  }
}

/** The tool's name, as the model calls it: the web search rules point to it for today's date. */
export const DATETIME_TOOL_NAME = 'datetime';

/**
 * One tool answers both « quel jour » and « quelle heure »: the instant, read in the server's
 * time zone. No network, no argument.
 */
export function createDateTimeTool(options: DateTimeOptions = {}): ToolDefinition {
  const now = options.now ?? (() => new Date());
  const timeZone = options.timeZone ?? serverTimeZone();
  const format = new Intl.DateTimeFormat('fr-FR', {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone,
  });
  return {
    name: DATETIME_TOOL_NAME,
    description:
      "Get the current date and time, in the server's time zone (see `timeZone`). Use it for " +
      'any question about today, the day of the week or the time.',
    parameters: object({}),
    kind: 'read',
    label: () => `regarde ${LABEL}`,
    resultLabel: () => `a regardé ${LABEL}`,
    execute: () => {
      const instant = now();
      return Promise.resolve({
        ok: true,
        value: { iso: instant.toISOString(), local: format.format(instant), timeZone },
      });
    },
  };
}
