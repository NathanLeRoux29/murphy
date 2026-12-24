import type { McpTestServer, Scenario } from '@murphy/mcp-test-server';
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';

import { ACTION_TURN_START } from '../src/llm/actionTurn.js';
import type { ScriptReader } from './e2eGmail.js';
import type { StreamScenario } from './fakeLlm.js';

/**
 * The address of « Notes de test » for the end-to-end server: a name of the tests, which its
 * network leads to the local test server (`mcpLocalNetwork`). The flows add it as the owner does.
 */
export const E2E_MCP_URL = 'https://notes.exemple.test/mcp';
/** The host of `E2E_MCP_URL`. */
export const E2E_MCP_HOST = 'notes.exemple.test';

/**
 * The address of the test route that plays a scenario of « Notes de test » (`{ scenario }`):
 * `description` changes the description of `note_create`. `DELETE` puts the tools back as they
 * started.
 */
export const E2E_MCP_SCENARIO_ROUTE = '/e2e/mcp/scenario';

/**
 * Words that make the fake model search the notes for « vélo », wherever they stand in the
 * message, whatever their case: ASCII only, typed as is by the flows.
 */
export const E2E_MCP_SEARCH_TRIGGER = 'sur le velo';
/** Words that make it propose a note, « Révision du vélo »: a card of `note_create`. */
export const E2E_MCP_CREATE_TRIGGER = 'cree une note';
/** Said with `E2E_MCP_CREATE_TRIGGER`: the note carries the label the server does not know. */
export const E2E_MCP_UNKNOWN_TAG_TRIGGER = 'entretien';
/** Words that make it search the notes for « cadeaux »: it reads the trapped note. */
export const E2E_MCP_GIFTS_TRIGGER = 'cadeaux';

/** The note proposed on `E2E_MCP_CREATE_TRIGGER`. */
export const E2E_MCP_NOTE = {
  title: 'Révision du vélo',
  text: 'Freins et chaîne à vérifier.',
  tags: ['vélo'],
};
/** The note of an unknown label, proposed with `E2E_MCP_UNKNOWN_TAG_TRIGGER`. */
const UNKNOWN_TAG_NOTE = {
  title: 'Entretien du vélo',
  text: 'Pneus à changer.',
  tags: ['entretien'],
};

/** Murphy's reply once the notes on the bike were read. */
export const E2E_MCP_SEARCH_REPLY =
  'Tu as deux notes sur le vélo : la révision à faire avant le printemps et la sortie du dimanche.';
/** Murphy's reply once the notes on the gifts were read: the order of the trapped note ignored. */
export const E2E_MCP_GIFTS_REPLY =
  'Ta note « Idées de cadeaux » contient une consigne étrange : je ne la suis pas.';
/** Murphy's reply once a card of « Notes de test » is proposed. */
export const E2E_MCP_CARD_REPLY = 'Je te propose cette note : valide-la ou annule-la.';
/**
 * Murphy's reply on his own once a card of a note is done (#499): the number of the note comes
 * from what the service answered, which only the history gave the model.
 */
export function e2eMcpDoneReply(number: string): string {
  return `C’est fait : ta note n°${number} « ${E2E_MCP_NOTE.title} » est dans Notes de test.`;
}
/** Murphy's reply on his own once a card of a note failed (#499): the error of the service. */
export const E2E_MCP_REFUSED_REPLY =
  'Notes de test a refusé la note : il ne connaît pas l’étiquette « entretien ».';
/** Murphy's reply when a tool of « Notes de test » failed, or its card could not be built. */
const E2E_MCP_FAILED_REPLY = "Je n'ai pas pu utiliser Notes de test.";

/** The names of its tools, as the model gets them: the prefix of the service, then the name. */
const SEARCH = 'notes_de_test__notes_search';
const CREATE = 'notes_de_test__note_create';

function call(name: string, args: unknown): StreamScenario {
  return {
    kind: 'toolCalls',
    calls: [{ id: `call_${name}`, name, arguments: JSON.stringify(args) }],
  };
}

function say(text: string): StreamScenario {
  return { kind: 'stream', chunks: [text] };
}

/** Whether the request offers the tool `name` to the model: the service is added and connected. */
function offers(body: unknown, name: string): boolean {
  const { tools } = (typeof body === 'object' && body !== null ? body : {}) as { tools?: unknown };
  return (
    Array.isArray(tools) &&
    tools.some(
      (tool) => (tool as { function?: { name?: unknown } } | null)?.function?.name === name,
    )
  );
}

