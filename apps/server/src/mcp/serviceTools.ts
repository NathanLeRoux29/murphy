/**
 * The mark of the names of the tools of a service (MCP), `<prefix>__<name>`, between its prefix
 * and its name: no tool of Murphy holds it (the registry refuses it), so that none ever meets one
 * of a service.
 */
export const SERVICE_TOOL_MARK = '__';

/** Whether the name is that of a tool of a service (`<prefix>__<name>`). */
export function isServiceTool(name: string): boolean {
  return name.includes(SERVICE_TOOL_MARK);
}

/**
 * The confirmation of a failed card of a tool of a service: never tried again (it may have done
 * part of the work, and has no mark of idempotency), 409.
 */
export const NOT_RETRIED =
  'Un outil externe n’est pas relancé : demande à Murphy une nouvelle carte.';
