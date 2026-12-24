import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import {
  actionDecisionRequestSchema,
  actionFailureSchema,
  actionProposalSchema,
  actionRefusalSchema,
  actionResultSchema,
  actionSchema,
  actionStateSchema,
  actionTurnRequestSchema,
  editActionRequestSchema,
  isKnownActionState,
  MAX_ACTION_DETAIL_LENGTH,
  messageActionsSchema,
} from './actions';

const ACTION_ID = '00000000-0000-4000-8000-000000000001';

/** An action Murphy proposed, waiting for the owner. */
const pending = {
  id: ACTION_ID,
  tool: 'report_issue',
  state: 'pending',
  proposal: { title: 'fix(mobile): le clavier masque le champ', detail: 'Ce qui se passe…' },
  args: { kind: 'bug', title: 'fix(mobile): le clavier masque le champ', scope: null },
};

/** The same action once carried out. */
const done = {
  ...pending,
  state: 'done',
  result: { label: 'Issue #182', url: 'https://github.com/exemple/depot/issues/182' },
};

describe('actionSchema', () => {
  it('pins the states of an action', () => {
    expect(actionStateSchema.options).toEqual([
      'pending',
      'running',
      'done',
      'failed',
      'cancelled',
    ]);
  });

  it('accepts an action waiting for the owner, and one carried out with its result', () => {
    expect(actionSchema.parse(pending)).toEqual(pending);
    expect(actionSchema.parse(done)).toEqual(done);
  });

  it('tells the states it knows from those a newer server may send', () => {
    for (const state of actionStateSchema.options) expect(isKnownActionState(state)).toBe(true);
    for (const state of ['merged', 42, undefined]) expect(isKnownActionState(state)).toBe(false);
  });

  it.each([
    ['an id that is not a uuid', { id: '42' }],
    ['a malformed tool name', { tool: 'report issue' }],
    ['an unknown state', { state: 'approved' }],
    ['arguments that are no object', { args: ['bug'] }],
    ['arguments that are not JSON', { args: { when: new Date(0) } }],
    ['a proposal without a detail', { proposal: { title: 'Titre' } }],
  ])('rejects an action with %s', (_name, fields) => {
    expect(() => actionSchema.parse({ ...pending, ...fields })).toThrow(ZodError);
  });
});

describe('actionFailureSchema', () => {
  it('pins the reasons a carried-out action may have failed', () => {
    expect(actionFailureSchema.options).toEqual([
      'outage',
      'disconnected',
      'changed',
      'gone',
      'refused',
    ]);
  });

  it('pins why a service refused an action for good', () => {
    expect(actionRefusalSchema.options).toEqual(['sending_limit', 'address', 'other']);
  });

  it('takes a failed action with its reason', () => {
    const failed = { ...pending, state: 'failed', failure: 'changed' };
    expect(actionSchema.parse(failed)).toEqual(failed);
  });

  it('reads a reason a newer server saved as none, and the action stays readable', () => {
    const failed = { ...pending, state: 'failed', failure: 'postponed' };
    expect(actionSchema.parse(failed)).toEqual({ ...pending, state: 'failed' });
    expect(messageActionsSchema.parse([failed])).toEqual([{ ...pending, state: 'failed' }]);
  });

  it('reads a failed action without any reason as before', () => {
    expect(actionSchema.parse({ ...pending, state: 'failed' })).toEqual({
      ...pending,
      state: 'failed',
    });
  });

  it('takes the flag of an action half done, with the reason of its failure', () => {
    const failed = { ...pending, state: 'failed', failure: 'outage', halfDone: true };
    expect(actionSchema.parse(failed)).toEqual(failed);
    // A server that does not know the flag sends none: the action stays readable.
    expect(actionSchema.parse({ ...pending, state: 'failed' })).toEqual({
      ...pending,
      state: 'failed',
    });
  });

  it('reads a damaged flag as none, and the action stays readable', () => {
    const damaged = { ...pending, state: 'failed', failure: 'outage', halfDone: 'yes' };
    expect(actionSchema.parse(damaged)).toEqual({
      ...pending,
      state: 'failed',
      failure: 'outage',
    });
  });
});

describe('actionProposalSchema', () => {
  it('bounds the title like every text the app displays as is', () => {
    expect(() => actionProposalSchema.parse({ title: ' ', detail: 'a' })).toThrow(ZodError);
    expect(() => actionProposalSchema.parse({ title: 'a'.repeat(201), detail: 'a' })).toThrow(
      ZodError,
    );
  });

  it('takes a long detail on several lines, trimmed, up to its limit', () => {
    const detail = `Ligne 1\n\n${'a'.repeat(MAX_ACTION_DETAIL_LENGTH - 9)}`;
    expect(actionProposalSchema.parse({ title: 'T', detail: ` ${detail} ` }).detail).toBe(detail);
    expect(() => actionProposalSchema.parse({ title: 'T', detail: `${detail}a` })).toThrow(
      ZodError,
    );
    expect(() => actionProposalSchema.parse({ title: 'T', detail: ' \n ' })).toThrow(ZodError);
  });

  it('takes the card of the agenda as a facultative field, and a proposal without it', () => {
    expect(actionProposalSchema.parse({ title: 'T', detail: 'a' })).toEqual({
      title: 'T',
      detail: 'a',
    });
    const withCard = {
      title: 'Nouvel événement : Garagiste',
      detail: 'Créer « Garagiste » le mardi 8 décembre de 14 h 30 à 15 h 30 (agenda Perso).',
      calendar: {
        operation: 'create',
        event: {
          title: 'Garagiste',
          start: '2026-12-08T14:30',
          end: '2026-12-08T15:30',
          allDay: false,
          calendar: { ref: 'cal-1234abcd', name: 'Perso', color: '#7986CB', primary: true },
        },
        timeZone: 'Europe/Paris',
      },
    };
    expect(actionProposalSchema.parse(withCard)).toEqual(withCard);
  });

  it('refuses a card of the agenda that is broken', () => {
    expect(() =>
      actionProposalSchema.parse({
        title: 'T',
        detail: 'a',
        calendar: { operation: 'create', event: {}, timeZone: 'Europe/Paris' },
      }),
    ).toThrow(ZodError);
  });

  it('takes the card of the training as a facultative field', () => {
    const withCard = {
      title: 'Suivre une douleur',
      detail: 'Suivre « Genou droit ».',
      training: {
        kind: 'pain',
        operation: 'create',
        pain: { id: null, zone: 'Genou droit', description: null, since: null, trigger: null },
      },
    };
    expect(actionProposalSchema.parse(withCard)).toEqual(withCard);
  });

  it('refuses a card of the training that is broken: the server does not propose it', () => {
    expect(
      actionProposalSchema.safeParse({ title: 'T', detail: 'a', training: { kind: 'nutrition' } })
        .success,
    ).toBe(false);
  });

  it('reads an action whose card of the training it cannot read without it, the detail kept', () => {
    const parsed = actionSchema.parse({
      ...pending,
      proposal: { title: 'T', detail: 'a', training: { kind: 'nutrition' } },
    });
    expect(parsed.proposal).toEqual({ title: 'T', detail: 'a' });
    expect(parsed.proposal.training).toBeUndefined();
  });
});

