import type { McpServer, McpServerState, McpTool } from '@murphy/shared';

/** How a text of Réglages › Services is painted: grey, yellow, green. */
export type McpTone = 'muted' | 'warning' | 'success';

/** « 1 outil », « 2 outils », « 0 outil »: French keeps 0 and 1 singular. */
function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count > 1 ? many : one}`;
}

/**
 * What the line « Services » of the Réglages says on its right (maquette MCP, partie 1): the
 * number of servers, « Aucun » in grey, or in yellow what asks for the owner's attention. A tool
 * to review wins (« 1 à revoir »), then a server in error, which never tries again alone, then an
 * unreachable one, which does. Each counts servers.
 */
export function servicesRowState(servers: readonly McpServer[]): { text: string; tone: McpTone } {
  if (servers.length === 0) return { text: 'Aucun', tone: 'muted' };
  const toReview = servers.filter((server) => server.toReview > 0).length;
  if (toReview > 0) return { text: `${String(toReview)} à revoir`, tone: 'warning' };
  const failed = servers.filter((server) => server.state === 'error').length;
  if (failed > 0) return { text: `${String(failed)} en erreur`, tone: 'warning' };
  const unreachable = servers.filter((server) => server.state === 'unreachable').length;
  if (unreachable > 0) {
    return { text: plural(unreachable, 'injoignable', 'injoignables'), tone: 'warning' };
  }
  return { text: plural(servers.length, 'serveur', 'serveurs'), tone: 'muted' };
}

/**
 * The tools of a server in its line: « 2 outils sur 3 » (those Murphy can use, out of those the
 * server offers) while it is connected; the number alone (« 4 outils ») when its tools are set
 * aside; « Aucun outil » when it offers none.
 */
export function toolsCountLabel(
  server: Pick<McpServer, 'state' | 'toolsActive' | 'toolsTotal'>,
): string {
  if (server.toolsTotal === 0) return 'Aucun outil';
  if (server.state !== 'connected') return plural(server.toolsTotal, 'outil', 'outils');
  return `${plural(server.toolsActive, 'outil', 'outils')} sur ${String(server.toolsTotal)}`;
}

const STATE_LABELS: Readonly<Record<McpServerState, string>> = Object.freeze({
  connected: 'Connecté',
  unreachable: 'Injoignable',
  error: 'Erreur',
});

/** « Connecté », « Injoignable » or « Erreur ». */
export function serverStateLabel(state: McpServerState): string {
  return STATE_LABELS[state];
}

/**
 * Why a local server is in error after stopping as it started (maquette MCP, partie 6): « Le
 * serveur s’est arrêté au démarrage (code 1). », with its exit code when it exited by itself.
 */
export function crashedText(exitCode?: number): string {
  return exitCode === undefined
    ? 'Le serveur s’est arrêté au démarrage.'
    : `Le serveur s’est arrêté au démarrage (code ${String(exitCode)}).`;
}

/** Since when a server is in its state: « depuis 10 h 12 » the same day, else « depuis le 20 déc. ». */
export function sinceLabel(stateSince: string, now: number): string {
  const since = new Date(stateSince);
  const today = new Date(now);
  const sameDay =
    since.getFullYear() === today.getFullYear() &&
    since.getMonth() === today.getMonth() &&
    since.getDate() === today.getDate();
  if (!sameDay) {
    const day = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' }).format(since);
    return `depuis le ${day}`;
  }
  const hour = String(since.getHours());
  const minutes = since.getMinutes();
  return minutes === 0
    ? `depuis ${hour} h`
    : `depuis ${hour} h ${String(minutes).padStart(2, '0')}`;
}

/**
 * The small text under « Demander une validation » (maquette MCP, parties 3 and 6): the green
 * suggestion for a tool announced read-only, the yellow warning for a tool that may write and runs
 * without validation, « Remise par sécurité » when a change put the validation back. Nothing for
 * a tool switched off.
 */
export function toolHint(
  tool: Pick<McpTool, 'readOnly' | 'enabled' | 'confirm' | 'confirmRestored'>,
): { text: string; tone: McpTone } | null {
  if (!tool.enabled) return null;
  if (tool.confirm) {
    if (tool.confirmRestored) {
      return { text: 'Remise par sécurité : elle était coupée.', tone: 'warning' };
    }
    return tool.readOnly
      ? {
          text: 'Le serveur annonce cet outil en lecture seule : tu peux couper la validation.',
          tone: 'success',
        }
      : null;
  }
  return tool.readOnly
    ? { text: 'Murphy l’utilise sans te demander.', tone: 'muted' }
    : {
        text: 'Murphy l’utilise sans te demander. Le serveur ne l’annonce pas en lecture seule : il peut changer des choses.',
        tone: 'warning',
      };
}

/** What separates the service from the tool in the name the server gives a tool of a service. */
const SERVICE_TOOL_MARK = '__';

/**
 * Whether a tool is a tool of a service (MCP), by the name the server gives it
 * (`notes_de_test__note_create`): its card is never retried, its step has the wrench.
 */
export function isServiceTool(tool: string): boolean {
  return tool.includes(SERVICE_TOOL_MARK);
}
