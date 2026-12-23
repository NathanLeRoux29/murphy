import type { McpServer, McpTool } from '@murphy/shared';

export const SERVER_ID = '00000000-0000-4000-8000-000000000001';
export const OTHER_ID = '00000000-0000-4000-8000-000000000002';
export const THIRD_ID = '00000000-0000-4000-8000-000000000003';

/** « Notes de test », en ligne, connecté, avec une clé : 2 outils allumés sur 3. */
export const NOTES: McpServer = {
  id: SERVER_ID,
  name: 'Notes de test',
  kind: 'remote',
  state: 'connected',
  stateSince: '2026-12-23T09:12:00.000Z',
  address: 'notes.exemple.test/mcp',
  hasKey: true,
  env: [],
  toolsActive: 2,
  toolsTotal: 3,
  toReview: 0,
};

/** « Dictionnaire de test », local, connecté, avec deux variables. */
export const DICO: McpServer = {
  id: OTHER_ID,
  name: 'Dictionnaire de test',
  kind: 'local',
  state: 'connected',
  stateSince: '2026-12-23T09:12:00.000Z',
  command: 'uvx exemple-mcp-dico',
  hasKey: false,
  env: ['DICO_LANGUE', 'DICO_CLE'],
  toolsActive: 1,
  toolsTotal: 1,
  toReview: 0,
};

/** « Tâches de test », en ligne, injoignable. */
export const TASKS: McpServer = {
  id: THIRD_ID,
  name: 'Tâches de test',
  kind: 'remote',
  state: 'unreachable',
  stateSince: '2026-12-23T09:12:00.000Z',
  address: 'taches.exemple.test/mcp',
  hasKey: false,
  env: [],
  toolsActive: 3,
  toolsTotal: 4,
  toReview: 0,
};

export const SEARCH: McpTool = {
  name: 'notes_search',
  description: 'Cherche dans les notes par mots-clés et renvoie titres et extraits.',
  readOnly: true,
  enabled: true,
  confirm: true,
  confirmRestored: false,
  review: null,
  changes: [],
  present: true,
};

export const CREATE: McpTool = {
  name: 'note_create',
  description: 'Crée une note avec un titre, un texte et des étiquettes.',
  readOnly: false,
  enabled: true,
  confirm: true,
  confirmRestored: false,
  review: null,
  changes: [],
  present: true,
};

export const DELETE: McpTool = {
  name: 'note_delete',
  description: 'Supprime une note à partir de son identifiant.',
  readOnly: false,
  enabled: false,
  confirm: true,
  confirmRestored: false,
  review: null,
  changes: [],
  present: true,
};

export function serversList(servers: McpServer[], localAvailable = false) {
  return { servers, localAvailable, activeTools: 3, maxActiveTools: 20 };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/** An error envelope of the server, with its `reason` when given. */
export function refusal(status: number, code: string, message: string, reason?: string): Response {
  return json({ error: { code, message, ...(reason === undefined ? {} : { reason }) } }, status);
}

/** A request the fake server received: its method, its path, its JSON body. */
export interface McpCall {
  method: string;
  path: string;
  body: unknown;
}

/**
 * The fake server of the MCP screens: `route` answers a request, or `undefined` for a route it
 * does not serve (those the app reads as it starts), which is then unreachable. Every request is
 * kept, in order.
 */
export function serveMcp(
  fetchMock: jest.MockedFunction<typeof fetch>,
  route: (call: McpCall) => Response | Promise<Response> | undefined,
): McpCall[] {
  const calls: McpCall[] = [];
  fetchMock.mockImplementation((input, init) => {
    const url = new URL(input as string);
    const call = {
      method: init?.method ?? 'GET',
      path: url.pathname,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    };
    if (!call.path.startsWith('/mcp/')) {
      return Promise.reject(new TypeError('Network request failed'));
    }
    calls.push(call);
    const answer = route(call);
    return answer === undefined
      ? Promise.reject(new TypeError('Network request failed'))
      : Promise.resolve(answer);
  });
  return calls;
}