describe('the card of a tool of a service (mcp)', () => {
  const mcp = {
    service: 'Notes de test',
    tool: 'note_create',
    description: 'Crée une note.',
    args: { title: 'Révision du vélo' },
    titles: {},
    summary: 'Révision du vélo',
  };

  it('takes the card of a tool of a service as a facultative field', () => {
    const withCard = { title: 'Utiliser un outil de Notes de test', detail: 'note_create', mcp };
    expect(actionProposalSchema.parse(withCard)).toEqual(withCard);
  });

  it('reads an action whose card of a service it cannot read without it, the detail kept', () => {
    const parsed = actionSchema.parse({
      ...pending,
      proposal: { title: 'T', detail: 'a', mcp: { service: 'Notes de test' } },
    });
    expect(parsed.proposal).toEqual({ title: 'T', detail: 'a' });
  });

  it('reads the error of the service of a failed action, 300 characters at most, with tolerance', () => {
    const failed = { ...pending, state: 'failed', failure: 'refused' };
    const error = 'Étiquette inconnue : entretien';
    expect(actionSchema.parse({ ...failed, serviceError: error }).serviceError).toBe(error);
    expect(
      actionSchema.parse({ ...failed, serviceError: 'a'.repeat(301) }).serviceError,
    ).toBeUndefined();
    expect(actionSchema.parse({ ...failed, serviceError: 12 }).serviceError).toBeUndefined();
  });
});

describe('actionResultSchema', () => {
  it('takes a label alone, or with an https address', () => {
    expect(actionResultSchema.parse({ label: 'Fait' })).toEqual({ label: 'Fait' });
    expect(actionResultSchema.parse(done.result)).toEqual(done.result);
  });

  // An address with credentials, built in two parts so that the secret scanner does not take it
  // for a real one.
  const withCredentials = 'https://moi:' + 'faux@exemple.test/';
  it.each(['http://exemple.test/1', 'javascript:alert(1)', withCredentials])(
    'refuses an address the app should not open (%s)',
    (url) => {
      expect(() => actionResultSchema.parse({ label: 'Fait', url })).toThrow(ZodError);
    },
  );
});

describe('messageActionsSchema', () => {
  it('reads a message without action as none', () => {
    expect(messageActionsSchema.parse(undefined)).toBeUndefined();
  });

  it('leaves out an action it cannot read, of a state a newer server knows, and keeps the others', () => {
    expect(messageActionsSchema.parse([{ ...pending, state: 'merged' }, done])).toEqual([done]);
  });

  it('reads anything but a list as none, never refusing the conversation', () => {
    expect(messageActionsSchema.parse('abîmé')).toBeUndefined();
  });
});

describe('the bodies of the action routes', () => {
  it('takes new arguments as a JSON object', () => {
    expect(editActionRequestSchema.parse({ args: { title: 'Nouveau' } })).toEqual({
      args: { title: 'Nouveau' },
    });
    for (const args of [undefined, null, 'titre', ['titre']]) {
      expect(() => editActionRequestSchema.parse({ args })).toThrow(ZodError);
    }
  });

  it('takes a decision: confirm, cancel or review', () => {
    expect(actionDecisionRequestSchema.parse({ decision: 'confirm' })).toEqual({
      decision: 'confirm',
    });
    expect(actionDecisionRequestSchema.parse({ decision: 'cancel' })).toEqual({
      decision: 'cancel',
    });
    expect(actionDecisionRequestSchema.parse({ decision: 'review' })).toEqual({
      decision: 'review',
    });
    expect(() => actionDecisionRequestSchema.parse({ decision: 'approve' })).toThrow(ZodError);
    expect(() => actionDecisionRequestSchema.parse({})).toThrow(ZodError);
  });

  it('takes the card of a turn after it (#499): its id alone, never a text', () => {
    expect(actionTurnRequestSchema.parse({ actionId: ACTION_ID })).toEqual({ actionId: ACTION_ID });
    for (const body of [
      {},
      { actionId: 'x' },
      { actionId: ACTION_ID, prompt: 'fais autre chose' },
    ]) {
      expect(actionTurnRequestSchema.safeParse(body).success).toBe(false);
    }
  });
});
