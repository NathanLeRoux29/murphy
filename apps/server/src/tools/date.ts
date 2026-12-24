import { object } from 'zod';

import type { ToolDefinition, ToolLabels, ToolWording } from './registry.js';

interface DateTimeOptions {
  /** The clock; the system's by default. */
  now?: () => Date;
  /** An IANA time zone; the server's by default. */
  timeZone?: string;
}

/** The wordings of the bubble: the tool has no argument, nothing to put in them. */
const WORDINGS: readonly ToolWording[] = (
  [
    {
      running: "jette un œil à l'horloge",
      done: "a jeté un œil à l'horloge",
      failed: "n'a pas pu jeter un œil à l'horloge",
    },
    {
      running: 'consulte sa montre',
      done: 'a consulté sa montre',
      failed: "n'a pas pu consulter sa montre",
    },
    {
      running: 'feuillette le calendrier',
      done: 'a feuilleté le calendrier',
      failed: "n'a pas pu feuilleter le calendrier",
    },
    {
      running: "demande l'heure au clocher du village",
      done: "a demandé l'heure au clocher du village",
      failed: "n'a pas pu demander l'heure au clocher du village",
    },
  ] satisfies ToolLabels[]
).map((labels) => () => labels);

/**
 * The process's time zone, when Intl accepts it; UTC otherwise. An empty `TZ` resolves to
 * `Etc/Unknown`, which Intl then refuses, and an unknown one to no zone at all: neither must keep
 * the server from starting, nor reach the model.
 */
export function serverTimeZone(): string {
  const resolved: unknown = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (typeof resolved !== 'string') return 'UTC';
  try {
    new Intl.DateTimeFormat('fr-FR', { timeZone: resolved });
    return resolved;
  } catch {
    return 'UTC';
  }
}

/**
 * The day (`2026-11-12`) and the time (`10:30`) of an instant in `timeZone`: what the model gets
 * of the dates of the earlier conversations, in the server's time zone like the date and time
 * tool.
 */
export function localDateTime(instant: Date, timeZone: string): { day: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((candidate) => candidate.type === type)?.value ?? '';
  return {
    day: `${part('year')}-${part('month')}-${part('day')}`,
    time: `${part('hour')}:${part('minute')}`,
  };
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
  const weekday = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', timeZone });
  return {
    name: DATETIME_TOOL_NAME,
    description:
      "Get the current date and time, in the server's time zone (see `timeZone`). The date of " +
      'the day is in the instructions already: use this tool only to read the exact time ' +
      'again. `day` (YYYY-MM-DD), `time` (HH:mm) and `weekday` are local, in that zone; `iso` ' +
      'is in UTC.',
    parameters: object({}),
    kind: 'read',
    labels: WORDINGS,
    execute: () => {
      const instant = now();
      return Promise.resolve({
        ok: true,
        value: {
          iso: instant.toISOString(),
          local: format.format(instant),
          ...localDateTime(instant, timeZone),
          weekday: weekday.format(instant),
          timeZone,
        },
      });
    },
  };
}
