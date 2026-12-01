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
 * One tool answers both « quel jour » and « quelle heure »: the instant, read in the server's
 * time zone. No network, no argument.
 */
export function createDateTimeTool(options: DateTimeOptions = {}): ToolDefinition {
  const now = options.now ?? (() => new Date());
  const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const format = new Intl.DateTimeFormat('fr-FR', {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone,
  });
  return {
    name: 'datetime',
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