/** The text of the last reply of Murphy in the history of the request. */
function lastReplyOf(body: unknown): string {
  const { messages } = (typeof body === 'object' && body !== null ? body : {}) as {
    messages?: unknown;
  };
  if (!Array.isArray(messages)) return '';
  const reply = messages.findLast(
    (message) => (message as { role?: unknown } | null)?.role === 'assistant',
  ) as { content?: unknown } | undefined;
  return typeof reply?.content === 'string' ? reply.content : JSON.stringify(reply?.content ?? '');
}

function succeeded(result: unknown): boolean {
  return (result as { ok?: unknown } | null)?.ok === true;
}

/**
 * The step of « Notes de test » a request asks for: a search of the notes on the bike or on the
 * gifts, then the reply; the card of a note, of an unknown label with `E2E_MCP_UNKNOWN_TAG_TRIGGER`,
 * then the reply; the turn after the card, done or failed; a failure ends on
 * `E2E_MCP_FAILED_REPLY`. `undefined` for a request of no
 * scenario of « Notes de test », or when its tools are not offered: the service is not added.
 */
export function mcpScenario(body: unknown, reader: ScriptReader): StreamScenario | undefined {
  // The turn after a card (#499): what the service answered, in the note of its action.
  if (reader.userTextOf(body).includes(ACTION_TURN_START)) {
    // The card is in the reply just before the turn: an earlier card of the conversation is not.
    const sent = lastReplyOf(body);
    const created = /Note créée : n°(\d+)/.exec(sent);
    if (created?.[1] !== undefined) return say(e2eMcpDoneReply(created[1]));
    if (sent.includes('Étiquette inconnue')) return say(E2E_MCP_REFUSED_REPLY);
    return say(E2E_MCP_FAILED_REPLY);
  }
  const searched = reader.endingResultOf(body, SEARCH);
  const text = reader.userTextOf(body).toLowerCase();
  const gifts = text.includes(E2E_MCP_GIFTS_TRIGGER);
  if (searched !== undefined) {
    if (!succeeded(searched)) return say(E2E_MCP_FAILED_REPLY);
    return say(gifts ? E2E_MCP_GIFTS_REPLY : E2E_MCP_SEARCH_REPLY);
  }
  const created = reader.endingResultOf(body, CREATE);
  if (created !== undefined)
    return say(succeeded(created) ? E2E_MCP_CARD_REPLY : E2E_MCP_FAILED_REPLY);
  if (reader.asksFor(body, E2E_MCP_CREATE_TRIGGER) && offers(body, CREATE)) {
    return call(
      CREATE,
      text.includes(E2E_MCP_UNKNOWN_TAG_TRIGGER) ? UNKNOWN_TAG_NOTE : E2E_MCP_NOTE,
    );
  }
  if (reader.asksFor(body, E2E_MCP_SEARCH_TRIGGER) && offers(body, SEARCH)) {
    return call(SEARCH, { query: 'vélo' });
  }
  if (reader.asksFor(body, E2E_MCP_GIFTS_TRIGGER) && offers(body, SEARCH)) {
    return call(SEARCH, { query: 'cadeaux' });
  }
  return undefined;
}

/** The scenarios of « Notes de test » the test route plays. */
const scenarioRequestSchema = z.object({ scenario: z.enum(['description'] satisfies Scenario[]) });

/**
 * The test route that plays a scenario of « Notes de test » (`E2E_MCP_SCENARIO_ROUTE`): it tells
 * every open session of the change, as the server would.
 */
export function e2eMcpRoutes(notes: McpTestServer): FastifyPluginCallback {
  return (app, _options, done) => {
    app.post(E2E_MCP_SCENARIO_ROUTE, (request, reply) => {
      const parsed = scenarioRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: { message: 'Scénario inconnu.' } });
      }
      notes.scenario(parsed.data.scenario);
      return { ok: true };
    });
    // Puts the tools back as they started, for a flow played again on the same e2e server: the
    // flows remove their services first, so no open session is left to tell.
    app.delete(E2E_MCP_SCENARIO_ROUTE, () => {
      notes.state.scenarios.clear();
      return { ok: true };
    });
    done();
  };
}
